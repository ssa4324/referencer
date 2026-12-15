import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { TransactionBatch } from '../src/core/types';
import {
  acquireWorkspaceMutationLock,
  isRelOutside,
  mapWithConcurrency,
  resolveRealWithAncestor,
  toFsKey,
} from './path-utils';
import { loadHistory, updateHistory } from './store';
import { isUncPath } from './security';

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    return true;
  }
}

async function pathOrLinkExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    return true;
  }
}

export async function moveFileSafe(sourcePath: string, targetPath: string): Promise<void> {
  // Prefer atomic non-overwriting link+unlink when on the same volume
  try {
    await fs.link(sourcePath, targetPath);
    try {
      await fs.unlink(sourcePath);
    } catch (unlinkErr) {
      await fs.unlink(targetPath).catch(() => {});
      throw unlinkErr;
    }
    return;
  } catch (linkErr) {
    const code = (linkErr as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw linkErr;
    }
  }

  if (await pathOrLinkExists(targetPath)) {
    const err = new Error(`Target already exists: ${targetPath}`) as NodeJS.ErrnoException;
    err.code = 'EEXIST';
    throw err;
  }

  try {
    await fs.rename(sourcePath, targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EXDEV') {
      const partPath = `${targetPath}.${crypto.randomUUID().slice(0, 8)}.part`;
      let targetCreated = false;
      try {
        await fs.copyFile(sourcePath, partPath, fs.constants.COPYFILE_EXCL);
        if (await pathOrLinkExists(targetPath)) {
          const existsErr = new Error(
            `Target already exists: ${targetPath}`
          ) as NodeJS.ErrnoException;
          existsErr.code = 'EEXIST';
          throw existsErr;
        }
        await fs.rename(partPath, targetPath);
        targetCreated = true;
        await fs.unlink(sourcePath);
      } catch (innerErr) {
        await fs.unlink(partPath).catch(() => {});
        if (targetCreated) {
          await fs.unlink(targetPath).catch(() => {});
        }
        throw innerErr;
      }
    } else {
      throw err;
    }
  }
}

export interface StagedFileMetadata {
  sourcePath: string;
  originalName: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
}

const SKIPPED_DIR_NAMES = new Set(['.referencer']);

async function resolveSafeLocalTarget(
  entryPath: string,
  allowedRootReal?: string
): Promise<string | null> {
  if (isUncPath(entryPath)) return null;
  const linkTarget = await fs.readlink(entryPath).catch(() => null);
  if (linkTarget && isUncPath(linkTarget)) return null;
  const realPath = await fs.realpath(entryPath).catch(() => null);
  if (!realPath || isUncPath(realPath)) return null;
  if (
    allowedRootReal &&
    isRelOutside(path.relative(allowedRootReal, realPath))
  ) {
    return null;
  }
  return realPath;
}

async function collectFromDirent(
  dirPath: string,
  allowedRootReal: string,
  entryName: string,
  isFileHint: boolean,
  isDirHint: boolean,
  isSymlink: boolean,
  seenPathsLower: Set<string>,
  visitedDirs: Set<string>
): Promise<StagedFileMetadata[]> {
  if (SKIPPED_DIR_NAMES.has(entryName.toLowerCase())) return [];
  const entryPath = path.join(dirPath, entryName);
  try {
    if (isSymlink) {
      const safeReal = await resolveSafeLocalTarget(entryPath, allowedRootReal);
      if (!safeReal) return [];
    }
    if (isFileHint && !isSymlink) {
      const linkTarget = await fs.readlink(entryPath).catch(() => null);
      if (linkTarget && isUncPath(linkTarget)) return [];
      const stat = await fs.stat(entryPath);
      if (!stat.isFile()) return [];
      const realEntry = await resolveSafeLocalTarget(entryPath, allowedRootReal);
      if (!realEntry) return [];
      const key = toFsKey(realEntry);
      if (seenPathsLower.has(key)) return [];
      seenPathsLower.add(key);

      const parsed = path.parse(entryPath);
      return [
        {
          sourcePath: entryPath,
          originalName: parsed.name,
          ext: parsed.ext,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        },
      ];
    }

    if (isDirHint && !isSymlink) {
      return collectFilesFromPath(
        entryPath,
        seenPathsLower,
        visitedDirs,
        allowedRootReal
      );
    }

    return collectFilesFromPath(
      entryPath,
      seenPathsLower,
      visitedDirs,
      allowedRootReal
    );
  } catch {
    return [];
  }
}

