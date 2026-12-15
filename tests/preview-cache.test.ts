import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PreviewBufferCache, resolvePdfJsAsset } from '../electron/preview-cache';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('preview-cache & pdfjs asset resolution', () => {
  it('deduplicates concurrent reads, caches hits, and evicts LRU entries at capacity', async () => {
    const dir = await makeTempDir('referencer-bufcache-');
    const fileA = path.join(dir, 'a.pdf');
    const fileB = path.join(dir, 'b.pdf');
    const fileC = path.join(dir, 'c.pdf');

    await fs.writeFile(fileA, Buffer.alloc(60, 0x41));
    await fs.writeFile(fileB, Buffer.alloc(60, 0x42));
    await fs.writeFile(fileC, Buffer.alloc(60, 0x43));

    const cache = new PreviewBufferCache(100, 80);
    const readSpy = vi.spyOn(fs, 'readFile');

    // Concurrent reads for fileA only hit disk once
    const [a1, a2] = await Promise.all([
      cache.getOrRead(fileA, 60, 1),
      cache.getOrRead(fileA, 60, 1),
    ]);
    expect(a1.byteLength).toBe(60);
    expect(a2).toBe(a1);
    expect(readSpy).toHaveBeenCalledTimes(1);

    // Reading fileB evicts fileA since 60 + 60 > 100
    await cache.getOrRead(fileB, 60, 2);
    expect(cache.getStats()).toEqual({ count: 1, totalBytes: 60 });
    expect(cache.getCached(fileA, 60, 1)).toBeUndefined();
    expect(cache.getCached(fileB, 60, 2)).toBeDefined();

    // warm() silently caches fileC and ignores missing paths
    await cache.warm(fileC, 60, 3);
    expect(cache.getCached(fileC, 60, 3)).toBeDefined();
    await expect(
      cache.warm(path.join(dir, 'missing.pdf'), 60, 4)
    ).resolves.toBeUndefined();
  });

  it('resolves allowlisted pdfjs assets with MIME types and blocks path traversal', async () => {
    const baseDir = await makeTempDir('referencer-pdfjs-assets-');
    await fs.mkdir(path.join(baseDir, 'wasm'), { recursive: true });
    await fs.mkdir(path.join(baseDir, 'cmaps'), { recursive: true });
    await fs.mkdir(path.join(baseDir, 'secrets'), { recursive: true });

    const wasmFile = path.join(baseDir, 'wasm', 'openjpeg.wasm');
    const cmapFile = path.join(baseDir, 'cmaps', 'Identity-H.bcmap');
    const secretFile = path.join(baseDir, 'secrets', 'key.txt');
    await fs.writeFile(wasmFile, 'wasm');
    await fs.writeFile(cmapFile, 'cmap');
    await fs.writeFile(secretFile, 'secret');

    expect(resolvePdfJsAsset('/wasm/openjpeg.wasm', [baseDir])).toEqual({
      absPath: wasmFile,
      mimeType: 'application/wasm',
    });
    expect(resolvePdfJsAsset('/cmaps/Identity-H.bcmap', [baseDir])).toEqual({
      absPath: cmapFile,
      mimeType: 'application/octet-stream',
    });

    // Rejects traversal, backslashes, and non-allowlisted directories
    expect(resolvePdfJsAsset('/wasm/../secrets/key.txt', [baseDir])).toBeNull();
    expect(resolvePdfJsAsset('/secrets/key.txt', [baseDir])).toBeNull();
    expect(resolvePdfJsAsset('\\wasm\\openjpeg.wasm', [baseDir])).toBeNull();
    expect(resolvePdfJsAsset('/wasm/missing.wasm', [baseDir])).toBeNull();
  });
});
