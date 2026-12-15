import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { toFsKey } from './path-utils';

interface BufferCacheEntry {
  key: string;
  buffer: Buffer;
  sizeBytes: number;
}

/**
 * Bounded LRU in-memory cache for preview file buffers (e.g. PDFs up to 20 MB)
 * so Chromium/PDF.js range requests slice straight from RAM without repeated
 * disk opens or antivirus scans per chunk.
 */
export class PreviewBufferCache {
  private readonly entries = new Map<string, BufferCacheEntry>();
  private readonly inFlight = new Map<string, Promise<Buffer>>();
  private totalBytes = 0;
  private generation = 0;

  constructor(
    private readonly maxTotalBytes = 64 * 1024 * 1024,
    private readonly maxEntryBytes = 20 * 1024 * 1024
  ) {}

  private buildKey(realAbs: string, sizeBytes: number, mtimeMs: number): string {
    return `${toFsKey(realAbs)}::${sizeBytes}::${mtimeMs}`;
  }

  getCached(realAbs: string, sizeBytes: number, mtimeMs: number): Buffer | undefined {
    const key = this.buildKey(realAbs, sizeBytes, mtimeMs);
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // Refresh LRU recency
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.buffer;
  }

  private setCached(key: string, buffer: Buffer): void {
    if (buffer.byteLength > this.maxEntryBytes || buffer.byteLength > this.maxTotalBytes) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.sizeBytes;
      this.entries.delete(key);
    }
    while (
      this.entries.size > 0 &&
      this.totalBytes + buffer.byteLength > this.maxTotalBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.sizeBytes;
      }
    }
    this.entries.set(key, { key, buffer, sizeBytes: buffer.byteLength });
    this.totalBytes += buffer.byteLength;
  }

  async getOrRead(realAbs: string, sizeBytes: number, mtimeMs: number): Promise<Buffer> {
    const cached = this.getCached(realAbs, sizeBytes, mtimeMs);
    if (cached) return cached;

    const key = this.buildKey(realAbs, sizeBytes, mtimeMs);
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const readGen = this.generation;
    const readPromise = fs
      .readFile(realAbs)
      .then((buf) => {
        if (readGen === this.generation && buf.byteLength <= this.maxEntryBytes) {
          this.setCached(key, buf);
        }
        return buf;
      })
      .finally(() => {
        if (this.inFlight.get(key) === readPromise) {
          this.inFlight.delete(key);
        }
      });

    this.inFlight.set(key, readPromise);
    return readPromise;
  }

  async warm(realAbs: string, sizeBytes: number, mtimeMs: number): Promise<void> {
    if (sizeBytes <= 0 || sizeBytes > this.maxEntryBytes) return;
    if (this.getCached(realAbs, sizeBytes, mtimeMs)) return;
    try {
      await this.getOrRead(realAbs, sizeBytes, mtimeMs);
    } catch {
      // Pre-warming is strictly best-effort
    }
  }

  getStats(): { count: number; totalBytes: number } {
    return { count: this.entries.size, totalBytes: this.totalBytes };
  }

  clear(): void {
    this.generation += 1;
    this.inFlight.clear();
    this.entries.clear();
    this.totalBytes = 0;
  }
}

const PDFJS_ASSET_DIRS = new Set(['cmaps', 'standard_fonts', 'wasm', 'iccs']);

const PDFJS_MIME_BY_EXT: Record<string, string> = {
  '.bcmap': 'application/octet-stream',
  '.cmap': 'text/plain; charset=utf-8',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.icc': 'application/vnd.iccprofile',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

export interface ResolvedPdfJsAsset {
  absPath: string;
  mimeType: string;
}

/**
 * Resolves a static PDF.js runtime asset (CMap, standard font, WASM decoder, ICC)
 * strictly within the allowlisted asset subdirectories, rejecting path traversal.
 */
export function resolvePdfJsAsset(
  relPath: string,
  candidateBaseDirs: string[]
): ResolvedPdfJsAsset | null {
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\\')) {
    return null;
  }
  const clean = relPath.replace(/^\/+/, '');
  if (!clean || clean.includes('..') || /[\0<>:"|?*]/.test(clean)) {
    return null;
  }
  const segments = clean.split('/');
  if (segments.length < 2 || !PDFJS_ASSET_DIRS.has(segments[0])) {
    return null;
  }
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return null;
  }

  const ext = path.extname(segments[segments.length - 1]).toLowerCase();
  const mimeType = PDFJS_MIME_BY_EXT[ext] ?? 'application/octet-stream';

  for (const baseDir of candidateBaseDirs) {
    if (!baseDir) continue;
    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(resolvedBase, ...segments);
    const rel = path.relative(resolvedBase, resolvedTarget);
    if (
      rel === '' ||
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      continue;
    }
    if (existsSync(resolvedTarget)) {
      return { absPath: resolvedTarget, mimeType };
    }
  }
  return null;
}
