import crypto from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { sanitizeWindowsName } from '../src/core/pattern';
import { createEmptyVirtualDraft, normalizeRel } from '../src/core/virtualDraft';
import {
  EXCEL_PREVIEW_EXTS,
  PPTX_PREVIEW_EXTS,
  WORD_PREVIEW_EXTS,
  previewExcelBuffer,
  previewPptxBuffer,
  previewWordBuffer,
  validateOfficePreviewSize,
} from './office-preview';
import type {
  ExecutedItem,
  ExplorerEntry,
  ExplorerPreviewResult,
  FinalizeProgress,
  FinalizeResult,
  FinalizeSkippedItem,
  IndexExportFormat,
  OperationMode,
  PreviewDetailMode,
  TransactionBatch,
  VirtualDraftState,
  VirtualFinalizePayload,
  WorkspaceConfig,
} from '../src/core/types';
import { moveFileSafe, pathExists } from './fs-executor';
import {
  acquireWorkspaceMutationLock,
  isRelOutside,
  mapWithConcurrency,
  resolveRealWithAncestor,
  toFsKey,
} from './path-utils';
import { isUncPath } from './security';
import {
  appendHistoryBatch,
  getFinalBaseDir,
  getMetaDir,
  updateDraftState,
} from './store';

const SCOPED_WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

