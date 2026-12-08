import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ImportIssue,
  ScannedImportDir,
  ScannedImportFile,
  ScannedImportTree,
} from '../src/core/importDetect';
import { mapWithConcurrency, toFsKey } from './path-utils';
import { isUncPath } from './security';

const SKIPPED_DIR_NAMES = new Set(['.referencer']);
const SCAN_CONCURRENCY = 12;
const NAME_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function compareNames(a: string, b: string): number {
  const cmp = NAME_COLLATOR.compare(a, b);
  if (cmp !== 0) return cmp;
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatScanError(prefix: string, err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return code ? `${prefix} (${code}): ${msg}` : `${prefix}: ${msg}`;
}

function buildScannedFile(
  entryName: string,
  relPath: string,
  sourcePath: string,
  sizeBytes: number,
  mtimeMs: number
): ScannedImportFile {
  const parsed = path.parse(entryName);
  return {
    name: entryName,
    stem: parsed.name,
    ext: parsed.ext,
    relPath,
    sourcePath,
    sizeBytes,
    mtimeMs,
  };
}

type ScannedEntryResult =
  | { kind: 'file'; file: ScannedImportFile }
  | { kind: 'dir'; dir: ScannedImportDir }
  | null;

interface ScanContext {
  realRoot: string;
  visitedDirs: Set<string>;
  scanIssues: ImportIssue[];
}

function isOutsideRootDir(realRoot: string, targetRealPath: string): boolean {
  const rel = path.relative(realRoot, targetRealPath);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

async function scanFileEntry(
  entryName: string,
  entryAbsPath: string,
  entryRelPath: string,
  isSymlink: boolean,
  ctx: ScanContext
): Promise<ScannedEntryResult> {
  try {
    const stat = await fs.stat(entryAbsPath);
    if (!stat.isFile()) return null;
    if (isSymlink) {
      await fs.realpath(entryAbsPath);
    }
    return {
      kind: 'file',
      file: buildScannedFile(
        entryName,
        entryRelPath,
        entryAbsPath,
        stat.size,
        stat.mtimeMs
      ),
    };
  } catch (err) {
    ctx.scanIssues.push({
      path: entryAbsPath,
      reason: formatScanError(
        isSymlink ? 'Broken or unreadable symlink' : 'Unable to read file',
        err
      ),
    });
    return null;
  }
}

async function enterSubdirectory(
  entryName: string,
  entryAbsPath: string,
  entryRelPath: string,
  targetRealDir: string,
  isSymlink: boolean,
  ctx: ScanContext
): Promise<ScannedEntryResult> {
  if (SKIPPED_DIR_NAMES.has(entryName.toLowerCase())) {
    return null;
  }
  const dirKey = toFsKey(targetRealDir);
  if (ctx.visitedDirs.has(dirKey)) {
    ctx.scanIssues.push({
      path: entryAbsPath,
      reason: isSymlink
        ? 'Skipped symlink cycle (directory already visited).'
        : 'Skipped directory cycle (directory already visited).',
    });
    return null;
  }
  ctx.visitedDirs.add(dirKey);
  const dir = await scanDirectory(
    entryAbsPath,
    targetRealDir,
    entryName,
    entryRelPath,
    ctx
  );
  return { kind: 'dir', dir };
}

async function scanDirent(
  parentAbsDir: string,
  parentRealDir: string,
  parentRelDir: string,
  entry: Dirent,
  ctx: ScanContext
): Promise<ScannedEntryResult> {
  const entryAbsPath = path.join(parentAbsDir, entry.name);
  const entryRelPath = parentRelDir ? `${parentRelDir}/${entry.name}` : entry.name;

  if (entry.isSymbolicLink()) {
    try {
      const linkTarget = await fs.readlink(entryAbsPath).catch(() => null);
      if (linkTarget && isUncPath(linkTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked remote UNC symlink target.',
        });
        return null;
      }
      const realTarget = await fs.realpath(entryAbsPath);
      if (isUncPath(realTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked remote UNC symlink target.',
        });
        return null;
      }
      if (isOutsideRootDir(ctx.realRoot, realTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked external symlink resolving outside scanned folder.',
        });
        return null;
      }
      const stat = await fs.stat(realTarget);
      if (stat.isDirectory()) {
        if (SKIPPED_DIR_NAMES.has(entry.name.toLowerCase())) {
          return null;
        }
        return enterSubdirectory(
          entry.name,
          entryAbsPath,
          entryRelPath,
          realTarget,
          true,
          ctx
        );
      }
      if (stat.isFile()) {
        return {
          kind: 'file',
          file: buildScannedFile(
            entry.name,
            entryRelPath,
            entryAbsPath,
            stat.size,
            stat.mtimeMs
          ),
        };
      }
      return null;
    } catch (err) {
      ctx.scanIssues.push({
        path: entryAbsPath,
        reason: formatScanError('Broken or unreadable symlink', err),
      });
      return null;
    }
  }

  if (entry.isDirectory()) {
    // Reuse parent realDir for non-symlink subdirectories to avoid redundant realpath syscalls
    return enterSubdirectory(
      entry.name,
      entryAbsPath,
      entryRelPath,
      path.join(parentRealDir, entry.name),
      false,
      ctx
    );
  }

  if (entry.isFile()) {
    return scanFileEntry(entry.name, entryAbsPath, entryRelPath, false, ctx);
  }

  // Fallback for dirents with unknown type (e.g., certain filesystems or reparse points)
  try {
    const lstat = await fs.lstat(entryAbsPath);
    const isSymlink = lstat.isSymbolicLink();
    let realTarget: string | null = null;
    if (isSymlink) {
      const linkTarget = await fs.readlink(entryAbsPath).catch(() => null);
      if (linkTarget && isUncPath(linkTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked remote UNC symlink target.',
        });
        return null;
      }
      realTarget = await fs.realpath(entryAbsPath);
      if (isUncPath(realTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked remote UNC symlink target.',
        });
        return null;
      }
      if (isOutsideRootDir(ctx.realRoot, realTarget)) {
        ctx.scanIssues.push({
          path: entryAbsPath,
          reason: 'Blocked external symlink resolving outside scanned folder.',
        });
        return null;
      }
    }
    const stat = realTarget ? await fs.stat(realTarget) : lstat;
    if (stat.isDirectory()) {
      if (SKIPPED_DIR_NAMES.has(entry.name.toLowerCase())) {
        return null;
      }
      const realTargetDir = realTarget ?? path.join(parentRealDir, entry.name);
      return enterSubdirectory(
        entry.name,
        entryAbsPath,
        entryRelPath,
        realTargetDir,
        isSymlink,
        ctx
      );
    }
    if (stat.isFile()) {
      return {
        kind: 'file',
        file: buildScannedFile(
          entry.name,
          entryRelPath,
          entryAbsPath,
          stat.size,
          stat.mtimeMs
        ),
      };
    }
    return null;
  } catch (err) {
    ctx.scanIssues.push({
      path: entryAbsPath,
      reason: formatScanError('Unable to read entry', err),
    });
    return null;
  }
}

