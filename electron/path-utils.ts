import path from 'node:path';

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
