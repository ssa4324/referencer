import fs from 'node:fs/promises';
import path from 'node:path';

export function isRelOutside(relative: string): boolean {
  return (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

/**
 * Resolves the canonical real path for `targetPath` by walking up until an
 * existing ancestor is found, resolving symlinks and Windows 8.3 short names,
 * and re-attaching non-existent trailing path segments.
 */
export async function resolveRealWithAncestor(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return trailing.length > 0
        ? path.resolve(real, ...trailing.reverse())
        : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function toFsKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const activeWorkspaceMutations = new Map<string, string>();

export function acquireWorkspaceMutationLock(
  rootPath: string,
  operationLabel: string
): () => void {
  const rootKey = toFsKey(rootPath);
  const existing = activeWorkspaceMutations.get(rootKey);
  if (existing) {
    throw new Error(`Another ${existing} operation is already in progress.`);
  }
  activeWorkspaceMutations.set(rootKey, operationLabel);
  return () => {
    activeWorkspaceMutations.delete(rootKey);
  };
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runWorker = async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runWorker())
  );
  return results;
}
