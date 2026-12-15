import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
} from 'react';
import { ChevronLeft, ChevronRight, FileText, Loader2 } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PreviewDetailMode } from '../../core/types';
import {
  computeFitWidthScale,
  getAnyCachedPageSnapshot,
  getCachedPageSnapshot,
  getOrLoadPdfDocument,
  pinPdfDocument,
  renderPdfPageSnapshot,
  type CachedPageSnapshot,
} from '../utils/pdfPreviewEngine';

interface PdfPreviewCanvasProps {
  sourceUrl: string;
  title: string;
  detailMode: PreviewDetailMode;
  zoom: number;
  onChangeDetailMode?: (mode: PreviewDetailMode) => void;
  keyHandlerRef?: MutableRefObject<((e: ReactKeyboardEvent) => boolean) | null>;
}

function drawSnapshotToCanvas(
  target: HTMLCanvasElement | null,
  snapshot: CachedPageSnapshot
): void {
  if (!target) return;
  if (target.width !== snapshot.canvas.width || target.height !== snapshot.canvas.height) {
    target.width = snapshot.canvas.width;
    target.height = snapshot.canvas.height;
  }
  const ctx = target.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.drawImage(snapshot.canvas, 0, 0);
}

interface PdfLazyPageSlotProps {
  doc: PDFDocumentProxy;
  sourceUrl: string;
  pageNum: number;
  scale: number;
  zoom: number;
  estimatedAspect: number;
  containerWidth: number;
  scrollRoot: HTMLDivElement | null;
}

function PdfLazyPageSlot({
  doc,
  sourceUrl,
  pageNum,
  scale,
  zoom,
  estimatedAspect,
  containerWidth,
  scrollRoot,
}: PdfLazyPageSlotProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNum <= 2);
  const [renderError, setRenderError] = useState(false);
  const [renderedSize, setRenderedSize] = useState<{
    width: number;
    height: number;
  } | null>(() => {
    const snap = getCachedPageSnapshot(sourceUrl, pageNum, scale);
    return snap ? { width: snap.cssWidth, height: snap.cssHeight } : null;
  });

  useEffect(() => {
    const el = slotRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsNearViewport(entry.isIntersecting);
        }
      },
      { root: scrollRoot, rootMargin: '360px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNum, scrollRoot]);

  useEffect(() => {
    if (!isNearViewport) {
      const c = canvasRef.current;
      if (c && (c.width !== 0 || c.height !== 0)) {
        c.width = 0;
        c.height = 0;
      }
      return;
    }
    setRenderError(false);
    const cachedExact = getCachedPageSnapshot(sourceUrl, pageNum, scale);
    if (cachedExact) {
      drawSnapshotToCanvas(canvasRef.current, cachedExact);
      setRenderedSize({ width: cachedExact.cssWidth, height: cachedExact.cssHeight });
      return;
    }

    const controller = new AbortController();
    void renderPdfPageSnapshot(doc, sourceUrl, pageNum, scale, controller.signal)
      .then((snap) => {
        if (controller.signal.aborted) return;
        drawSnapshotToCanvas(canvasRef.current, snap);
        setRenderedSize({ width: snap.cssWidth, height: snap.cssHeight });
      })
      .catch((err) => {
        if (
          controller.signal.aborted &&
          err instanceof DOMException &&
          err.name === 'AbortError'
        ) {
          return;
        }
        setRenderError(true);
      });

    return () => controller.abort();
  }, [doc, sourceUrl, pageNum, scale, isNearViewport]);

  const fallbackW = Math.max(200, Math.round((containerWidth - 28) * zoom));
  const fallbackH = Math.max(240, Math.round(fallbackW * estimatedAspect));

  return (
    <div
      ref={slotRef}
      style={
        renderedSize
          ? { width: `${renderedSize.width}px`, height: `${renderedSize.height}px` }
          : { width: `${fallbackW}px`, height: `${fallbackH}px` }
      }
      className="relative mx-auto overflow-hidden rounded border border-slate-800 bg-white shadow-md"
    >
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
      />
      {renderError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80 text-[11px] text-rose-300">
          Could not render page {pageNum}.
        </div>
      ) : (
        (!renderedSize || !isNearViewport) && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-900/10 text-[11px] text-slate-500">
            {isNearViewport ? `Rendering page ${pageNum}...` : `Page ${pageNum}`}
          </div>
        )
      )}
    </div>
  );
}

