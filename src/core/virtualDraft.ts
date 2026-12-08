import {
  buildTreeFolderIndex,
  computeNodeCode,
  findNodePath,
  resolveEffectivePatterns,
  resolveNodeFolderSegments,
  type TreeFolderEntry,
} from './hierarchy';
import {
  extractExistingMaxSeq,
  formatFileName,
  sanitizeWindowsName,
} from './pattern';
import { stripNodeIndexPrefixFromOrig } from './routing';
import {
  getSchemaForNodePath,
  renderFileNameFromSchema,
  resolveEffectiveFileBlocks,
} from './schema';
import type {
  ExplorerEntry,
  ExplorerListing,
  StagedFile,
  VirtualDraftFile,
  VirtualDraftState,
  VirtualFinalizePayload,
  WorkspaceConfig,
} from './types';

export function createEmptyVirtualDraft(): VirtualDraftState {
  return {
    syncedClassDirs: {},
    dirs: [],
    files: [],
  };
}

export function normalizeRel(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export function parentRelOf(relPath: string): string {
  const clean = normalizeRel(relPath);
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

export function baseNameOf(relPath: string): string {
  const clean = normalizeRel(relPath);
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

function makeUniqueVirtualName(
  desiredName: string,
  existingLower: Set<string>,
  isDir = false
): string {
  if (!existingLower.has(desiredName.toLowerCase())) {
    return desiredName;
  }
  const dotIdx = isDir ? -1 : desiredName.lastIndexOf('.');
  const stem = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
  const ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';
  let counter = 2;
  while (true) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!existingLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
}

function dedupeDirsWithAncestors(dirs: Iterable<string>): string[] {
  const seen = new Map<string, string>();
  for (const raw of dirs) {
    const clean = normalizeRel(raw);
    if (!clean) continue;
    const parts = clean.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const seg = parts.slice(0, i).join('/');
      const key = seg.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, seg);
      }
    }
  }
  return [...seen.values()].sort((a, b) => {
    const depthDiff = a.split('/').length - b.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function replacePathPrefix(relPath: string, oldPrefix: string, newPrefix: string): string {
  const clean = normalizeRel(relPath);
  const oldClean = normalizeRel(oldPrefix);
  const newClean = normalizeRel(newPrefix);
  const cleanLower = clean.toLowerCase();
  const oldLower = oldClean.toLowerCase();
  if (cleanLower === oldLower) return newClean;
  if (cleanLower.startsWith(`${oldLower}/`)) {
    const suffix = clean.slice(oldClean.length);
    return newClean ? `${newClean}${suffix}` : suffix.replace(/^\/+/, '');
  }
  return clean;
}

function isSameOrDescendant(relPath: string, prefix: string): boolean {
  const clean = normalizeRel(relPath).toLowerCase();
  const prefixLower = normalizeRel(prefix).toLowerCase();
  return clean === prefixLower || clean.startsWith(`${prefixLower}/`);
}

function withPreservedDeck(
  prev: VirtualDraftState,
  next: Omit<VirtualDraftState, 'deckFiles'>
): VirtualDraftState {
  return prev.deckFiles !== undefined ? { ...next, deckFiles: prev.deckFiles } : next;
}

function getDirectVirtualChildNames(state: VirtualDraftState, parentRel: string): string[] {
  const cleanParentLower = normalizeRel(parentRel).toLowerCase();
  const names: string[] = [];
  for (const dir of state.dirs) {
    if (parentRelOf(dir).toLowerCase() === cleanParentLower) {
      names.push(baseNameOf(dir));
    }
  }
  for (const file of state.files) {
    if (parentRelOf(file.relPath).toLowerCase() === cleanParentLower) {
      names.push(baseNameOf(file.relPath));
    }
  }
  return names;
}

function getDirectVirtualFileNames(state: VirtualDraftState, parentRel: string): string[] {
  const cleanParentLower = normalizeRel(parentRel).toLowerCase();
  const names: string[] = [];
  for (const file of state.files) {
    if (parentRelOf(file.relPath).toLowerCase() === cleanParentLower) {
      names.push(baseNameOf(file.relPath));
    }
  }
  return names;
}

function renderDesiredFileNameForPath(
  workspace: WorkspaceConfig,
  nodePath: NonNullable<ReturnType<typeof findNodePath>>,
  nodeCode: string,
  seq: number,
  staged: Pick<
    StagedFile,
    'originalName' | 'ext' | 'mtimeMs' | 'customTag' | 'fieldValues'
  >,
  cachedSchema?: ReturnType<typeof getSchemaForNodePath>,
  cachedHasCustomFile?: boolean,
  cachedHasLegacyOverride?: boolean,
  cachedLegacyPatterns?: { filePattern: string; seqPadding: number }
): string {
  const node = nodePath[nodePath.length - 1];
  const nodeSegments = nodePath.map((n) => n.index);
  const cleanedOrig = stripNodeIndexPrefixFromOrig(
    staged.originalName,
    nodeSegments
  );
  const schema = cachedSchema ?? getSchemaForNodePath(workspace, nodePath);
  const hasCustomFile =
    cachedHasCustomFile ?? resolveEffectiveFileBlocks(workspace, nodePath).source !== 'preset';
  const hasLegacyOverride =
    cachedHasLegacyOverride ??
    nodePath.some((n) => n.filePattern !== null && n.filePattern.trim() !== '');

  if (hasCustomFile || (schema && !hasLegacyOverride)) {
    return renderFileNameFromSchema(
      schema ?? undefined,
      nodePath,
      seq,
      { ...staged, originalName: cleanedOrig },
      workspace.codeSeparator
    );
  }

  const { filePattern, seqPadding } =
    cachedLegacyPatterns ?? resolveEffectivePatterns(workspace, node.id);
  return formatFileName(filePattern, {
    code: nodeCode,
    className: node.name,
    seq,
    defaultPadding: seqPadding,
    orig: cleanedOrig,
    tag: staged.customTag,
    mtimeMs: staged.mtimeMs,
    ext: staged.ext,
  });
}

function renderDesiredFileName(
  workspace: WorkspaceConfig,
  targetNodeId: string,
  seq: number,
  staged: Pick<
    StagedFile,
    'originalName' | 'ext' | 'mtimeMs' | 'customTag' | 'fieldValues'
  >
): string {
  const nodePath = findNodePath(workspace.tree, targetNodeId);
  if (!nodePath || nodePath.length === 0) {
    return `${staged.originalName}${staged.ext}`;
  }
  const node = nodePath[nodePath.length - 1];
  const code = computeNodeCode(workspace.tree, node.id, workspace.codeSeparator);
  return renderDesiredFileNameForPath(workspace, nodePath, code, seq, staged);
}

/**
 * Reconciles virtual draft folders and non-manually-edited file names with
 * the current Tree View + schemas completely in memory.
 */
export function syncVirtualDraftWithTree(
  state: VirtualDraftState,
  workspace: WorkspaceConfig,
  finalizedNamesByDir: Record<string, string[]> = {}
): VirtualDraftState {
  if (!workspace.baseFolderName?.trim()) return state;

  const allEntries = buildTreeFolderIndex(workspace);
  const entryByNodeId = new Map<string, TreeFolderEntry>();
  const desiredByNodeId = new Map<string, string>();
  for (const entry of allEntries) {
    const rel = normalizeRel(entry.relDir);
    if (rel) {
      entryByNodeId.set(entry.node.id, entry);
      desiredByNodeId.set(entry.node.id, rel);
    }
  }

  // 1. Rename/move synced class folders atomically using longest matching previous prefix
  // so simultaneous swaps (e.g. class 1 <-> class 2) never clobber each other
  const prevSynced = { ...state.syncedClassDirs };
  const moves: Array<{ prevRel: string; desiredRel: string; prevLower: string }> = [];
  for (const entry of allEntries) {
    const desiredRel = desiredByNodeId.get(entry.node.id);
    if (!desiredRel) continue;
    const prevRel = prevSynced[entry.node.id];
    if (prevRel && prevRel !== desiredRel) {
      moves.push({ prevRel, desiredRel, prevLower: prevRel.toLowerCase() });
    }
  }
  moves.sort((a, b) => b.prevRel.length - a.prevRel.length);

  const remapPath = (targetPath: string): string => {
    for (const m of moves) {
      if (isSameOrDescendant(targetPath, m.prevRel)) {
        return replacePathPrefix(targetPath, m.prevRel, m.desiredRel);
      }
    }
    return targetPath;
  };

  let dirs = state.dirs.map(remapPath);
  let files = state.files.map((f) => ({
    ...f,
    relPath: remapPath(f.relPath),
  }));
  for (const desiredRel of desiredByNodeId.values()) {
    dirs.push(desiredRel);
  }

  // 2. Remove empty virtual folders belonging to deleted Tree View classes
  const activeDesiredLower = new Set(
    [...desiredByNodeId.values()].map((rel) => rel.toLowerCase())
  );
  for (const [oldId, oldRel] of Object.entries(prevSynced)) {
    if (desiredByNodeId.has(oldId)) continue;
    if (activeDesiredLower.has(oldRel.toLowerCase())) continue;

    const oldLower = oldRel.toLowerCase();
    const hasFileUnder = files.some((f) => isSameOrDescendant(f.relPath, oldRel));
    const hasNonDeletedSubdir = dirs.some(
      (d) =>
        d.toLowerCase().startsWith(`${oldLower}/`) &&
        activeDesiredLower.has(d.toLowerCase())
    );
    if (!hasFileUnder && !hasNonDeletedSubdir) {
      dirs = dirs.filter((d) => !isSameOrDescendant(d, oldRel));
    }
  }

  dirs = dedupeDirsWithAncestors([
    ...desiredByNodeId.values(),
    ...dirs,
    ...files.map((f) => parentRelOf(f.relPath)).filter(Boolean),
  ]);

  // 3. Recompute auto-formatted filenames for non-manually-edited files still in their assigned folder
  const autoFilesByNode = new Map<string, VirtualDraftFile[]>();
  const autoFileIds = new Set<string>();
  for (const file of files) {
    if (!file.targetNodeId || file.manuallyEdited) continue;
    const desiredNodeRel = desiredByNodeId.get(file.targetNodeId);
    if (!desiredNodeRel) continue;
    if (parentRelOf(file.relPath).toLowerCase() !== desiredNodeRel.toLowerCase()) {
      continue;
    }
    autoFileIds.add(file.id);
    const list = autoFilesByNode.get(file.targetNodeId) ?? [];
    list.push(file);
    autoFilesByNode.set(file.targetNodeId, list);
  }

  if (autoFilesByNode.size > 0) {
    const staticFilesByDir = new Map<string, string[]>();
    for (const f of files) {
      if (autoFileIds.has(f.id)) continue;
      const pKey = parentRelOf(f.relPath).toLowerCase();
      const bucket = staticFilesByDir.get(pKey);
      if (bucket) bucket.push(baseNameOf(f.relPath));
      else staticFilesByDir.set(pKey, [baseNameOf(f.relPath)]);
    }

    const staticDirsByParent = new Map<string, string[]>();
    for (const d of dirs) {
      const pKey = parentRelOf(d).toLowerCase();
      const bucket = staticDirsByParent.get(pKey);
      if (bucket) bucket.push(baseNameOf(d));
      else staticDirsByParent.set(pKey, [baseNameOf(d)]);
    }

    const occupiedLowerByDir = new Map<string, Set<string>>();
    const seqByDir = new Map<string, number>();

    for (const [nodeId, nodeFiles] of autoFilesByNode.entries()) {
      const desiredNodeRel = desiredByNodeId.get(nodeId);
      const treeEntry = entryByNodeId.get(nodeId);
      if (!desiredNodeRel || !treeEntry) continue;
      const code = treeEntry.code;
      const desiredKey = desiredNodeRel.toLowerCase();
      const fileInfo = resolveEffectiveFileBlocks(workspace, treeEntry.nodePath);
      const effectiveBlocks = fileInfo.blocks;
      const cachedSchema = getSchemaForNodePath(workspace, treeEntry.nodePath);
      const cachedHasCustomFile = fileInfo.source !== 'preset';
      const cachedHasLegacyOverride = treeEntry.nodePath.some(
        (n) => n.filePattern !== null && n.filePattern.trim() !== ''
      );
      const cachedLegacyPatterns = cachedHasLegacyOverride
        ? resolveEffectivePatterns(workspace, nodeId)
        : undefined;

      let occupiedLower = occupiedLowerByDir.get(desiredKey);
      let seq = seqByDir.get(desiredKey);
      if (!occupiedLower || seq === undefined) {
        const finalizedNames = Object.prototype.hasOwnProperty.call(
          finalizedNamesByDir,
          desiredKey
        )
          ? finalizedNamesByDir[desiredKey]
          : [];
        const staticVirtualFileNames = staticFilesByDir.get(desiredKey) ?? [];
        const staticVirtualDirNames = staticDirsByParent.get(desiredKey) ?? [];
        const staticFileNames = [...staticVirtualFileNames, ...finalizedNames];
        occupiedLower = new Set(
          [...staticVirtualDirNames, ...staticFileNames].map((n) => n.toLowerCase())
        );
        occupiedLowerByDir.set(desiredKey, occupiedLower);
        seq =
          extractExistingMaxSeq(
            staticFileNames,
            code,
            effectiveBlocks,
            workspace.codeSeparator
          ) + 1;
      }

      for (const file of nodeFiles) {
        const desiredName = renderDesiredFileNameForPath(
          workspace,
          treeEntry.nodePath,
          code,
          seq,
          file,
          cachedSchema,
          cachedHasCustomFile,
          cachedHasLegacyOverride,
          cachedLegacyPatterns
        );
        const uniqueName = makeUniqueVirtualName(desiredName, occupiedLower);
        occupiedLower.add(uniqueName.toLowerCase());
        seq += 1;
        file.relPath = `${desiredNodeRel}/${uniqueName}`;
      }
      seqByDir.set(desiredKey, seq);
    }
  }

  const nextSyncedClassDirs: Record<string, string> = {};
  for (const [id, rel] of desiredByNodeId.entries()) {
    nextSyncedClassDirs[id] = rel;
  }

  return withPreservedDeck(state, {
    syncedClassDirs: nextSyncedClassDirs,
    dirs,
    files,
  });
}

/**
 * Stages files into the virtual draft preview instantly without copying bytes to disk.
 */
export function stageFilesIntoVirtualDraft(
  state: VirtualDraftState,
  workspace: WorkspaceConfig,
  stagedFiles: StagedFile[],
  targetNodeId: string,
  finalizedNamesInTarget: string[] = []
): { nextState: VirtualDraftState; stagedCount: number; targetRelDir: string } {
  const nodePath = findNodePath(workspace.tree, targetNodeId);
  if (!nodePath || nodePath.length === 0) {
    throw new Error('Target folder class not found in Tree View.');
  }
  const node = nodePath[nodePath.length - 1];
  const code = computeNodeCode(workspace.tree, node.id, workspace.codeSeparator);
  const targetRelDir = normalizeRel(
    resolveNodeFolderSegments(workspace, node.id).join('/')
  );

  const dirs = dedupeDirsWithAncestors([...state.dirs, targetRelDir]);
  const nextDraftScope = { ...state, dirs };
  const existingVirtualNames = getDirectVirtualChildNames(nextDraftScope, targetRelDir);
  const existingVirtualFileNames = getDirectVirtualFileNames(
    nextDraftScope,
    targetRelDir
  );
  const combinedExisting = [...existingVirtualNames, ...finalizedNamesInTarget];
  const existingLower = new Set(combinedExisting.map((n) => n.toLowerCase()));
  const effectiveBlocks = resolveEffectiveFileBlocks(workspace, nodePath).blocks;
  let seq =
    extractExistingMaxSeq(
      [...existingVirtualFileNames, ...finalizedNamesInTarget],
      code,
      effectiveBlocks,
      workspace.codeSeparator
    ) + 1;

  const nodeSegments = nodePath.map((n) => n.index);
  const newFiles: VirtualDraftFile[] = [];
  for (const staged of stagedFiles) {
    const cleanedOrig = stripNodeIndexPrefixFromOrig(
      staged.originalName,
      nodeSegments
    );
    const desiredName = renderDesiredFileName(workspace, targetNodeId, seq, staged);
    const uniqueName = makeUniqueVirtualName(desiredName, existingLower);
    existingLower.add(uniqueName.toLowerCase());
    seq += 1;

    newFiles.push({
      id: staged.id,
      relPath: targetRelDir ? `${targetRelDir}/${uniqueName}` : uniqueName,
      sourcePath: staged.sourcePath,
      targetNodeId,
      originalName: cleanedOrig,
      ext: staged.ext,
      sizeBytes: staged.sizeBytes,
      mtimeMs: staged.mtimeMs,
      fieldValues: staged.fieldValues,
      customTag: staged.customTag,
      manuallyEdited: false,
    });
  }

  return {
    nextState: withPreservedDeck(state, {
      syncedClassDirs: {
        ...state.syncedClassDirs,
        [targetNodeId]: targetRelDir,
      },
      dirs,
      files: [...state.files, ...newFiles],
    }),
    stagedCount: newFiles.length,
    targetRelDir,
  };
}

export interface StagedRoutePreview {
  targetRelDir: string;
  targetFileName: string;
}

/**
 * Computes the exact resulting folder + schema-rendered filename for each
 * suggested deck route without mutating draft state.
 */
export function previewStagedRouteTargets(
  state: VirtualDraftState,
  workspace: WorkspaceConfig,
  stagedFiles: StagedFile[],
  targetNodeIdByFileId: Record<string, string>,
  finalizedNamesByDir: Record<string, string[]> = {}
): Record<string, StagedRoutePreview> {
  const out: Record<string, StagedRoutePreview> = {};
  const dirTrack = new Map<
    string,
    { seq: number; occupiedLower: Set<string>; targetRelDir: string }
  >();

  for (const file of stagedFiles) {
    const targetNodeId = targetNodeIdByFileId[file.id];
    if (!targetNodeId) continue;
    const nodePath = findNodePath(workspace.tree, targetNodeId);
    if (!nodePath || nodePath.length === 0) continue;

    const targetRelDir = normalizeRel(
      resolveNodeFolderSegments(workspace, targetNodeId).join('/')
    );
    const dirKey = targetRelDir.toLowerCase();

    let tracker = dirTrack.get(dirKey);
    if (!tracker) {
      const finalizedNames = finalizedNamesByDir[dirKey] ?? [];
      const existingVirtualNames = getDirectVirtualChildNames(state, targetRelDir);
      const existingVirtualFileNames = getDirectVirtualFileNames(
        state,
        targetRelDir
      );
      const occupiedLower = new Set(
        [...existingVirtualNames, ...finalizedNames].map((n) => n.toLowerCase())
      );
      const code = computeNodeCode(
        workspace.tree,
        targetNodeId,
        workspace.codeSeparator
      );
      const effectiveBlocks = resolveEffectiveFileBlocks(
        workspace,
        nodePath
      ).blocks;
      const seq =
        extractExistingMaxSeq(
          [...existingVirtualFileNames, ...finalizedNames],
          code,
          effectiveBlocks,
          workspace.codeSeparator
        ) + 1;
      tracker = { seq, occupiedLower, targetRelDir };
      dirTrack.set(dirKey, tracker);
    }

    const desiredName = renderDesiredFileName(
      workspace,
      targetNodeId,
      tracker.seq,
      file
    );
    const uniqueName = makeUniqueVirtualName(desiredName, tracker.occupiedLower);
    tracker.occupiedLower.add(uniqueName.toLowerCase());
    tracker.seq += 1;

    out[file.id] = {
      targetRelDir: tracker.targetRelDir,
      targetFileName: uniqueName,
    };
  }

  return out;
}

export function virtualCreateFolder(
  state: VirtualDraftState,
  parentRelDir: string,
  folderName: string,
  finalizedSiblingNames: string[] = []
): { nextState: VirtualDraftState; createdRel: string } {
  const cleanParent = normalizeRel(parentRelDir);
  const safeName = sanitizeWindowsName(folderName, 'New Folder');
  const existingNames = [
    ...getDirectVirtualChildNames(state, cleanParent),
    ...finalizedSiblingNames,
  ];
  const uniqueName = makeUniqueVirtualName(
    safeName,
    new Set(existingNames.map((n) => n.toLowerCase())),
    true
  );
  const createdRel = cleanParent ? `${cleanParent}/${uniqueName}` : uniqueName;

  return {
    nextState: {
      ...state,
      dirs: dedupeDirsWithAncestors([...state.dirs, createdRel]),
    },
    createdRel,
  };
}

function isSyncedClassFolderOrAncestor(
  syncedClassDirs: Record<string, string>,
  targetRel: string
): boolean {
  const cleanTarget = normalizeRel(targetRel);
  if (!cleanTarget) return false;
  return Object.values(syncedClassDirs).some((dirRel) => {
    const cleanSynced = normalizeRel(dirRel);
    return cleanSynced !== '' && isSameOrDescendant(cleanSynced, cleanTarget);
  });
}

export function virtualRenameItem(
  state: VirtualDraftState,
  relPath: string,
  newName: string,
  finalizedSiblingNames: string[] = []
): { nextState: VirtualDraftState; renamedRel: string } {
  const cleanRel = normalizeRel(relPath);
  if (!cleanRel) throw new Error('Cannot rename Base Folder root.');
  if (isSyncedClassFolderOrAncestor(state.syncedClassDirs, cleanRel)) {
    throw new Error('Class folders managed by Tree View must be renamed in Tree View.');
  }

  const oldName = baseNameOf(cleanRel);
  const parentRel = parentRelOf(cleanRel);
  if (newName.replace(/[<>:"/\\|?*\x00-\x1f.\s]/g, '') === '') {
    throw new Error('Please enter a valid non-empty name.');
  }
  const safeNew = sanitizeWindowsName(newName);
  const destRel = parentRel ? `${parentRel}/${safeNew}` : safeNew;

  if (oldName.toLowerCase() !== safeNew.toLowerCase()) {
    const siblingNamesLower = new Set(
      [...getDirectVirtualChildNames(state, parentRel), ...finalizedSiblingNames]
        .filter((n) => n.toLowerCase() !== oldName.toLowerCase())
        .map((n) => n.toLowerCase())
    );
    if (siblingNamesLower.has(safeNew.toLowerCase())) {
      throw new Error(`An item named "${safeNew}" already exists here.`);
    }
  }

  const dirs = dedupeDirsWithAncestors(
    state.dirs.map((d) => replacePathPrefix(d, cleanRel, destRel))
  );
  const cleanRelLower = cleanRel.toLowerCase();
  const files = state.files.map((f) => {
    const fLower = normalizeRel(f.relPath).toLowerCase();
    if (fLower === cleanRelLower) {
      return { ...f, relPath: destRel, manuallyEdited: true };
    }
    if (fLower.startsWith(`${cleanRelLower}/`)) {
      return { ...f, relPath: replacePathPrefix(f.relPath, cleanRel, destRel) };
    }
    return f;
  });

  const syncedClassDirs: Record<string, string> = {};
  for (const [id, dirRel] of Object.entries(state.syncedClassDirs)) {
    syncedClassDirs[id] = replacePathPrefix(dirRel, cleanRel, destRel);
  }

  return {
    nextState: withPreservedDeck(state, { syncedClassDirs, dirs, files }),
    renamedRel: destRel,
  };
}

export function virtualMoveItems(
  state: VirtualDraftState,
  relPaths: string[],
  destRelDir: string,
  finalizedDestNames: string[] = []
): VirtualDraftState {
  const cleanDest = normalizeRel(destRelDir);
  const uniqueSources: string[] = [];
  for (const raw of relPaths) {
    const clean = normalizeRel(raw);
    if (!clean) continue;
    if (!uniqueSources.some((u) => u.toLowerCase() === clean.toLowerCase())) {
      uniqueSources.push(clean);
    }
  }
  // Drop descendants already covered by an ancestor move
  const effectiveSources = uniqueSources.filter(
    (src) =>
      !uniqueSources.some(
        (other) =>
          other.toLowerCase() !== src.toLowerCase() &&
          src.toLowerCase().startsWith(`${other.toLowerCase()}/`)
      )
  );

  let nextDirs = [...state.dirs];
  let nextFiles = [...state.files];
  const nextSynced = { ...state.syncedClassDirs };
  let didMove = false;

  const occupiedDestLower = new Set(
    [...getDirectVirtualChildNames(state, cleanDest), ...finalizedDestNames].map((n) =>
      n.toLowerCase()
    )
  );

  for (const cleanSrc of effectiveSources) {
    if (isSyncedClassFolderOrAncestor(state.syncedClassDirs, cleanSrc)) {
      throw new Error('Class folders managed by Tree View must be moved in Tree View.');
    }
    const itemName = baseNameOf(cleanSrc);
    const destRel = cleanDest ? `${cleanDest}/${itemName}` : itemName;
    if (cleanSrc.toLowerCase() === destRel.toLowerCase()) continue;

    if (
      cleanDest.toLowerCase() === cleanSrc.toLowerCase() ||
      cleanDest.toLowerCase().startsWith(`${cleanSrc.toLowerCase()}/`)
    ) {
      throw new Error(`Cannot move "${itemName}" into itself.`);
    }

    if (occupiedDestLower.has(itemName.toLowerCase())) {
      throw new Error(`"${itemName}" already exists in the destination folder.`);
    }
    occupiedDestLower.add(itemName.toLowerCase());
    didMove = true;

    nextDirs = nextDirs.map((d) => replacePathPrefix(d, cleanSrc, destRel));
    const srcLower = cleanSrc.toLowerCase();
    nextFiles = nextFiles.map((f) => {
      const fLower = normalizeRel(f.relPath).toLowerCase();
      if (fLower === srcLower) {
        return { ...f, relPath: destRel, manuallyEdited: true };
      }
      if (fLower.startsWith(`${srcLower}/`)) {
        return { ...f, relPath: replacePathPrefix(f.relPath, cleanSrc, destRel) };
      }
      return f;
    });
    for (const [id, dirRel] of Object.entries(nextSynced)) {
      nextSynced[id] = replacePathPrefix(dirRel, cleanSrc, destRel);
    }
  }

  if (!didMove) return state;
  if (cleanDest) nextDirs.push(cleanDest);

  return withPreservedDeck(state, {
    syncedClassDirs: nextSynced,
    dirs: dedupeDirsWithAncestors(nextDirs),
    files: nextFiles,
  });
}

export interface VirtualCopySourceItem {
  relPath: string;
  origin: 'draft' | 'finalized';
  isDir: boolean;
  /** Required when copying a finalized file */
  absPath?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  /** Optional pre-fetched tree entries when copying a finalized directory */
  finalizedSubtree?: {
    dirs: string[];
    files: Array<{
      relPath: string;
      absPath: string;
      sizeBytes: number;
      mtimeMs: number;
    }>;
  };
}

export function virtualCopyItems(
  state: VirtualDraftState,
  items: VirtualCopySourceItem[],
  destRelDir: string,
  finalizedDestNames: string[] = [],
  makeId: () => string = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
): VirtualDraftState {
  const cleanDest = normalizeRel(destRelDir);
  const nextDirs = [...state.dirs, ...(cleanDest ? [cleanDest] : [])];
  const nextFiles = [...state.files];

  const occupiedLower = new Set(
    [...getDirectVirtualChildNames(state, cleanDest), ...finalizedDestNames].map((n) =>
      n.toLowerCase()
    )
  );

  for (const item of items) {
    const cleanSrc = normalizeRel(item.relPath);
    if (!cleanSrc) continue;
    const itemName = baseNameOf(cleanSrc);
    const targetName = makeUniqueVirtualName(itemName, occupiedLower, item.isDir);
    occupiedLower.add(targetName.toLowerCase());
    const destRootRel = cleanDest ? `${cleanDest}/${targetName}` : targetName;

    if (item.origin === 'draft') {
      if (item.isDir) {
        nextDirs.push(destRootRel);
        const srcPrefixLower = `${cleanSrc.toLowerCase()}/`;
        const copiedRelLower = new Set<string>();
        for (const d of state.dirs) {
          if (normalizeRel(d).toLowerCase().startsWith(srcPrefixLower)) {
            const suffix = normalizeRel(d).slice(cleanSrc.length);
            nextDirs.push(`${destRootRel}${suffix}`);
          }
        }
        for (const f of state.files) {
          if (normalizeRel(f.relPath).toLowerCase().startsWith(srcPrefixLower)) {
            const suffix = normalizeRel(f.relPath).slice(cleanSrc.length);
            const rel = `${destRootRel}${suffix}`;
            copiedRelLower.add(rel.toLowerCase());
            nextFiles.push({
              ...f,
              id: makeId(),
              relPath: rel,
              manuallyEdited: true,
            });
          }
        }
        // Preserve existing finalized files inside hybrid draft/finalized folders
        if (item.finalizedSubtree) {
          for (const subDir of item.finalizedSubtree.dirs) {
            if (normalizeRel(subDir).toLowerCase().startsWith(srcPrefixLower)) {
              const suffix = normalizeRel(subDir).slice(cleanSrc.length);
              nextDirs.push(`${destRootRel}${suffix}`);
            }
          }
          for (const subFile of item.finalizedSubtree.files) {
            const cleanSub = normalizeRel(subFile.relPath);
            if (!cleanSub.toLowerCase().startsWith(srcPrefixLower)) continue;
            const suffix = cleanSub.slice(cleanSrc.length);
            const rel = `${destRootRel}${suffix}`;
            if (copiedRelLower.has(rel.toLowerCase())) continue;
            const fName = baseNameOf(cleanSub);
            const dotIdx = fName.lastIndexOf('.');
            nextFiles.push({
              id: makeId(),
              relPath: rel,
              sourcePath: subFile.absPath,
              originalName: dotIdx > 0 ? fName.slice(0, dotIdx) : fName,
              ext: dotIdx > 0 ? fName.slice(dotIdx) : '',
              sizeBytes: subFile.sizeBytes,
              mtimeMs: subFile.mtimeMs,
              manuallyEdited: true,
            });
          }
        }
      } else {
        const srcFile = state.files.find(
          (f) => normalizeRel(f.relPath).toLowerCase() === cleanSrc.toLowerCase()
        );
        if (srcFile) {
          nextFiles.push({
            ...srcFile,
            id: makeId(),
            relPath: destRootRel,
            manuallyEdited: true,
          });
        }
      }
    } else {
      // Finalized item copied into virtual draft
      if (!item.isDir && item.absPath) {
        const dotIdx = itemName.lastIndexOf('.');
        const stem = dotIdx > 0 ? itemName.slice(0, dotIdx) : itemName;
        const ext = dotIdx > 0 ? itemName.slice(dotIdx) : '';
        nextFiles.push({
          id: makeId(),
          relPath: destRootRel,
          sourcePath: item.absPath,
          originalName: stem,
          ext,
          sizeBytes: item.sizeBytes ?? 0,
          mtimeMs: item.mtimeMs ?? Date.now(),
          manuallyEdited: true,
        });
      } else if (item.isDir && item.finalizedSubtree) {
        nextDirs.push(destRootRel);
        const srcPrefixLower = `${cleanSrc.toLowerCase()}/`;
        for (const subDir of item.finalizedSubtree.dirs) {
          if (normalizeRel(subDir).toLowerCase().startsWith(srcPrefixLower)) {
            const suffix = normalizeRel(subDir).slice(cleanSrc.length);
            nextDirs.push(`${destRootRel}${suffix}`);
          }
        }
        for (const subFile of item.finalizedSubtree.files) {
          const cleanSub = normalizeRel(subFile.relPath);
          if (!cleanSub.toLowerCase().startsWith(srcPrefixLower)) continue;
          const suffix = cleanSub.slice(cleanSrc.length);
          const fName = baseNameOf(cleanSub);
          const dotIdx = fName.lastIndexOf('.');
          nextFiles.push({
            id: makeId(),
            relPath: `${destRootRel}${suffix}`,
            sourcePath: subFile.absPath,
            originalName: dotIdx > 0 ? fName.slice(0, dotIdx) : fName,
            ext: dotIdx > 0 ? fName.slice(dotIdx) : '',
            sizeBytes: subFile.sizeBytes,
            mtimeMs: subFile.mtimeMs,
            manuallyEdited: true,
          });
        }
      }
    }
  }

  return withPreservedDeck(state, {
    syncedClassDirs: { ...state.syncedClassDirs },
    dirs: dedupeDirsWithAncestors(nextDirs),
    files: nextFiles,
  });
}

export function virtualDeleteItems(
  state: VirtualDraftState,
  relPaths: string[]
): VirtualDraftState {
  const targets = relPaths.map(normalizeRel).filter(Boolean);
  if (targets.length === 0) return state;

  const isTargeted = (candidate: string): boolean =>
    targets.some((t) => isSameOrDescendant(candidate, t));

  return withPreservedDeck(state, {
    syncedClassDirs: { ...state.syncedClassDirs },
    dirs: state.dirs.filter(
      (d) =>
        !isTargeted(d) || isSyncedClassFolderOrAncestor(state.syncedClassDirs, d)
    ),
    files: state.files.filter((f) => !isTargeted(f.relPath)),
  });
}

function splitFileNameParts(fileName: string): { stem: string; ext: string } {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx > 0) {
    return { stem: fileName.slice(0, dotIdx), ext: fileName.slice(dotIdx) };
  }
  return { stem: fileName, ext: '' };
}

/**
 * Removes draft files matching `relPaths` from the virtual draft and converts them
 * back into `StagedFile` items for the File Deck, restoring their original source names.
 */
export function extractDraftFilesToDeck(
  state: VirtualDraftState,
  relPaths: string[]
): { nextState: VirtualDraftState; restoredFiles: StagedFile[] } {
  const targets = relPaths.map(normalizeRel).filter(Boolean);
  if (targets.length === 0) {
    return { nextState: state, restoredFiles: [] };
  }

  const isTargeted = (candidate: string): boolean =>
    targets.some((t) => isSameOrDescendant(candidate, t));

  const extracted: VirtualDraftFile[] = [];
  const remainingFiles: VirtualDraftFile[] = [];
  for (const file of state.files) {
    if (isTargeted(file.relPath)) {
      extracted.push(file);
    } else {
      remainingFiles.push(file);
    }
  }

  if (extracted.length === 0) {
    return { nextState: state, restoredFiles: [] };
  }

  const restoredFiles: StagedFile[] = extracted.map((f) => {
    const sourceBase = f.sourcePath.split(/[/\\]+/).filter(Boolean).pop() ?? '';
    const parsed = sourceBase ? splitFileNameParts(sourceBase) : null;
    const originalName = parsed?.stem || f.originalName;
    const ext = parsed ? parsed.ext : f.ext;
    return {
      id: f.id,
      sourcePath: f.sourcePath,
      originalName,
      ext,
      targetNodeId: f.targetNodeId ?? '',
      customTag: f.customTag,
      fieldValues: f.fieldValues,
      sizeBytes: f.sizeBytes,
      mtimeMs: f.mtimeMs,
    };
  });

  return {
    nextState: withPreservedDeck(state, {
      syncedClassDirs: { ...state.syncedClassDirs },
      dirs: state.dirs,
      files: remainingFiles,
    }),
    restoredFiles,
  };
}

export function buildMergedExplorerListing(
  state: VirtualDraftState,
  baseFolderName: string,
  currentRelDir: string,
  finalizedEntries: ExplorerEntry[]
): ExplorerListing {
  const cleanRel = normalizeRel(currentRelDir);
  const cleanRelLower = cleanRel.toLowerCase();
  const merged = new Map<string, ExplorerEntry>();

  for (const entry of finalizedEntries) {
    merged.set(entry.name.toLowerCase(), entry);
  }

  for (const dirRel of state.dirs) {
    if (parentRelOf(dirRel).toLowerCase() !== cleanRelLower) continue;
    const name = baseNameOf(dirRel);
    const existing = merged.get(name.toLowerCase());
    if (existing && existing.origin === 'finalized' && existing.isDir) {
      continue;
    }
    merged.set(name.toLowerCase(), {
      name,
      relPath: dirRel,
      absPath: '',
      isDir: true,
      sizeBytes: 0,
      mtimeMs: 0,
      origin: 'draft',
    });
  }

  for (const file of state.files) {
    if (parentRelOf(file.relPath).toLowerCase() !== cleanRelLower) continue;
    const name = baseNameOf(file.relPath);
    merged.set(name.toLowerCase(), {
      name,
      relPath: file.relPath,
      absPath: file.sourcePath,
      isDir: false,
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
      origin: 'draft',
    });
  }

  const entries = [...merged.values()].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    currentRelDir: cleanRel,
    baseFolderName,
    draftFileCount: state.files.length,
    entries,
  };
}

export function buildFinalizePayload(state: VirtualDraftState): VirtualFinalizePayload {
  const dirs = dedupeDirsWithAncestors([
    ...state.dirs,
    ...state.files.map((f) => parentRelOf(f.relPath)).filter(Boolean),
  ]);
  const files = state.files.map((f) => ({
    relPath: normalizeRel(f.relPath),
    sourcePath: f.sourcePath,
  }));
  return { dirs, files };
}

/**
 * Stages OS files directly into a non-class Explorer folder without requiring a Tree node.
 */
export function stageFilesIntoCustomVirtualDir(
  state: VirtualDraftState,
  stagedFiles: StagedFile[],
  destRelDir: string,
  finalizedNamesInTarget: string[] = []
): { nextState: VirtualDraftState; stagedCount: number; targetRelDir: string } {
  const cleanDest = normalizeRel(destRelDir);
  const dirs = cleanDest
    ? dedupeDirsWithAncestors([...state.dirs, cleanDest])
    : [...state.dirs];
  const existingNames = [
    ...getDirectVirtualChildNames({ ...state, dirs }, cleanDest),
    ...finalizedNamesInTarget,
  ];
  const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));

  const newFiles: VirtualDraftFile[] = [];
  for (const staged of stagedFiles) {
    const rawName = `${staged.originalName}${staged.ext}`;
    const safeName = sanitizeWindowsName(rawName, 'file');
    const uniqueName = makeUniqueVirtualName(safeName, existingLower);
    existingLower.add(uniqueName.toLowerCase());

    newFiles.push({
      id: staged.id,
      relPath: cleanDest ? `${cleanDest}/${uniqueName}` : uniqueName,
      sourcePath: staged.sourcePath,
      originalName: staged.originalName,
      ext: staged.ext,
      sizeBytes: staged.sizeBytes,
      mtimeMs: staged.mtimeMs,
      fieldValues: staged.fieldValues,
      customTag: staged.customTag,
      manuallyEdited: true,
    });
  }

  return {
    nextState: withPreservedDeck(state, {
      syncedClassDirs: { ...state.syncedClassDirs },
      dirs,
      files: [...state.files, ...newFiles],
    }),
    stagedCount: newFiles.length,
    targetRelDir: cleanDest,
  };
}

/**
 * Finds the Tree View nodeId whose resolved folder path equals the given relDir, if any.
 */
export function findNodeIdByFolderRel(
  workspace: WorkspaceConfig,
  relDir: string
): string | null {
  const cleanLower = normalizeRel(relDir).toLowerCase();
  if (!cleanLower) return null;
  for (const entry of buildTreeFolderIndex(workspace)) {
    if (normalizeRel(entry.relDir).toLowerCase() === cleanLower) {
      return entry.node.id;
    }
  }
  return null;
}