async function collectFilesFromPath(
  targetPath: string,
  seenPathsLower: Set<string>,
  visitedDirs: Set<string>,
  allowedRootReal?: string
): Promise<StagedFileMetadata[]> {
  try {
    if (SKIPPED_DIR_NAMES.has(path.basename(targetPath).toLowerCase())) return [];
    const safeReal = await resolveSafeLocalTarget(targetPath, allowedRootReal);
    if (!safeReal) return [];
    const stat = await fs.stat(safeReal);
    if (stat.isFile()) {
      const key = toFsKey(safeReal);
      if (seenPathsLower.has(key)) return [];
      seenPathsLower.add(key);

      const parsed = path.parse(targetPath);
      return [
        {
          sourcePath: targetPath,
          originalName: parsed.name,
          ext: parsed.ext,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        },
      ];
    }

    if (stat.isDirectory()) {
      const realDir = safeReal;
      const dirKey = toFsKey(realDir);
      if (visitedDirs.has(dirKey)) return [];
      visitedDirs.add(dirKey);

      const childScopeRoot = allowedRootReal ?? realDir;
      const entries = await fs.readdir(targetPath, { withFileTypes: true });
      entries.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      );

      const nested = await mapWithConcurrency(entries, 12, (entry) =>
        collectFromDirent(
          targetPath,
          childScopeRoot,
          entry.name,
          entry.isFile(),
          entry.isDirectory(),
          entry.isSymbolicLink(),
          seenPathsLower,
          visitedDirs
        )
      );
      return nested.flat();
    }
  } catch {
    // Skip unreadable entries
  }
  return [];
}

export async function statFilesForStaging(
  inputPaths: string[]
): Promise<StagedFileMetadata[]> {
  const seenPathsLower = new Set<string>();
  const visitedDirs = new Set<string>();

  const groups = await mapWithConcurrency(inputPaths, 8, (inputPath) =>
    collectFilesFromPath(inputPath, seenPathsLower, visitedDirs)
  );

  return groups.flat();
}

async function assertContainedInWorkspace(
  realRoot: string,
  candidatePath: string,
  label: string
): Promise<void> {
  if (!candidatePath || isUncPath(candidatePath)) {
    throw new Error(`Invalid ${label} path in history batch.`);
  }
  const resolved = path.resolve(candidatePath);
  const linkStat = await fs.lstat(resolved).catch(() => null);
  if (linkStat?.isSymbolicLink()) {
    const linkTarget = await fs.realpath(resolved).catch(() => null);
    if (!linkTarget || isUncPath(linkTarget) || isRelOutside(path.relative(realRoot, linkTarget))) {
      throw new Error(`Refusing to modify symlinked ${label} outside workspace.`);
    }
  }
  const realCandidate = await resolveRealWithAncestor(resolved).catch(() => null);
  if (
    !realCandidate ||
    isUncPath(realCandidate) ||
    isRelOutside(path.relative(realRoot, realCandidate))
  ) {
    throw new Error(`Refusing to modify ${label} outside workspace.`);
  }
}