function assertSafeRelativeSegments(cleanRel: string, rawRel: string): void {
  if (!cleanRel) return;
  for (const seg of cleanRel.split('/')) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Invalid relative path segment in "${rawRel}".`);
    }
    if (/[<>:"\\|?*\x00-\x1f]/.test(seg) || /[. ]$/.test(seg)) {
      throw new Error(`Unsafe filename characters in "${rawRel}".`);
    }
    const dotIdx = seg.indexOf('.');
    const baseUpper = (dotIdx === -1 ? seg : seg.slice(0, dotIdx)).toUpperCase();
    if (SCOPED_WINDOWS_RESERVED.has(baseUpper)) {
      throw new Error(`Reserved Windows device name in "${rawRel}".`);
    }
  }
}

function resolveScopedPath(baseDir: string, relPath: string): string {
  const cleanRel = normalizeRel(relPath);
  assertSafeRelativeSegments(cleanRel, relPath);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = cleanRel
    ? path.resolve(resolvedBase, ...cleanRel.split('/'))
    : resolvedBase;
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (isRelOutside(relative)) {
    throw new Error(`Invalid path outside Base Folder: ${relPath}`);
  }
  return resolvedTarget;
}

export async function assertRealPathInside(
  baseDir: string,
  targetPath: string
): Promise<void> {
  const [realBase, realTarget] = await Promise.all([
    resolveRealWithAncestor(baseDir),
    resolveRealWithAncestor(targetPath),
  ]);
  const relative = path.relative(realBase, realTarget);
  if (isRelOutside(relative)) {
    throw new Error('Access blocked: path resolves outside Base Folder.');
  }
}

function requireBaseFolderName(workspace: WorkspaceConfig): string {
  const name = workspace.baseFolderName?.trim();
  if (!name) {
    throw new Error('Base Folder is not set for this workspace.');
  }
  return sanitizeWindowsName(name, 'Vault');
}

async function isRealPathInsideDir(
  candidatePath: string,
  parentDir: string
): Promise<boolean> {
  try {
    const [realCandidate, realParent] = await Promise.all([
      resolveRealWithAncestor(candidatePath),
      resolveRealWithAncestor(parentDir),
    ]);
    const rel = path.relative(realParent, realCandidate);
    return rel !== '' && !isRelOutside(rel);
  } catch {
    return false;
  }
}

/**
 * Lists only finalized entries inside the requested Base Folder directory.
 * Batches stat calls concurrently without any recursive tree scans.
 */
export async function listFinalizedDirectory(
  workspace: WorkspaceConfig,
  relDir = ''
): Promise<ExplorerEntry[]> {
  const baseName = requireBaseFolderName(workspace);
  const cleanRel = normalizeRel(relDir);
  const finalBase = getFinalBaseDir(workspace.rootPath, baseName);
  const finalDir = resolveScopedPath(finalBase, cleanRel);

  if (!(await pathExists(finalDir))) {
    return [];
  }
  await assertRealPathInside(workspace.rootPath, finalBase);
  const realBase = await resolveRealWithAncestor(finalBase);
  const realDir = await resolveRealWithAncestor(finalDir);
  if (isRelOutside(path.relative(realBase, realDir))) {
    throw new Error('Access blocked: path resolves outside Base Folder.');
  }

  const dirents = await fs.readdir(finalDir, { withFileTypes: true });
  const results = await mapWithConcurrency(
    dirents,
    16,
    async (d): Promise<ExplorerEntry | null> => {
      const absPath = path.join(finalDir, d.name);
      const isUnknownType = !d.isSymbolicLink() && !d.isDirectory() && !d.isFile();
      if (d.isSymbolicLink() || d.isDirectory() || isUnknownType) {
        try {
          const realEntry = await resolveRealWithAncestor(absPath);
          if (isRelOutside(path.relative(realBase, realEntry))) {
            return null;
          }
        } catch {
          return null;
        }
      }
      const stat = await fs.stat(absPath).catch(() => null);
      if (!stat) return null;

      return {
        name: d.name,
        relPath: cleanRel ? `${cleanRel}/${d.name}` : d.name,
        absPath,
        isDir: stat.isDirectory(),
        sizeBytes: stat.isFile() ? stat.size : 0,
        mtimeMs: stat.mtimeMs,
        origin: 'finalized',
      };
    }
  );

  return results.filter((entry): entry is ExplorerEntry => entry !== null);
}

export async function collectFinalizedSubtree(
  workspace: WorkspaceConfig,
  relDir: string
): Promise<{
  dirs: string[];
  files: Array<{
    relPath: string;
    absPath: string;
    sizeBytes: number;
    mtimeMs: number;
  }>;
}> {
  const baseName = requireBaseFolderName(workspace);
  const finalBase = getFinalBaseDir(workspace.rootPath, baseName);
  const cleanRoot = normalizeRel(relDir);
  const rootAbs = resolveScopedPath(finalBase, cleanRoot);
  if (!(await pathExists(rootAbs))) {
    return { dirs: [], files: [] };
  }
  await assertRealPathInside(workspace.rootPath, finalBase);
  const realBase = await resolveRealWithAncestor(finalBase);
  const realRoot = await resolveRealWithAncestor(rootAbs);
  if (isRelOutside(path.relative(realBase, realRoot))) {
    throw new Error('Access blocked: path resolves outside Base Folder.');
  }

  const dirs: string[] = [];
  const files: Array<{
    relPath: string;
    absPath: string;
    sizeBytes: number;
    mtimeMs: number;
  }> = [];
  const visitedDirs = new Set<string>();

  const walk = async (curAbs: string, curRel: string): Promise<void> => {
    let realDir: string;
    try {
      realDir = await fs.realpath(curAbs);
      if (isRelOutside(path.relative(realBase, realDir))) {
        return;
      }
    } catch {
      return;
    }
    const dirKey = toFsKey(realDir);
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);

    let entries;
    try {
      entries = await fs.readdir(curAbs, { withFileTypes: true });
    } catch {
      return;
    }

    await mapWithConcurrency(entries, 12, async (entry) => {
      const entryAbs = path.join(curAbs, entry.name);
      const entryRel = curRel ? `${curRel}/${entry.name}` : entry.name;
      const isUnknownType = !entry.isSymbolicLink() && !entry.isDirectory() && !entry.isFile();
      if (entry.isSymbolicLink() || isUnknownType) {
        try {
          const realEntry = await resolveRealWithAncestor(entryAbs);
          if (isRelOutside(path.relative(realBase, realEntry))) {
            return;
          }
          if (visitedDirs.has(toFsKey(realEntry))) {
            return;
          }
        } catch {
          return;
        }
      }
      const stat = await fs.stat(entryAbs).catch(() => null);
      if (!stat) return;
      if (stat.isDirectory()) {
        dirs.push(entryRel);
        await walk(entryAbs, entryRel);
      } else if (stat.isFile()) {
        files.push({
          relPath: entryRel,
          absPath: entryAbs,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    });
  };

  await walk(rootAbs, cleanRoot);
  return { dirs, files };
}

export async function resolveOpenableItemAbs(
  workspace: WorkspaceConfig,
  relPath: string,
  origin: 'draft' | 'finalized',
  sourcePath?: string
): Promise<string> {
  if (origin === 'finalized') {
    const baseName = requireBaseFolderName(workspace);
    const finalBase = getFinalBaseDir(workspace.rootPath, baseName);
    const scoped = resolveScopedPath(finalBase, relPath);
    if (await pathExists(finalBase)) {
      await assertRealPathInside(workspace.rootPath, finalBase);
    }
    if (await pathExists(scoped)) {
      await assertRealPathInside(finalBase, scoped);
    }
    return scoped;
  }
  if (origin !== 'draft') {
    throw new Error('Invalid explorer item origin.');
  }
  if (!sourcePath || typeof sourcePath !== 'string' || isUncPath(sourcePath)) {
    throw new Error(`Source file is missing: ${relPath}`);
  }
  const linkTarget = await fs.readlink(sourcePath).catch(() => null);
  if (linkTarget && isUncPath(linkTarget)) {
    throw new Error('Remote network paths are blocked.');
  }
  const realSource = await fs.realpath(sourcePath).catch(() => null);
  if (!realSource || isUncPath(realSource)) {
    throw new Error(`Source file is missing: ${relPath}`);
  }
  return realSource;
}

/**
 * Executes all virtual draft folders & files onto disk under Base Folder in a single pass.
 * Reports progress and gracefully skips locked/missing files instead of failing healthy transfers.
 */
export async function finalizeVirtualDraftToBase(
  workspace: WorkspaceConfig,
  mode: OperationMode,
  payload: VirtualFinalizePayload,
  onProgress?: (progress: FinalizeProgress) => void
): Promise<FinalizeResult> {
  const releaseLock = acquireWorkspaceMutationLock(workspace.rootPath, 'finalize or undo');

  try {
    const baseName = requireBaseFolderName(workspace);
    const finalBase = getFinalBaseDir(workspace.rootPath, baseName);
    const dirs = payload.dirs.map(normalizeRel).filter(Boolean);
    const files = payload.files.map((f) => ({
      relPath: normalizeRel(f.relPath),
      sourcePath: f.sourcePath,
    }));

    if (dirs.length === 0 && files.length === 0) {
      throw new Error('Nothing in the draft preview to finalize yet.');
    }

    await assertRealPathInside(workspace.rootPath, finalBase);

    const dirSetLower = new Set(dirs.map((d) => d.toLowerCase()));
    const seenTargetsLower = new Set<string>();
    await Promise.all(
      files.map(async (file) => {
        const targetLower = file.relPath.toLowerCase();
        if (seenTargetsLower.has(targetLower)) {
          throw new Error(`Duplicate target path in draft: "${file.relPath}".`);
        }
        if (dirSetLower.has(targetLower)) {
          throw new Error(
            `Target path "${file.relPath}" conflicts with a folder in the draft.`
          );
        }
        seenTargetsLower.add(targetLower);

        const finalFileAbs = resolveScopedPath(finalBase, file.relPath);
        await assertRealPathInside(finalBase, finalFileAbs);
        if (await pathExists(finalFileAbs)) {
          throw new Error(
            `Cannot finalize: "${file.relPath}" already exists in "${baseName}". Rename or remove it in File Explorer first.`
          );
        }
      })
    );

    const createdDirs: string[] = [];
    const createdDirsLower = new Set<string>();
    const ensuredDirsLower = new Set<string>();
    const realRoot = await resolveRealWithAncestor(workspace.rootPath);
    const resolvedBase = path.resolve(finalBase);
    const resolvedBaseKey = toFsKey(resolvedBase);

    const ensureDirTracked = async (dirAbs: string): Promise<void> => {
      const resolvedTarget = path.resolve(dirAbs);
      const targetKey = toFsKey(resolvedTarget);
      if (ensuredDirsLower.has(targetKey)) return;

      const realTarget = await resolveRealWithAncestor(resolvedTarget);
      if (isRelOutside(path.relative(realRoot, realTarget))) {
        throw new Error('Access blocked: path resolves outside Base Folder.');
      }

      const toCreate: string[] = [];
      let cursor = resolvedTarget;

      while (!(await pathExists(cursor))) {
        toCreate.push(cursor);
        if (toFsKey(cursor) === resolvedBaseKey) break;
        const parent = path.dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }

      for (let i = toCreate.length - 1; i >= 0; i--) {
        const target = toCreate[i];
        await fs.mkdir(target, { recursive: true });
        const key = toFsKey(target);
        if (!createdDirsLower.has(key)) {
          createdDirsLower.add(key);
          createdDirs.push(target);
        }
        ensuredDirsLower.add(key);
      }
      ensuredDirsLower.add(targetKey);
    };

    const sortedDirs = [...dirs].sort((a, b) => {
      const depthDiff = a.split('/').length - b.split('/').length;
      if (depthDiff !== 0) return depthDiff;
      return a.localeCompare(b);
    });

    try {
      await ensureDirTracked(finalBase);
      for (const dirRel of sortedDirs) {
        const finalDirAbs = resolveScopedPath(finalBase, dirRel);
        await assertRealPathInside(finalBase, finalDirAbs);
        await ensureDirTracked(finalDirAbs);
      }
    } catch (dirErr) {
      for (let i = createdDirs.length - 1; i >= 0; i--) {
        await fs.rmdir(createdDirs[i]).catch(() => {});
      }
      throw dirErr;
    }

    // Track source occurrences by canonical path so duplicated/aliased virtual copies
    // don't unlink a source before all copies have been written.
    const sourceKeyByFile = new Map<(typeof files)[number], string>();
    const sourceTotalCount = new Map<string, number>();
    await mapWithConcurrency(files, 16, async (file) => {
      let canonical = path.resolve(file.sourcePath);
      if (file.sourcePath && !isUncPath(file.sourcePath)) {
        const linkTarget = await fs.readlink(file.sourcePath).catch(() => null);
        if (!linkTarget || !isUncPath(linkTarget)) {
          const real = await fs.realpath(file.sourcePath).catch(() => null);
          if (real && !isUncPath(real)) {
            canonical = real;
          }
        }
      }
      sourceKeyByFile.set(file, toFsKey(canonical));
    });
    for (const file of files) {
      const key = sourceKeyByFile.get(file) ?? toFsKey(file.sourcePath);
      sourceTotalCount.set(key, (sourceTotalCount.get(key) ?? 0) + 1);
    }
    const sourceSeenCount = new Map<string, number>();
    const sourceHadSkip = new Set<string>();

    const executedItems: ExecutedItem[] = [];
    const executedRelLower = new Set<string>();
    const skipped: FinalizeSkippedItem[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      onProgress?.({
        processed: i,
        total: files.length,
        currentFile: file.relPath,
      });

      const key = sourceKeyByFile.get(file) ?? toFsKey(file.sourcePath);
      const seen = (sourceSeenCount.get(key) ?? 0) + 1;
      sourceSeenCount.set(key, seen);
      const total = sourceTotalCount.get(key) ?? 1;

      try {
        if (!file.sourcePath || isUncPath(file.sourcePath)) {
          throw new Error('Remote or invalid source path is blocked.');
        }
        const linkTarget = await fs.readlink(file.sourcePath).catch(() => null);
        if (linkTarget && isUncPath(linkTarget)) {
          throw new Error('Remote network paths are blocked.');
        }
        const realSource = await fs.realpath(file.sourcePath).catch(() => null);
        if (realSource && isUncPath(realSource)) {
          throw new Error('Remote network paths are blocked.');
        }
        if (!(await pathExists(file.sourcePath))) {
          sourceHadSkip.add(key);
          skipped.push({
            relPath: file.relPath,
            sourcePath: file.sourcePath,
            reason: 'Source file no longer exists on disk.',
          });
          continue;
        }

        const finalFileAbs = resolveScopedPath(finalBase, file.relPath);
        await assertRealPathInside(finalBase, finalFileAbs);
        await ensureDirTracked(path.dirname(finalFileAbs));

        const isFinalizedOriginCopy = await isRealPathInsideDir(
          file.sourcePath,
          finalBase
        );
        const shouldMove =
          mode === 'move' &&
          !isFinalizedOriginCopy &&
          !sourceHadSkip.has(key) &&
          seen === total;

        if (shouldMove) {
          await moveFileSafe(file.sourcePath, finalFileAbs);
          executedItems.push({
            sourcePath: file.sourcePath,
            targetPath: finalFileAbs,
            mode: 'move',
          });
          executedRelLower.add(file.relPath.toLowerCase());
        } else {
          await fs.copyFile(file.sourcePath, finalFileAbs, fs.constants.COPYFILE_EXCL);
          executedItems.push({
            sourcePath: file.sourcePath,
            targetPath: finalFileAbs,
            mode: 'copy',
          });
          executedRelLower.add(file.relPath.toLowerCase());
        }
      } catch (err) {
        sourceHadSkip.add(key);
        skipped.push({
          relPath: file.relPath,
          sourcePath: file.sourcePath,
          reason: err instanceof Error ? err.message : 'File locked or unreadable.',
        });
      }
    }

    onProgress?.({
      processed: files.length,
      total: files.length,
      currentFile: '',
    });

    // Clean up any legacy temp directory and atomically update persisted virtual draft
    await fs
      .rm(path.join(getMetaDir(workspace.rootPath), 'temp'), {
        recursive: true,
        force: true,
      })
      .catch(() => {});

    if (skipped.length === 0) {
      await updateDraftState(
        workspace.rootPath,
        (curDraft) => ({
          ...createEmptyVirtualDraft(),
          ...(curDraft.deckFiles?.length ? { deckFiles: curDraft.deckFiles } : {}),
        }),
        workspace.activeBaseId
      );
    } else if (executedRelLower.size > 0) {
      await updateDraftState(
        workspace.rootPath,
        (curDraft) => ({
          ...curDraft,
          files: curDraft.files.filter(
            (df) => !executedRelLower.has(normalizeRel(df.relPath).toLowerCase())
          ),
        }),
        workspace.activeBaseId
      );
    }

    if (executedItems.length === 0 && createdDirs.length === 0) {
      return { batch: null, skipped };
    }

    const summary =
      skipped.length > 0
        ? `Finalized ${executedItems.length} file(s), skipped ${skipped.length} locked/missing`
        : `Finalized ${executedItems.length} file(s) & ${sortedDirs.length} folder(s) into ${baseName}`;

    const batch: TransactionBatch = {
      id: crypto.randomUUID(),
      timestampIso: new Date().toISOString(),
      mode,
      summary,
      createdDirs,
      items: executedItems,
      reverted: false,
    };

    await appendHistoryBatch(workspace.rootPath, batch, workspace.activeBaseId);
    return { batch, skipped };
  } finally {
    releaseLock();
  }
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const TEXT_EXTS = new Set([
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.tsv',
  '.log',
  '.xml',
  '.yaml',
  '.yml',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.css',
  '.sql',
  '.py',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.sh',
  '.bat',
  '.ps1',
]);

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_SLICE_BYTES_FOCUSED = 32 * 1024;
const MAX_TEXT_SLICE_BYTES_FULL = 256 * 1024;
const MAX_PARSED_PREVIEW_CACHE = 32;

const parsedPreviewCache = new Map<string, ExplorerPreviewResult>();
const inFlightPreviewRequests = new Map<string, Promise<ExplorerPreviewResult>>();

export function clearParsedPreviewCache(): void {
  parsedPreviewCache.clear();
}

let officeWorker: Worker | null = null;
let officeWorkerSeq = 0;
const officeWorkerPending = new Map<
  number,
  {
    resolve: (value: ExplorerPreviewResult) => void;
    reject: (err: Error) => void;
  }
>();

export function resolvePreviewWorkerPath(
  baseDir = __dirname,
  existsCheck: (candidate: string) => boolean = existsSync
): string | null {
  const candidate = path.join(baseDir, 'preview-worker.cjs');
  const asarSegment = `${path.sep}app.asar${path.sep}`;
  if (candidate.includes(asarSegment)) {
    const unpacked = candidate.replace(
      asarSegment,
      `${path.sep}app.asar.unpacked${path.sep}`
    );
    if (existsCheck(unpacked)) {
      return unpacked;
    }
  }
  return existsCheck(candidate) ? candidate : null;
}

function getOfficePreviewWorker(): Worker | null {
  if (officeWorker) return officeWorker;
  const workerPath = resolvePreviewWorkerPath();
  if (!workerPath) return null;
  try {
    const worker = new Worker(workerPath);
    worker.unref();
    worker.on(
      'message',
      (msg: {
        id: number;
        ok: boolean;
        result?: ExplorerPreviewResult;
        error?: string;
      }) => {
        const pending = officeWorkerPending.get(msg.id);
        if (!pending) return;
        officeWorkerPending.delete(msg.id);
        if (msg.ok && msg.result) {
          pending.resolve(msg.result);
        } else {
          pending.reject(new Error(msg.error || 'Preview worker failed.'));
        }
      }
    );
    const cleanupWorker = (err: Error) => {
      if (officeWorker === worker) {
        officeWorker = null;
      }
      for (const [id, pending] of officeWorkerPending.entries()) {
        officeWorkerPending.delete(id);
        pending.reject(err);
      }
    };
    worker.on('error', (err) => {
      cleanupWorker(err instanceof Error ? err : new Error(String(err)));
    });
    worker.on('exit', (code) => {
      if (code !== 0) {
        cleanupWorker(new Error(`Preview worker exited with code ${code}.`));
      } else if (officeWorker === worker) {
        officeWorker = null;
      }
    });
    officeWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

const OFFICE_PREVIEW_WORKER_TIMEOUT_MS = 15_000;

function terminateOfficeWorker(worker: Worker, reason: Error): void {
  if (officeWorker === worker) {
    officeWorker = null;
  }
  for (const [id, pending] of officeWorkerPending.entries()) {
    officeWorkerPending.delete(id);
    pending.reject(reason);
  }
  void worker.terminate().catch(() => {});
}

async function runOfficePreview(
  absPath: string,
  ext: string,
  detailMode: PreviewDetailMode
): Promise<ExplorerPreviewResult> {
  const workerPath = resolvePreviewWorkerPath();
  if (workerPath) {
    const worker = getOfficePreviewWorker();
    if (!worker) {
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: 0,
        reason: 'Isolated Office preview worker could not be started.',
      };
    }
    try {
      return await new Promise<ExplorerPreviewResult>((resolve, reject) => {
        const id = ++officeWorkerSeq;
        const timer = setTimeout(() => {
          if (!officeWorkerPending.delete(id)) return;
          const timeoutErr = new Error('Preview parsing timed out.');
          terminateOfficeWorker(worker, timeoutErr);
          reject(timeoutErr);
        }, OFFICE_PREVIEW_WORKER_TIMEOUT_MS);
        officeWorkerPending.set(id, {
          resolve: (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        worker.postMessage({ id, absPath, ext, detailMode });
      });
    } catch (err) {
      // Never fall back to in-process parsing if the isolated worker failed or timed out
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: 0,
        reason:
          err instanceof Error && err.message
            ? `Could not safely preview this Office document (${err.message}).`
            : 'Could not safely preview this Office document.',
      };
    }
  }

  const buf = await fs.readFile(absPath);
  if (EXCEL_PREVIEW_EXTS.has(ext)) {
    return previewExcelBuffer(buf, ext, detailMode);
  }
  if (WORD_PREVIEW_EXTS.has(ext)) {
    return previewWordBuffer(buf, detailMode);
  }
  return previewPptxBuffer(buf, detailMode);
}

function getCachedParsedPreview(key: string): ExplorerPreviewResult | undefined {
  const hit = parsedPreviewCache.get(key);
  if (!hit) return undefined;
  parsedPreviewCache.delete(key);
  parsedPreviewCache.set(key, hit);
  return hit;
}

function setCachedParsedPreview(key: string, result: ExplorerPreviewResult): void {
  if (parsedPreviewCache.has(key)) {
    parsedPreviewCache.delete(key);
  } else if (parsedPreviewCache.size >= MAX_PARSED_PREVIEW_CACHE) {
    const oldest = parsedPreviewCache.keys().next().value;
    if (oldest !== undefined) parsedPreviewCache.delete(oldest);
  }
  parsedPreviewCache.set(key, result);
}

export async function readExplorerItemPreview(
  workspace: WorkspaceConfig,
  relPath: string,
  origin: 'draft' | 'finalized',
  sourcePath?: string,
  registerPdfPreview?: (absPath: string, sizeBytes?: number, mtimeMs?: number) => string,
  detailMode: PreviewDetailMode = 'focused',
  registerMediaPreview?: (
    absPath: string,
    mimeType: string,
    sizeBytes?: number,
    mtimeMs?: number
  ) => string
): Promise<ExplorerPreviewResult> {
  const absPath = await resolveOpenableItemAbs(workspace, relPath, origin, sourcePath);
  const stat = await fs.stat(absPath);
  if (!stat.isFile()) {
    return {
      kind: 'unsupported',
      ext: '',
      sizeBytes: 0,
      reason: 'Cannot preview folders.',
    };
  }

  const ext = path.extname(absPath || relPath).toLowerCase();
  const imageMime = IMAGE_MIME_BY_EXT[ext];
  if (imageMime) {
    if (stat.size > MAX_IMAGE_BYTES) {
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: stat.size,
        reason: 'Image exceeds 15 MB Quick Preview limit.',
      };
    }
    if (registerMediaPreview) {
      return {
        kind: 'image',
        mimeType: imageMime,
        previewUrl: registerMediaPreview(absPath, imageMime, stat.size, stat.mtimeMs),
      };
    }
    const buf = await fs.readFile(absPath);
    return {
      kind: 'image',
      mimeType: imageMime,
      dataUrl: `data:${imageMime};base64,${buf.toString('base64')}`,
    };
  }

  if (ext === '.pdf') {
    if (stat.size > MAX_PDF_BYTES) {
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: stat.size,
        reason: 'PDF exceeds 20 MB Quick Preview limit.',
      };
    }
    if (registerPdfPreview) {
      return {
        kind: 'pdf',
        previewUrl: registerPdfPreview(absPath, stat.size, stat.mtimeMs),
      };
    }
    const buf = await fs.readFile(absPath);
    return {
      kind: 'pdf',
      dataUrl: `data:application/pdf;base64,${buf.toString('base64')}`,
    };
  }

  const cacheKey = `${toFsKey(absPath)}::${stat.size}::${stat.mtimeMs}::${detailMode}`;
  const cached = getCachedParsedPreview(cacheKey);
  if (cached) {
    return cached;
  }

  if (
    EXCEL_PREVIEW_EXTS.has(ext) ||
    WORD_PREVIEW_EXTS.has(ext) ||
    PPTX_PREVIEW_EXTS.has(ext)
  ) {
    const sizeErr = validateOfficePreviewSize(ext, stat.size);
    if (sizeErr) {
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: stat.size,
        reason: sizeErr,
      };
    }
    const existing = inFlightPreviewRequests.get(cacheKey);
    if (existing) return existing;
    const job = runOfficePreview(absPath, ext, detailMode)
      .then((res) => {
        if (res.kind !== 'unsupported') {
          setCachedParsedPreview(cacheKey, res);
        }
        return res;
      })
      .finally(() => {
        inFlightPreviewRequests.delete(cacheKey);
      });
    inFlightPreviewRequests.set(cacheKey, job);
    return job;
  }

  if (ext === '.doc' || ext === '.ppt') {
    return {
      kind: 'unsupported',
      ext,
      sizeBytes: stat.size,
      reason:
        'Legacy binary .doc/.ppt (Office 97-2003) cannot be previewed directly — double-click to open externally.',
    };
  }

  if (TEXT_EXTS.has(ext) || ext === '') {
    const existing = inFlightPreviewRequests.get(cacheKey);
    if (existing) return existing;
    const job = (async (): Promise<ExplorerPreviewResult> => {
      const textByteLimit =
        detailMode === 'focused'
          ? MAX_TEXT_SLICE_BYTES_FOCUSED
          : MAX_TEXT_SLICE_BYTES_FULL;
      const readLen = Math.min(stat.size, textByteLimit);
      const fh = await fs.open(absPath, 'r');
      try {
        const buf = Buffer.alloc(readLen);
        const { bytesRead } = await fh.read(buf, 0, readLen, 0);
        const slice = buf.subarray(0, bytesRead);
        if (slice.includes(0)) {
          return {
            kind: 'unsupported',
            ext,
            sizeBytes: stat.size,
            reason: 'Binary file — double-click to open externally.',
          };
        }
        const res: ExplorerPreviewResult = {
          kind: 'text',
          text: slice.toString('utf-8'),
          truncated: stat.size > textByteLimit,
        };
        setCachedParsedPreview(cacheKey, res);
        return res;
      } finally {
        await fh.close();
      }
    })().finally(() => {
      inFlightPreviewRequests.delete(cacheKey);
    });
    inFlightPreviewRequests.set(cacheKey, job);
    return job;
  }

  return {
    kind: 'unsupported',
    ext,
    sizeBytes: stat.size,
    reason: 'Preview not available for this file type — double-click to open externally.',
  };
}

const MAX_HASH_CACHE = 2000;
const fileHashCache = new Map<string, string>();

function sha256File(absPath: string, size: number, mtimeMs: number): Promise<string> {
  const cacheKey = `${toFsKey(absPath)}::${size}::${mtimeMs}`;
  const cached = fileHashCache.get(cacheKey);
  if (cached) {
    // Refresh insertion order for LRU behavior
    fileHashCache.delete(cacheKey);
    fileHashCache.set(cacheKey, cached);
    return Promise.resolve(cached);
  }

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(absPath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => {
      const digest = hash.digest('hex');
      if (fileHashCache.size >= MAX_HASH_CACHE) {
        const oldest = fileHashCache.keys().next().value;
        if (oldest !== undefined) fileHashCache.delete(oldest);
      }
      fileHashCache.set(cacheKey, digest);
      resolve(digest);
    });
    stream.on('error', reject);
  });
}

/**
 * Finds duplicate file contents across draft files and existing finalized files.
 * Stats live disk sizes/mtimes first and only streams SHA-256 for colliding size groups.
 */
export async function findDuplicateDraftFiles(
  workspace: WorkspaceConfig,
  draftFiles: Array<{ relPath: string; sourcePath: string; sizeBytes: number; mtimeMs: number }>
): Promise<Record<string, string[]>> {
  if (draftFiles.length === 0) return {};

  type HashCandidate = {
    key: string;
    label: string;
    absPath: string;
    sizeBytes: number;
    mtimeMs: number;
    isDraft: boolean;
  };

  const liveDraftCandidates = await mapWithConcurrency(draftFiles, 6, async (f) => {
    const stat = await fs.stat(f.sourcePath).catch(() => null);
    return {
      key: normalizeRel(f.relPath).toLowerCase(),
      label: normalizeRel(f.relPath),
      absPath: f.sourcePath,
      sizeBytes: stat?.isFile() ? stat.size : f.sizeBytes,
      mtimeMs: stat?.isFile() ? stat.mtimeMs : f.mtimeMs,
      isDraft: true,
    } satisfies HashCandidate;
  });

  const candidates: HashCandidate[] = [...liveDraftCandidates];

  if (workspace.baseFolderName?.trim()) {
    const finalizedTree = await collectFinalizedSubtree(workspace, '').catch(() => ({
      dirs: [],
      files: [],
    }));
    for (const ff of finalizedTree.files) {
      candidates.push({
        key: `final::${normalizeRel(ff.relPath).toLowerCase()}`,
        label: `${normalizeRel(ff.relPath)} (Saved)`,
        absPath: ff.absPath,
        sizeBytes: ff.sizeBytes,
        mtimeMs: ff.mtimeMs,
        isDraft: false,
      });
    }
  }

  const bySize = new Map<number, HashCandidate[]>();
  for (const c of candidates) {
    const bucket = bySize.get(c.sizeBytes) ?? [];
    bucket.push(c);
    bySize.set(c.sizeBytes, bucket);
  }

  const duplicatesByDraftRel: Record<string, string[]> = {};

  for (const group of bySize.values()) {
    if (group.length < 2 || !group.some((item) => item.isDraft)) continue;

    const byHash = new Map<string, HashCandidate[]>();
    await mapWithConcurrency(group, 8, async (item) => {
      const digest = await sha256File(item.absPath, item.sizeBytes, item.mtimeMs).catch(
        () => null
      );
      if (!digest) return;
      const list = byHash.get(digest) ?? [];
      list.push(item);
      byHash.set(digest, list);
    });

    for (const sameHashItems of byHash.values()) {
      if (sameHashItems.length < 2) continue;
      for (const item of sameHashItems) {
        if (!item.isDraft) continue;
        const others = sameHashItems
          .filter((other) => other.key !== item.key)
          .map((other) => other.label);
        if (others.length > 0) {
          duplicatesByDraftRel[item.key] = others;
        }
      }
    }
  }

  return duplicatesByDraftRel;
}

function escapeCsvCell(value: string): string {
  // Prefix spreadsheet formula starters (even after leading spaces/newlines) to prevent CSV injection in Excel
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function safeIsoDate(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toISOString();
  } catch {
    return '';
  }
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export async function generateWorkspaceIndexContent(
  workspace: WorkspaceConfig,
  draft: VirtualDraftState,
  format: IndexExportFormat
): Promise<{ content: string; defaultFileName: string; fileCount: number }> {
  const baseName = requireBaseFolderName(workspace);
  const finalizedTree = await collectFinalizedSubtree(workspace, '').catch(() => ({
    dirs: [],
    files: [],
  }));

  interface IndexRow {
    status: 'Draft' | 'Finalized';
    folderRel: string;
    fileName: string;
    relPath: string;
    sourcePath: string;
    sizeBytes: number;
    mtimeIso: string;
  }

  const rowMap = new Map<string, IndexRow>();
  for (const ff of finalizedTree.files) {
    const cleanRel = normalizeRel(ff.relPath);
    const slashIdx = cleanRel.lastIndexOf('/');
    rowMap.set(cleanRel.toLowerCase(), {
      status: 'Finalized',
      folderRel: slashIdx === -1 ? '' : cleanRel.slice(0, slashIdx),
      fileName: slashIdx === -1 ? cleanRel : cleanRel.slice(slashIdx + 1),
      relPath: cleanRel,
      sourcePath: ff.absPath,
      sizeBytes: ff.sizeBytes,
      mtimeIso: safeIsoDate(ff.mtimeMs),
    });
  }

  for (const df of draft.files) {
    const cleanRel = normalizeRel(df.relPath);
    const slashIdx = cleanRel.lastIndexOf('/');
    rowMap.set(cleanRel.toLowerCase(), {
      status: 'Draft',
      folderRel: slashIdx === -1 ? '' : cleanRel.slice(0, slashIdx),
      fileName: slashIdx === -1 ? cleanRel : cleanRel.slice(slashIdx + 1),
      relPath: cleanRel,
      sourcePath: df.sourcePath,
      sizeBytes: df.sizeBytes,
      mtimeIso: safeIsoDate(df.mtimeMs),
    });
  }

  const rows = [...rowMap.values()].sort((a, b) =>
    a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' })
  );

  if (format === 'csv') {
    const header = ['Status', 'Folder', 'File Name', 'Relative Path', 'Source Path', 'Size Bytes', 'Modified ISO'];
    const lines = [
      header.map(escapeCsvCell).join(','),
      ...rows.map((r) =>
        [
          r.status,
          r.folderRel || '.',
          r.fileName,
          r.relPath,
          r.sourcePath,
          String(r.sizeBytes),
          r.mtimeIso,
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];
    return {
      content: lines.join('\r\n'),
      defaultFileName: `${baseName}_index.csv`,
      fileCount: rows.length,
    };
  }

  const mdLines = [
    `# ${baseName} — File Index`,
    '',
    `Generated: ${new Date().toISOString()} (${rows.length} file(s))`,
    '',
    '| Status | Folder | File Name | Size (B) | Source Path |',
    '| --- | --- | --- | ---: | --- |',
    ...rows.map(
      (r) =>
        `| ${escapeMarkdownCell(r.status)} | ${escapeMarkdownCell(r.folderRel || '.')} | ${escapeMarkdownCell(r.fileName)} | ${r.sizeBytes} | ${escapeMarkdownCell(r.sourcePath)} |`
    ),
    '',
  ];
  return {
    content: mdLines.join('\n'),
    defaultFileName: `${baseName}_index.md`,
    fileCount: rows.length,
  };
}
