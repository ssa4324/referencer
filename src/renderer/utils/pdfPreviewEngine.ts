import {
  getDocument,
  PDFWorker,
  RenderingCancelledException,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

const MAX_DOC_CACHE = 8;
const MAX_PAGE_CACHE = 28;
const DEFAULT_PDF_CONTAINER_WIDTH = 520;

interface CachedDocEntry {
  url: string;
  rawWorker: Worker;
  loadingTask: PDFDocumentLoadingTask;
  promise: Promise<PDFDocumentProxy>;
}

interface InFlightPageRender {
  promise: Promise<CachedPageSnapshot>;
  subscribers: Set<symbol>;
  cancelRender: () => void;
  cancelled: boolean;
}

export interface CachedPageSnapshot {
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  scaleBucket: number;
}

const docCache = new Map<string, CachedDocEntry>();
const pinnedDocCounts = new Map<string, number>();
const pageCache = new Map<string, CachedPageSnapshot>();
const inFlightPageRenders = new Map<string, InFlightPageRender>();
let cacheGeneration = 0;

function releaseCanvasMemory(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export function pinPdfDocument(sourceUrl: string): () => void {
  if (!sourceUrl) return () => {};
  pinnedDocCounts.set(sourceUrl, (pinnedDocCounts.get(sourceUrl) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const prev = pinnedDocCounts.get(sourceUrl) ?? 0;
    if (prev <= 1) {
      pinnedDocCounts.delete(sourceUrl);
    } else {
      pinnedDocCounts.set(sourceUrl, prev - 1);
    }
  };
}

function hasActiveRenderForUrl(sourceUrl: string): boolean {
  const prefix = `${sourceUrl}::`;
  for (const [k, active] of inFlightPageRenders.entries()) {
    if (k.startsWith(prefix) && !active.cancelled && active.subscribers.size > 0) {
      return true;
    }
  }
  return false;
}

function destroyDocEntry(entry: CachedDocEntry): void {
  void entry.loadingTask
    .destroy()
    .catch(() => {})
    .finally(() => {
      try {
        entry.rawWorker.terminate();
      } catch {
        // Ignore worker termination errors
      }
    });
}

function evictOldestDocIfNeeded(): void {
  if (docCache.size < MAX_DOC_CACHE) return;
  for (const [key, entry] of docCache.entries()) {
    if (docCache.size < MAX_DOC_CACHE) break;
    if ((pinnedDocCounts.get(key) ?? 0) > 0 || hasActiveRenderForUrl(key)) {
      continue;
    }
    docCache.delete(key);
    destroyDocEntry(entry);
  }
}

export function clearPdfPreviewCaches(): void {
  cacheGeneration += 1;
  for (const active of inFlightPageRenders.values()) {
    active.subscribers.clear();
    active.cancelRender();
  }
  inFlightPageRenders.clear();
  for (const entry of docCache.values()) {
    destroyDocEntry(entry);
  }
  docCache.clear();
  for (const snap of pageCache.values()) {
    releaseCanvasMemory(snap.canvas);
  }
  pageCache.clear();
}

export function getOrLoadPdfDocument(sourceUrl: string): Promise<PDFDocumentProxy> {
  const existing = docCache.get(sourceUrl);
  if (existing) {
    docCache.delete(sourceUrl);
    docCache.set(sourceUrl, existing);
    return existing.promise;
  }

  evictOldestDocIfNeeded();

  const rawWorker = new PdfJsWorker();
  const worker = PDFWorker.create({ port: rawWorker });
  const loadingTask = getDocument({
    url: sourceUrl,
    worker,
    rangeChunkSize: 65536,
    disableAutoFetch: true,
    cMapUrl: 'referencer-preview://pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: 'referencer-preview://pdfjs/standard_fonts/',
    wasmUrl: 'referencer-preview://pdfjs/wasm/',
    iccUrl: 'referencer-preview://pdfjs/iccs/',
    enableHWA: true,
  });

  const workerErrorPromise = new Promise<never>((_resolve, reject) => {
    rawWorker.addEventListener(
      'error',
      (evt) => {
        reject(new Error(evt.message || 'Failed to initialize PDF worker.'));
      },
      { once: true }
    );
  });

  // Prevent unhandled rejection if worker error beats loadingTask before destroy()
  void loadingTask.promise.catch(() => {});

  const entry: CachedDocEntry = {
    url: sourceUrl,
    rawWorker,
    loadingTask,
    promise: Promise.race([loadingTask.promise, workerErrorPromise]).catch((err) => {
      if (docCache.get(sourceUrl) === entry) {
        docCache.delete(sourceUrl);
      }
      destroyDocEntry(entry);
      throw err;
    }),
  };

  docCache.set(sourceUrl, entry);
  return entry.promise;
}

function pageKey(sourceUrl: string, pageNum: number, scaleBucket: number): string {
  return `${sourceUrl}::p${pageNum}::s${scaleBucket}`;
}

export function getCachedPageSnapshot(
  sourceUrl: string,
  pageNum: number,
  scale: number
): CachedPageSnapshot | undefined {
  const scaleBucket = Math.max(10, Math.round(scale * 100));
  const exactKey = pageKey(sourceUrl, pageNum, scaleBucket);
  const hit = pageCache.get(exactKey);
  if (hit) {
    pageCache.delete(exactKey);
    pageCache.set(exactKey, hit);
    return hit;
  }
  return undefined;
}

/**
 * Finds any previously rendered snapshot for this document page regardless of scale
 * so zoom changes or container resizes can paint immediately while sharpening.
 */
export function getAnyCachedPageSnapshot(
  sourceUrl: string,
  pageNum: number
): CachedPageSnapshot | undefined {
  const prefix = `${sourceUrl}::p${pageNum}::s`;
  let match: CachedPageSnapshot | undefined;
  for (const [k, val] of pageCache.entries()) {
    if (k.startsWith(prefix)) {
      match = val;
    }
  }
  return match;
}

function storeCachedPageSnapshot(
  key: string,
  snapshot: CachedPageSnapshot
): void {
  const existing = pageCache.get(key);
  if (existing) {
    if (existing.canvas !== snapshot.canvas) {
      releaseCanvasMemory(existing.canvas);
    }
    pageCache.delete(key);
  } else if (pageCache.size >= MAX_PAGE_CACHE) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = pageCache.get(oldestKey);
      pageCache.delete(oldestKey);
      if (oldest) {
        releaseCanvasMemory(oldest.canvas);
      }
    }
  }
  pageCache.set(key, snapshot);
}

export async function renderPdfPageSnapshot(
  doc: PDFDocumentProxy,
  sourceUrl: string,
  pageNum: number,
  scale: number,
  signal?: AbortSignal
): Promise<CachedPageSnapshot> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const scaleBucket = Math.max(10, Math.round(scale * 100));
  const key = pageKey(sourceUrl, pageNum, scaleBucket);
  const existing = getCachedPageSnapshot(sourceUrl, pageNum, scale);
  if (existing) return existing;

  let inflight = inFlightPageRenders.get(key);
  if (inflight?.cancelled) {
    inflight = undefined;
  }
  if (!inflight) {
    const subscribers = new Set<symbol>();
    const renderGen = cacheGeneration;
    let activeTask: { cancel: () => void } | null = null;
    let cancelled = false;
    let entryRef: InFlightPageRender | null = null;

    const cancelRender = () => {
      cancelled = true;
      if (entryRef) {
        entryRef.cancelled = true;
        if (inFlightPageRenders.get(key) === entryRef) {
          inFlightPageRenders.delete(key);
        }
      }
      try {
        activeTask?.cancel();
      } catch {
        // Ignore cancellation errors on already-finished tasks
      }
    };

    const job = (async (): Promise<CachedPageSnapshot> => {
      const page = await doc.getPage(pageNum);
      if (cancelled || subscribers.size === 0 || renderGen !== cacheGeneration) {
        page.cleanup();
        throw new DOMException('Aborted', 'AbortError');
      }

      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        page.cleanup();
        releaseCanvasMemory(canvas);
        throw new Error('Could not initialize 2D canvas context.');
      }

      const renderTask = page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      activeTask = renderTask;

      if (cancelled || subscribers.size === 0) {
        cancelRender();
      }

      try {
        await renderTask.promise;
      } catch (err) {
        releaseCanvasMemory(canvas);
        if (err instanceof RenderingCancelledException || cancelled) {
          throw new DOMException('Aborted', 'AbortError');
        }
        throw err;
      } finally {
        activeTask = null;
        page.cleanup();
      }

      const snapshot: CachedPageSnapshot = {
        canvas,
        cssWidth: Math.max(1, Math.round(viewport.width)),
        cssHeight: Math.max(1, Math.round(viewport.height)),
        dpr,
        scaleBucket,
      };
      if (renderGen === cacheGeneration) {
        storeCachedPageSnapshot(key, snapshot);
      } else {
        releaseCanvasMemory(canvas);
      }
      return snapshot;
    })().finally(() => {
      if (entryRef && inFlightPageRenders.get(key) === entryRef) {
        inFlightPageRenders.delete(key);
      }
    });

    const entry: InFlightPageRender = {
      promise: job,
      subscribers,
      cancelRender,
      cancelled: false,
    };
    entryRef = entry;
    inFlightPageRenders.set(key, entry);
    inflight = entry;
  }

  const subToken = Symbol('pdf-render-sub');
  inflight.subscribers.add(subToken);

  if (!signal) {
    try {
      return await inflight.promise;
    } finally {
      inflight.subscribers.delete(subToken);
    }
  }

  return new Promise<CachedPageSnapshot>((resolve, reject) => {
    const onAbort = () => {
      inflight.subscribers.delete(subToken);
      if (inflight.subscribers.size === 0) {
        inflight.cancelRender();
      }
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    inflight.promise.then(
      (snap) => {
        signal.removeEventListener('abort', onAbort);
        inflight.subscribers.delete(subToken);
        resolve(snap);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        inflight.subscribers.delete(subToken);
        reject(err);
      }
    );
  });
}

export function computeFitWidthScale(
  pageWidthAt1: number,
  containerWidth: number,
  zoom: number
): number {
  const usableWidth = Math.max(200, containerWidth - 28);
  const fitScale = Math.max(0.2, usableWidth / Math.max(1, pageWidthAt1));
  return Math.max(0.2, Math.min(4, fitScale * zoom));
}

export const DEFAULT_FOCUSED_PDF_ZOOM = 0.8;

export async function warmPdfPreview(
  sourceUrl: string,
  approxContainerWidth = DEFAULT_PDF_CONTAINER_WIDTH,
  zoom = DEFAULT_FOCUSED_PDF_ZOOM
): Promise<void> {
  if (!sourceUrl) return;
  try {
    const doc = await getOrLoadPdfDocument(sourceUrl);
    const page1 = await doc.getPage(1);
    let vp1Width = 612;
    try {
      const vp1 = page1.getViewport({ scale: 1 });
      vp1Width = vp1.width;
    } finally {
      page1.cleanup();
    }
    const scale = computeFitWidthScale(vp1Width, approxContainerWidth, zoom);
    await renderPdfPageSnapshot(doc, sourceUrl, 1, scale);
  } catch {
    // Background warm is strictly best-effort
  }
}