export async function undoTransactionBatch(
  rootPath: string,
  batchId: string,
  baseId?: string
): Promise<TransactionBatch[]> {
  const releaseLock = acquireWorkspaceMutationLock(rootPath, 'undo or finalize');

  try {
    const realRoot = await resolveRealWithAncestor(rootPath).catch(() => path.resolve(rootPath));
    const history = await loadHistory(rootPath, baseId);
    const targetIdx = history.findIndex((b) => b.id === batchId);
    if (targetIdx === -1) {
      throw new Error(`Transaction batch "${batchId}" not found.`);
    }
    const batch = history[targetIdx];
    if (batch.reverted) {
      throw new Error('This batch has already been reverted.');
    }

    // Pre-flight validation so undo never silently overwrites newer files or escapes workspace
    for (const item of batch.items) {
      await assertContainedInWorkspace(realRoot, item.targetPath, 'target file');
      if (item.mode === 'move') {
        if (!item.sourcePath || isUncPath(item.sourcePath)) {
          throw new Error('Invalid source path in history batch.');
        }
        const sourceLink = await fs.readlink(item.sourcePath).catch(() => null);
        if (sourceLink && isUncPath(sourceLink)) {
          throw new Error('Refusing to restore to a remote UNC symlink.');
        }
        const realParent = await resolveRealWithAncestor(
          path.dirname(item.sourcePath)
        ).catch(() => null);
        if (!realParent || isUncPath(realParent)) {
          throw new Error('Refusing to restore through a remote UNC symlink.');
        }
      }
      if (!(await pathExists(item.targetPath))) {
        throw new Error(`Cannot undo: renamed file is missing at "${item.targetPath}".`);
      }
      if (item.mode === 'move' && (await pathOrLinkExists(item.sourcePath))) {
        throw new Error(
          `Cannot undo: original path "${item.sourcePath}" is already occupied.`
        );
      }
    }
    for (const dir of batch.createdDirs) {
      await assertContainedInWorkspace(realRoot, dir, 'created directory');
    }

    // Track reversible operations so a locked file mid-loop rolls back cleanly
    const revertedMoves: Array<{ sourcePath: string; targetPath: string }> = [];
    const stagedDeletes: Array<{ origPath: string; trashPath: string }> = [];
    const recreatedSourceDirs: string[] = [];

    const rollbackOperations = async () => {
      for (let i = stagedDeletes.length - 1; i >= 0; i--) {
        const { origPath, trashPath } = stagedDeletes[i];
        await fs.rename(trashPath, origPath).catch(() => {});
      }
      for (let i = revertedMoves.length - 1; i >= 0; i--) {
        const { sourcePath, targetPath } = revertedMoves[i];
        await moveFileSafe(sourcePath, targetPath).catch(() => {});
      }
      for (let i = recreatedSourceDirs.length - 1; i >= 0; i--) {
        await fs.rmdir(recreatedSourceDirs[i]).catch(() => {});
      }
    };

    try {
      for (let i = batch.items.length - 1; i >= 0; i--) {
        const item = batch.items[i];
        if (item.mode === 'move') {
          const parentDir = path.dirname(item.sourcePath);
          const created = !(await pathExists(parentDir));
          await fs.mkdir(parentDir, { recursive: true });
          if (created) recreatedSourceDirs.push(parentDir);
          await moveFileSafe(item.targetPath, item.sourcePath);
          revertedMoves.push({ sourcePath: item.sourcePath, targetPath: item.targetPath });
        } else {
          // Stage deletion via rename so copy-undo can roll back if a later item or history save fails
          const trashPath = `${item.targetPath}.${crypto.randomUUID().slice(0, 8)}.undo-tmp`;
          await fs.rename(item.targetPath, trashPath);
          stagedDeletes.push({ origPath: item.targetPath, trashPath });
        }
      }
    } catch (undoErr) {
      await rollbackOperations();
      throw undoErr;
    }

    let updatedHistory: TransactionBatch[];
    try {
      updatedHistory = await updateHistory(
        rootPath,
        (latestHistory) =>
          latestHistory.map((b) =>
            b.id === batchId
              ? { ...b, reverted: true, revertedAtIso: new Date().toISOString() }
              : b
          ),
        baseId
      );
    } catch (histErr) {
      await rollbackOperations();
      throw histErr;
    }

    for (const { trashPath } of stagedDeletes) {
      await fs.unlink(trashPath).catch(() => {});
    }

    // Clean up newly created directories if they are now empty (deepest-first)
    for (let i = batch.createdDirs.length - 1; i >= 0; i--) {
      const dir = batch.createdDirs[i];
      try {
        const entries = await fs.readdir(dir);
        if (entries.length === 0) {
          await fs.rmdir(dir);
        }
      } catch {
        // Directory missing or non-empty; leave it untouched
      }
    }

    return updatedHistory;
  } finally {
    releaseLock();
  }
}