async function scanDirectory(
  absDir: string,
  realDir: string,
  name: string,
  relPath: string,
  ctx: ScanContext
): Promise<ScannedImportDir> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true });
  } catch (err) {
    ctx.scanIssues.push({
      path: absDir,
      reason: formatScanError('Unable to read directory', err),
    });
    return {
      name,
      relPath,
      absPath: absDir,
      files: [],
      subdirs: [],
    };
  }

  entries.sort((a, b) => compareNames(a.name, b.name));

  const results = await mapWithConcurrency(entries, SCAN_CONCURRENCY, (entry) =>
    scanDirent(absDir, realDir, relPath, entry, ctx)
  );

  const files: ScannedImportFile[] = [];
  const subdirs: ScannedImportDir[] = [];
  for (const res of results) {
    if (!res) continue;
    if (res.kind === 'file') {
      files.push(res.file);
    } else {
      subdirs.push(res.dir);
    }
  }

  files.sort((a, b) => compareNames(a.name, b.name));
  subdirs.sort((a, b) => compareNames(a.name, b.name));

  return {
    name,
    relPath,
    absPath: absDir,
    files,
    subdirs,
  };
}

/**
 * Strictly read-only scan of an existing local directory tree for import detection.
 * Never modifies any file or directory on disk.
 */
export async function scanFolderForImport(
  rootDirPath: string
): Promise<ScannedImportTree> {
  if (!rootDirPath || typeof rootDirPath !== 'string' || rootDirPath.trim() === '') {
    throw new Error('Invalid folder path for import scan.');
  }
  if (isUncPath(rootDirPath)) {
    throw new Error('UNC network paths are not supported for import scanning.');
  }

  const absRoot = path.resolve(rootDirPath);
  const rootLinkTarget = await fs.readlink(absRoot).catch(() => null);
  if (rootLinkTarget && isUncPath(rootLinkTarget)) {
    throw new Error('UNC network paths are not supported for import scanning.');
  }
  let realRoot: string;
  try {
    realRoot = await fs.realpath(absRoot);
  } catch (err) {
    throw new Error(formatScanError(`Folder does not exist or cannot be accessed: "${absRoot}"`, err));
  }
  if (isUncPath(realRoot)) {
    throw new Error('UNC network paths are not supported for import scanning.');
  }

  let rootStat;
  try {
    rootStat = await fs.stat(realRoot);
  } catch (err) {
    throw new Error(formatScanError(`Folder does not exist or cannot be accessed: "${absRoot}"`, err));
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Selected path is not a directory: "${absRoot}".`);
  }

  const ctx: ScanContext = {
    realRoot,
    visitedDirs: new Set<string>([toFsKey(realRoot)]),
    scanIssues: [],
  };

  const rootName = path.basename(absRoot) || absRoot;
  const root = await scanDirectory(absRoot, realRoot, rootName, '', ctx);
  ctx.scanIssues.sort((a, b) => compareNames(a.path, b.path));

  return {
    root,
    scanIssues: ctx.scanIssues,
  };
}

/**
 * Collects all scanned file source paths so WorkspaceAccessGuard can approve them.
 */
export function collectScannedFileSources(
  dir: ScannedImportDir
): Array<{ sourcePath: string }> {
  const out: Array<{ sourcePath: string }> = [];
  const stack: ScannedImportDir[] = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const file of current.files) {
      out.push({ sourcePath: file.sourcePath });
    }
    for (let i = current.subdirs.length - 1; i >= 0; i--) {
      stack.push(current.subdirs[i]);
    }
  }
  return out;
}