export function PdfPreviewCanvas({
  sourceUrl,
  title,
  detailMode,
  zoom,
  onChangeDetailMode,
  keyHandlerRef,
}: PdfPreviewCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const focusedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [scrollContainerEl, setScrollContainerEl] = useState<HTMLDivElement | null>(null);

  const handleScrollContainerRef = useCallback((el: HTMLDivElement | null) => {
    pdfScrollRef.current = el;
    setScrollContainerEl(el);
  }, []);

  const [containerWidth, setContainerWidth] = useState(520);
  const [docState, setDocState] = useState<{
    url: string;
    doc: PDFDocumentProxy | null;
    numPages: number;
    page1WidthAt1: number;
    page1Aspect: number;
    loading: boolean;
    fallbackToIframe: boolean;
  }>({
    url: sourceUrl,
    doc: null,
    numPages: 0,
    page1WidthAt1: 612,
    page1Aspect: 792 / 612,
    loading: true,
    fallbackToIframe: false,
  });
  const [focusedPage, setFocusedPage] = useState(1);
  const [showFullFocusedPage, setShowFullFocusedPage] = useState(false);
  const [pageRendering, setPageRendering] = useState(false);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [useNativeFallback, setUseNativeFallback] = useState(false);
  const [iframeReady, setIframeReady] = useState(false);

  useEffect(() => pinPdfDocument(sourceUrl), [sourceUrl]);

  useEffect(() => {
    if ((useNativeFallback || docState.fallbackToIframe) && keyHandlerRef) {
      keyHandlerRef.current = null;
    }
    return () => {
      if (keyHandlerRef) {
        keyHandlerRef.current = null;
      }
    };
  }, [useNativeFallback, docState.fallbackToIframe, keyHandlerRef]);

  useLayoutEffect(() => {
    if (useNativeFallback || docState.fallbackToIframe) return;
    const el = wrapperRef.current;
    if (!el) return;
    const measure = () => {
      const nextW = Math.round(el.clientWidth);
      if (nextW > 60) {
        setContainerWidth((prev) => (Math.abs(prev - nextW) >= 8 ? nextW : prev));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [useNativeFallback, docState.fallbackToIframe]);

  useEffect(() => {
    setFocusedPage(1);
    setShowFullFocusedPage(false);
    setUseNativeFallback(false);
    setIframeReady(false);
    setPageSize(null);
  }, [sourceUrl]);

  useEffect(() => {
    if (detailMode === 'focused') {
      setShowFullFocusedPage(false);
    }
  }, [detailMode]);

  useEffect(() => {
    if (useNativeFallback) return;
    let cancelled = false;
    setDocState((prev) => ({
      ...prev,
      url: sourceUrl,
      doc: null,
      loading: true,
      fallbackToIframe: false,
    }));

    void getOrLoadPdfDocument(sourceUrl)
      .then(async (doc) => {
        if (cancelled) return;
        const page1 = await doc.getPage(1);
        let vpWidth = 612;
        let vpHeight = 792;
        try {
          if (cancelled) return;
          const vp = page1.getViewport({ scale: 1 });
          vpWidth = vp.width || 612;
          vpHeight = vp.height || 792;
        } finally {
          page1.cleanup();
        }
        if (cancelled) return;
        setDocState({
          url: sourceUrl,
          doc,
          numPages: doc.numPages,
          page1WidthAt1: vpWidth,
          page1Aspect: vpWidth > 0 ? vpHeight / vpWidth : 792 / 612,
          loading: false,
          fallbackToIframe: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setDocState({
          url: sourceUrl,
          doc: null,
          numPages: 0,
          page1WidthAt1: 612,
          page1Aspect: 792 / 612,
          loading: false,
          fallbackToIframe: true,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [sourceUrl, useNativeFallback]);

  const activeScale = computeFitWidthScale(
    docState.page1WidthAt1,
    containerWidth,
    zoom
  );

  // Paint cached snapshot synchronously if available, then render exact scale
  useEffect(() => {
    if (
      useNativeFallback ||
      docState.fallbackToIframe ||
      detailMode !== 'focused' ||
      !docState.doc ||
      docState.url !== sourceUrl
    ) {
      return;
    }

    const safePage = Math.max(1, Math.min(focusedPage, docState.numPages || 1));
    const exactHit = getCachedPageSnapshot(sourceUrl, safePage, activeScale);
    if (exactHit) {
      drawSnapshotToCanvas(focusedCanvasRef.current, exactHit);
      setPageSize({ width: exactHit.cssWidth, height: exactHit.cssHeight });
      setPageRendering(false);
    } else {
      const approxHit = getAnyCachedPageSnapshot(sourceUrl, safePage);
      if (approxHit) {
        drawSnapshotToCanvas(focusedCanvasRef.current, approxHit);
        const ratio = approxHit.cssHeight / Math.max(1, approxHit.cssWidth);
        const targetW = Math.max(200, Math.round((containerWidth - 28) * zoom));
        setPageSize({ width: targetW, height: Math.round(targetW * ratio) });
      }
      setPageRendering(true);
    }

    const controller = new AbortController();
    void renderPdfPageSnapshot(
      docState.doc,
      sourceUrl,
      safePage,
      activeScale,
      controller.signal
    )
      .then((snap) => {
        if (controller.signal.aborted) return;
        drawSnapshotToCanvas(focusedCanvasRef.current, snap);
        setPageSize({ width: snap.cssWidth, height: snap.cssHeight });
        setPageRendering(false);

        // Pre-render next page quietly in Focused mode so Next clicks feel instant
        if (docState.doc && safePage < docState.numPages) {
          void renderPdfPageSnapshot(
            docState.doc,
            sourceUrl,
            safePage + 1,
            activeScale,
            controller.signal
          ).catch(() => {});
        }
      })
      .catch((err) => {
        if (
          controller.signal.aborted &&
          err instanceof DOMException &&
          err.name === 'AbortError'
        ) {
          return;
        }
        setPageRendering(false);
        setUseNativeFallback(true);
      });

    return () => controller.abort();
  }, [
    useNativeFallback,
    docState.fallbackToIframe,
    docState.doc,
    docState.url,
    docState.numPages,
    sourceUrl,
    detailMode,
    focusedPage,
    activeScale,
    containerWidth,
    zoom,
  ]);

  if (useNativeFallback || docState.fallbackToIframe) {
    if (keyHandlerRef) {
      keyHandlerRef.current = null;
    }
    const iframeSrc = `${sourceUrl}${
      detailMode === 'focused' ? '#page=1&zoom=80' : '#view=FitH'
    }`;
    return (
      <div className="relative flex h-full w-full flex-col">
        {!iframeReady && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/80 text-xs text-slate-300">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-400" />
            Rendering PDF in native viewer...
          </div>
        )}
        <div className="mb-1.5 flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-[10px] text-slate-300">
          <span>Native PDF fallback active</span>
          {!docState.fallbackToIframe && (
            <button
              type="button"
              onClick={() => setUseNativeFallback(false)}
              className="rounded bg-slate-800 px-1.5 py-0.5 text-indigo-300 hover:bg-slate-700"
            >
              Try Fast Viewer
            </button>
          )}
        </div>
        <iframe
          key={sourceUrl}
          src={iframeSrc}
          title={title}
          onLoad={() => setIframeReady(true)}
          className="min-h-0 flex-1 w-full rounded border border-slate-800 bg-white"
        />
      </div>
    );
  }

  const isTopCropped =
    detailMode === 'focused' && !showFullFocusedPage && pageSize !== null;
  const displayHeight =
    isTopCropped && pageSize
      ? Math.min(pageSize.height, Math.max(130, Math.round(pageSize.height * 0.25)))
      : pageSize?.height;
  const isActuallyTruncated =
    Boolean(isTopCropped && pageSize && displayHeight && displayHeight < pageSize.height);

  const pageNums =
    detailMode === 'full' && docState.numPages > 0
      ? Array.from({ length: docState.numPages }, (_, idx) => idx + 1)
      : [];

  if (keyHandlerRef) {
    keyHandlerRef.current = (e: ReactKeyboardEvent): boolean => {
      if (docState.loading) return false;
      const scroller = pdfScrollRef.current;
      const stepY = 56;
      const stepX = 72;
      const pageStep = scroller
        ? Math.max(120, Math.round(scroller.clientHeight * 0.85))
        : 320;

      if (e.key === 'ArrowDown' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (
          scroller &&
          scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2
        ) {
          scroller.scrollBy({ top: stepY });
        } else if (detailMode === 'focused' && isActuallyTruncated) {
          setShowFullFocusedPage(true);
        }
        return true;
      }
      if (e.key === 'ArrowUp' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        scroller?.scrollBy({ top: -stepY });
        return true;
      }
      if (e.key === 'ArrowRight' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (
          scroller &&
          scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2
        ) {
          scroller.scrollBy({ left: stepX });
        } else if (detailMode === 'focused' && focusedPage < docState.numPages) {
          setFocusedPage((p) => Math.min(docState.numPages, p + 1));
          if (scroller) scroller.scrollTop = 0;
        }
        return true;
      }
      if (e.key === 'ArrowLeft' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (scroller && scroller.scrollLeft > 2) {
          scroller.scrollBy({ left: -stepX });
        } else if (detailMode === 'focused' && focusedPage > 1) {
          setFocusedPage((p) => Math.max(1, p - 1));
          if (scroller) scroller.scrollTop = 0;
        }
        return true;
      }
      if (e.key === 'PageDown' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (
          scroller &&
          scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2
        ) {
          scroller.scrollBy({ top: pageStep });
        } else if (detailMode === 'focused' && focusedPage < docState.numPages) {
          setFocusedPage((p) => Math.min(docState.numPages, p + 1));
          if (scroller) scroller.scrollTop = 0;
        }
        return true;
      }
      if (e.key === 'PageUp' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (scroller && scroller.scrollTop > 2) {
          scroller.scrollBy({ top: -pageStep });
        } else if (detailMode === 'focused' && focusedPage > 1) {
          setFocusedPage((p) => Math.max(1, p - 1));
          if (scroller) scroller.scrollTop = 0;
        }
        return true;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        scroller?.scrollTo({ top: 0, left: 0 });
        return true;
      }
      if (e.key === 'End') {
        e.preventDefault();
        if (scroller) scroller.scrollTo({ top: scroller.scrollHeight });
        return true;
      }
      return false;
    };
  }

  return (
    <div ref={wrapperRef} className="flex h-full w-full flex-col overflow-hidden">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-[11px] text-slate-300">
        <div className="flex items-center gap-1.5">
          <FileText className="h-3.5 w-3.5 text-indigo-400" />
          {docState.loading ? (
            <span className="text-slate-400">Loading PDF...</span>
          ) : detailMode === 'focused' ? (
            <>
              <button
                type="button"
                disabled={focusedPage <= 1}
                onClick={() => {
                  setFocusedPage((p) => Math.max(1, p - 1));
                  pdfScrollRef.current?.scrollTo({ top: 0 });
                }}
                className="rounded p-0.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                title="Previous page"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono text-[10px] text-slate-200">
                Page {focusedPage} / {docState.numPages || 1}
              </span>
              <button
                type="button"
                disabled={focusedPage >= docState.numPages}
                onClick={() => {
                  setFocusedPage((p) => Math.min(docState.numPages, p + 1));
                  pdfScrollRef.current?.scrollTo({ top: 0 });
                }}
                className="rounded p-0.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                title="Next page"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              {detailMode === 'focused' && showFullFocusedPage && (
                <button
                  type="button"
                  onClick={() => setShowFullFocusedPage(false)}
                  className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                >
                  Top 25%
                </button>
              )}
              {docState.numPages > 1 && onChangeDetailMode && (
                <button
                  type="button"
                  onClick={() => onChangeDetailMode('full')}
                  className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-indigo-300 hover:bg-slate-700"
                >
                  All Pages
                </button>
              )}
            </>
          ) : (
            <span className="font-mono text-[10px] text-slate-200">
              {docState.numPages} {docState.numPages === 1 ? 'page' : 'pages'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setIframeReady(false);
            setUseNativeFallback(true);
          }}
          className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          title="Switch to Chromium built-in PDF viewer"
        >
          Native Viewer
        </button>
      </div>

      <div
        ref={handleScrollContainerRef}
        data-preview-scroll="true"
        className="min-h-0 flex-1 overflow-auto rounded border border-slate-800/80 bg-slate-950/60 p-2"
      >
        {docState.loading ? (
          <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-400" />
            Opening PDF...
          </div>
        ) : detailMode === 'focused' ? (
          <div className="flex min-h-full w-max min-w-full flex-col items-center justify-start gap-2">
            <div
              style={
                pageSize
                  ? {
                      width: `${pageSize.width}px`,
                      height: `${displayHeight ?? pageSize.height}px`,
                    }
                  : undefined
              }
              className="relative overflow-hidden rounded border border-slate-800 bg-white shadow-md"
            >
              <canvas
                ref={focusedCanvasRef}
                style={
                  pageSize
                    ? {
                        width: `${pageSize.width}px`,
                        height: `${pageSize.height}px`,
                      }
                    : undefined
                }
                className="block shrink-0"
              />
              {isActuallyTruncated && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-slate-950/75 via-slate-950/25 to-transparent" />
              )}
              {pageRendering && (
                <div className="absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-slate-950/80 px-2 py-0.5 text-[10px] text-slate-200">
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                  Rendering...
                </div>
              )}
            </div>
            {isActuallyTruncated && (
              <div className="flex items-center gap-2 rounded border border-slate-800 bg-slate-900/90 px-2.5 py-1 text-[10px] text-slate-300">
                <span>Showing top ~25% of Page {focusedPage}</span>
                <button
                  type="button"
                  onClick={() => setShowFullFocusedPage(true)}
                  className="font-semibold text-indigo-300 underline hover:text-indigo-200"
                >
                  Show Full Page
                </button>
                {docState.numPages > 1 && onChangeDetailMode && (
                  <button
                    type="button"
                    onClick={() => onChangeDetailMode('full')}
                    className="font-semibold text-slate-300 underline hover:text-white"
                  >
                    All {docState.numPages} Pages
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          docState.doc && (
            <div className="space-y-3">
              {pageNums.map((pageNum) => (
                <PdfLazyPageSlot
                  key={`${sourceUrl}-${pageNum}`}
                  doc={docState.doc!}
                  sourceUrl={sourceUrl}
                  pageNum={pageNum}
                  scale={activeScale}
                  zoom={zoom}
                  estimatedAspect={docState.page1Aspect}
                  containerWidth={containerWidth}
                  scrollRoot={scrollContainerEl}
                />
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
