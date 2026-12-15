import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDefaultWorkspace } from '../src/core/hierarchy';
import { sanitizeWindowsName } from '../src/core/pattern';
import { createDefaultSchemas } from '../src/core/schema';
import { createEmptyVirtualDraft } from '../src/core/virtualDraft';
import { toFsKey } from './path-utils';
import type {
  BaseFolderProfileSummary,
  ClassNode,
  SchemaBlock,
  TransactionBatch,
  VirtualDraftState,
  WorkspaceConfig,
} from '../src/core/types';

const META_DIR_NAME = '.referencer';
const WORKSPACE_FILE = 'workspace.json';
const HISTORY_FILE = 'history.json';
const DRAFT_STATE_FILE = 'draft-state.json';
const BASES_INDEX_FILE = 'bases.json';
const BASES_DIR_NAME = 'bases';
const DEFAULT_BASE_ID = 'default';
const MAX_HISTORY_BATCHES = 500;

interface BasesIndex {
  version: 1;
  activeBaseId: string;
  bases: BaseFolderProfileSummary[];
}

const fileLocks = new Map<string, Promise<unknown>>();

function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = toFsKey(filePath);
  const prev = fileLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const cleanup = next.then(
    () => {
      if (fileLocks.get(key) === cleanup) {
        fileLocks.delete(key);
      }
    },
    () => {
      if (fileLocks.get(key) === cleanup) {
        fileLocks.delete(key);
      }
    }
  );
  fileLocks.set(key, cleanup);
  return next;
}

export function getMetaDir(rootPath: string): string {
  return path.join(rootPath, META_DIR_NAME);
}

export function normalizeBaseId(baseId?: string): string {
  const trimmed = typeof baseId === 'string' ? baseId.trim() : '';
  if (!trimmed || trimmed === DEFAULT_BASE_ID) {
    return DEFAULT_BASE_ID;
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
    throw new Error('Invalid base folder profile ID.');
  }
  return trimmed;
}

function getBasesIndexPath(rootPath: string): string {
  return path.join(getMetaDir(rootPath), BASES_INDEX_FILE);
}

export function getBaseMetaDir(rootPath: string, baseId?: string): string {
  const safeId = normalizeBaseId(baseId);
  return safeId === DEFAULT_BASE_ID
    ? getMetaDir(rootPath)
    : path.join(getMetaDir(rootPath), BASES_DIR_NAME, safeId);
}

function normalizeBaseNameForCompare(name?: string): string {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

function assertValidBaseFolderName(
  baseFolderName: string,
  existingBases: BaseFolderProfileSummary[],
  excludeBaseId?: string
): string {
  const trimmed = baseFolderName.trim();
  if (!trimmed) {
    throw new Error('Please enter a valid Base Folder name.');
  }
  if (trimmed.toLowerCase() === META_DIR_NAME) {
    throw new Error('".referencer" is reserved for Referencer metadata.');
  }
  const invalidSentinel = '__REF_INVALID_BASE_NAME__';
  const safeName =
    trimmed === invalidSentinel
      ? invalidSentinel
      : sanitizeWindowsName(trimmed, invalidSentinel);
  if (!safeName || (safeName === invalidSentinel && trimmed !== invalidSentinel)) {
    throw new Error('Please enter a valid Base Folder name.');
  }
  if (safeName.toLowerCase() === META_DIR_NAME) {
    throw new Error('".referencer" is reserved for Referencer metadata.');
  }
  const targetKey = safeName.toLowerCase();
  const collision = existingBases.find(
    (entry) =>
      entry.id !== excludeBaseId &&
      normalizeBaseNameForCompare(entry.baseFolderName) === targetKey
  );
  if (collision) {
    throw new Error(`Base folder "${safeName}" already exists in this workspace.`);
  }
  return safeName;
}

function stripTransientWorkspaceFields(ws: WorkspaceConfig): WorkspaceConfig {
  const copy = { ...ws };
  delete copy.activeBaseId;
  delete copy.baseProfiles;
  return copy;
}

export function getFinalBaseDir(rootPath: string, baseFolderName: string): string {
  let safeBase = sanitizeWindowsName(baseFolderName, 'Vault');
  if (safeBase.toLowerCase() === META_DIR_NAME) {
    safeBase = `${safeBase}_Vault`;
  }
  return path.join(rootPath, safeBase);
}

async function renameWithRetry(src: string, dest: string): Promise<void> {
  const delays = [40, 80, 120];
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw err;
    }
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return fallback;
    }
    if (err instanceof SyntaxError) {
      const backupPath = `${filePath}.corrupt.${Date.now()}`;
      await fs.rename(filePath, backupPath).catch(() => {});
      return fallback;
    }
    throw err;
  }
}

const LEGACY_STARTER_IDS: Record<string, string> = {
  'schema-bank': 'Bank Statements',
  'schema-audit': 'Audit Clients',
  'schema-general': 'General Hierarchy',
};

function migrateTreeSchemaRefs(nodes: ClassNode[], replacedIds: Set<string>): ClassNode[] {
  return nodes.map((node) => {
    const nextSchemaId =
      node.schemaId && replacedIds.has(node.schemaId) ? 'schema-default' : node.schemaId;
    const nextFieldValues = node.fieldValues ? { ...node.fieldValues } : undefined;
    if (nextFieldValues && !nextFieldValues.name) {
      const legacyVal =
        nextFieldValues.bank_name ||
        nextFieldValues.section ||
        nextFieldValues.client_name;
      if (legacyVal) {
        nextFieldValues.name = legacyVal;
      }
    }
    return {
      ...node,
      schemaId: nextSchemaId,
      fieldValues: nextFieldValues,
      children: migrateTreeSchemaRefs(node.children, replacedIds),
    };
  });
}

function collapseLegacySeqBlocks(blocks: SchemaBlock[]): {
  blocks: SchemaBlock[];
  changed: boolean;
} {
  if (!blocks.some((b) => b.kind === 'seq')) {
    return { blocks, changed: false };
  }
  const result: SchemaBlock[] = [];
  let changed = false;

  for (let i = 0; i < blocks.length; i++) {
    const curr = blocks[i];
    const next = blocks[i + 1];
    const after = blocks[i + 2];

    if (
      curr.kind === 'number' &&
      next?.kind === 'text' &&
      /^[._\-\s]+$/.test(next.value) &&
      after?.kind === 'seq'
    ) {
      result.push({ id: curr.id, kind: 'number', padding: after.padding });
      i += 2;
      changed = true;
    } else if (curr.kind === 'seq') {
      result.push({ id: curr.id, kind: 'number', padding: curr.padding });
      changed = true;
    } else {
      result.push(curr);
    }
  }
  return { blocks: result, changed };
}

export function migrateWorkspaceSchemas(ws: WorkspaceConfig): {
  workspace: WorkspaceConfig;
  changed: boolean;
} {
  const defaultSchemas = createDefaultSchemas();
  const rawSchemas = Array.isArray(ws.schemas) ? ws.schemas : [];

  const removedIds = new Set<string>();
  let blocksCollapsed = false;
  const keptSchemas = rawSchemas
    .filter((s) => {
      const legacyName = LEGACY_STARTER_IDS[s.id];
      if (legacyName && s.name === legacyName) {
        removedIds.add(s.id);
        return false;
      }
      return true;
    })
    .map((s) => {
      const collapsed = collapseLegacySeqBlocks(s.fileBlocks ?? []);
      if (collapsed.changed) blocksCollapsed = true;
      return collapsed.changed ? { ...s, fileBlocks: collapsed.blocks } : s;
    });

  if (removedIds.size === 0 && keptSchemas.length > 0 && !blocksCollapsed) {
    return { workspace: ws, changed: false };
  }

  const hasDefault = keptSchemas.some((s) => s.id === 'schema-default');
  const nextSchemas = hasDefault ? keptSchemas : [...defaultSchemas, ...keptSchemas];
  const defaultExists = nextSchemas.some((s) => s.id === ws.defaultSchemaId);
  const nextDefaultId =
    !ws.defaultSchemaId || removedIds.has(ws.defaultSchemaId) || !defaultExists
      ? nextSchemas[0].id
      : ws.defaultSchemaId;

  return {
    changed: true,
    workspace: {
      ...ws,
      schemas: nextSchemas,
      defaultSchemaId: nextDefaultId,
      tree: migrateTreeSchemaRefs(ws.tree ?? [], removedIds),
    },
  };
}

export class WorkspaceRootMissingError extends Error {
  constructor(rootPath: string) {
    super(`Workspace folder does not exist or is inaccessible: "${rootPath}"`);
    this.name = 'WorkspaceRootMissingError';
  }
}

async function assertWorkspaceRootDir(rootPath: string): Promise<void> {
  const rootStat = await fs.stat(rootPath).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new WorkspaceRootMissingError(rootPath);
  }
}

async function readBasesIndexUnsafe(
  rootPath: string
): Promise<{ index: BasesIndex; existsOnDisk: boolean }> {
  const indexPath = getBasesIndexPath(rootPath);
  const raw = await readJsonSafe<Partial<BasesIndex> | null>(indexPath, null);
  if (raw && typeof raw === 'object' && Array.isArray(raw.bases) && raw.bases.length > 0) {
    const cleanedBases: BaseFolderProfileSummary[] = [];
    const seenIds = new Set<string>();
    for (const entry of raw.bases) {
      if (!entry || typeof entry.id !== 'string') continue;
      try {
        const safeId = normalizeBaseId(entry.id);
        if (seenIds.has(safeId)) continue;
        seenIds.add(safeId);
        cleanedBases.push({
          id: safeId,
          ...(typeof entry.baseFolderName === 'string' && entry.baseFolderName.trim()
            ? { baseFolderName: entry.baseFolderName.trim() }
            : {}),
        });
      } catch {
        // Ignore malformed profile entries
      }
    }
    if (cleanedBases.length > 0) {
      const requestedActive =
        typeof raw.activeBaseId === 'string' ? raw.activeBaseId : cleanedBases[0].id;
      const activeEntry =
        cleanedBases.find((b) => b.id === requestedActive) ?? cleanedBases[0];
      return {
        existsOnDisk: true,
        index: {
          version: 1,
          activeBaseId: activeEntry.id,
          bases: cleanedBases,
        },
      };
    }
  }

  const legacyWsPath = path.join(getBaseMetaDir(rootPath, DEFAULT_BASE_ID), WORKSPACE_FILE);
  const legacyWs = await readJsonSafe<Partial<WorkspaceConfig> | null>(legacyWsPath, null);
  const baseFolderName =
    legacyWs && typeof legacyWs.baseFolderName === 'string' && legacyWs.baseFolderName.trim()
      ? legacyWs.baseFolderName.trim()
      : undefined;
  return {
    existsOnDisk: false,
    index: {
      version: 1,
      activeBaseId: DEFAULT_BASE_ID,
      bases: [
        {
          id: DEFAULT_BASE_ID,
          ...(baseFolderName ? { baseFolderName } : {}),
        },
      ],
    },
  };
}

async function resolveTargetBaseId(rootPath: string, baseId?: string): Promise<string> {
  await assertWorkspaceRootDir(rootPath);
  return withFileLock(getBasesIndexPath(rootPath), async () => {
    const { index, existsOnDisk } = await readBasesIndexUnsafe(rootPath);
    const targetBaseId =
      baseId !== undefined ? normalizeBaseId(baseId) : index.activeBaseId;
    const isKnownBase = existsOnDisk
      ? index.bases.some((b) => b.id === targetBaseId)
      : targetBaseId === DEFAULT_BASE_ID;
    if (!isKnownBase) {
      throw new Error(`Base folder profile "${targetBaseId}" not found.`);
    }
    return targetBaseId;
  });
}

async function loadWorkspaceForBase(
  rootPath: string,
  targetBaseId: string,
  bases: BaseFolderProfileSummary[]
): Promise<WorkspaceConfig> {
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), WORKSPACE_FILE);
  return withFileLock(filePath, async () => {
    const defaultWs = createDefaultWorkspace(rootPath);
    const loaded = await readJsonSafe<WorkspaceConfig | null>(filePath, null);
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
      await writeJsonAtomic(filePath, stripTransientWorkspaceFields(defaultWs));
      return {
        ...defaultWs,
        activeBaseId: targetBaseId,
        baseProfiles: bases,
      };
    }
    const hydratedBase: WorkspaceConfig = {
      ...defaultWs,
      ...loaded,
      tree: Array.isArray(loaded.tree) ? loaded.tree : [],
      schemas:
        Array.isArray(loaded.schemas) && loaded.schemas.length > 0
          ? loaded.schemas
          : defaultWs.schemas,
      defaultSchemaId:
        typeof loaded.defaultSchemaId === 'string' && loaded.defaultSchemaId
          ? loaded.defaultSchemaId
          : defaultWs.defaultSchemaId,
      rootPath,
    };
    const { workspace: migrated, changed } = migrateWorkspaceSchemas(hydratedBase);
    if (changed) {
      await writeJsonAtomic(filePath, stripTransientWorkspaceFields(migrated));
    }
    const syncedBases = bases.map((b) =>
      b.id === targetBaseId
        ? {
            id: b.id,
            ...(migrated.baseFolderName ? { baseFolderName: migrated.baseFolderName } : {}),
          }
        : b
    );
    return {
      ...migrated,
      activeBaseId: targetBaseId,
      baseProfiles: syncedBases,
    };
  });
}

export async function loadWorkspace(
  rootPath: string,
  baseId?: string
): Promise<WorkspaceConfig> {
  await assertWorkspaceRootDir(rootPath);
  return withFileLock(getBasesIndexPath(rootPath), async () => {
    const { index, existsOnDisk } = await readBasesIndexUnsafe(rootPath);
    const targetBaseId = baseId !== undefined ? normalizeBaseId(baseId) : index.activeBaseId;
    if (existsOnDisk && !index.bases.some((b) => b.id === targetBaseId)) {
      throw new Error(`Base folder profile "${targetBaseId}" not found.`);
    }
    return loadWorkspaceForBase(rootPath, targetBaseId, index.bases);
  });
}

export async function saveWorkspace(workspace: WorkspaceConfig): Promise<void> {
  await assertWorkspaceRootDir(workspace.rootPath);
  await withFileLock(getBasesIndexPath(workspace.rootPath), async () => {
    const { index, existsOnDisk } = await readBasesIndexUnsafe(workspace.rootPath);
    const targetBaseId =
      workspace.activeBaseId !== undefined
        ? normalizeBaseId(workspace.activeBaseId)
        : index.activeBaseId;
    const isKnownBase = existsOnDisk
      ? index.bases.some((b) => b.id === targetBaseId)
      : targetBaseId === DEFAULT_BASE_ID;
    if (!isKnownBase) {
      throw new Error(`Base folder profile "${targetBaseId}" not found.`);
    }

    const rawName = typeof workspace.baseFolderName === 'string' ? workspace.baseFolderName.trim() : '';
    const validatedName = rawName
      ? assertValidBaseFolderName(rawName, index.bases, targetBaseId)
      : undefined;

    const toSave = stripTransientWorkspaceFields({
      ...workspace,
      ...(validatedName ? { baseFolderName: validatedName } : {}),
    });
    if (!validatedName) {
      delete toSave.baseFolderName;
    }

    const filePath = path.join(getBaseMetaDir(workspace.rootPath, targetBaseId), WORKSPACE_FILE);
    await withFileLock(filePath, () => writeJsonAtomic(filePath, toSave));

    if (existsOnDisk) {
      const prevEntry = index.bases.find((b) => b.id === targetBaseId);
      const prevName = prevEntry?.baseFolderName;
      if (prevName !== validatedName) {
        const nextIndex: BasesIndex = {
          ...index,
          bases: index.bases.map((b) =>
            b.id === targetBaseId
              ? {
                  id: b.id,
                  ...(validatedName ? { baseFolderName: validatedName } : {}),
                }
              : b
          ),
        };
        await writeJsonAtomic(getBasesIndexPath(workspace.rootPath), nextIndex);
      }
    }
  });
}

export async function createBaseFolderProfile(
  rootPath: string,
  baseFolderName: string
): Promise<WorkspaceConfig> {
  await assertWorkspaceRootDir(rootPath);
  return withFileLock(getBasesIndexPath(rootPath), async () => {
    const { index } = await readBasesIndexUnsafe(rootPath);
    const safeName = assertValidBaseFolderName(baseFolderName, index.bases);

    let newId = '';
    do {
      newId = `base-${crypto.randomUUID().slice(0, 8)}`;
    } while (index.bases.some((b) => b.id === newId));

    const freshBase: WorkspaceConfig = {
      ...createDefaultWorkspace(rootPath),
      baseFolderName: safeName,
    };

    const wsPath = path.join(getBaseMetaDir(rootPath, newId), WORKSPACE_FILE);
    await withFileLock(wsPath, () =>
      writeJsonAtomic(wsPath, stripTransientWorkspaceFields(freshBase))
    );

    const nextIndex: BasesIndex = {
      version: 1,
      activeBaseId: newId,
      bases: [...index.bases, { id: newId, baseFolderName: safeName }],
    };
    await writeJsonAtomic(getBasesIndexPath(rootPath), nextIndex);

    return {
      ...freshBase,
      activeBaseId: newId,
      baseProfiles: nextIndex.bases,
    };
  });
}

export async function switchBaseFolderProfile(
  rootPath: string,
  baseId: string
): Promise<WorkspaceConfig> {
  await assertWorkspaceRootDir(rootPath);
  const safeId = normalizeBaseId(baseId);
  return withFileLock(getBasesIndexPath(rootPath), async () => {
    const { index, existsOnDisk } = await readBasesIndexUnsafe(rootPath);
    if (!index.bases.some((b) => b.id === safeId)) {
      throw new Error(`Base folder profile "${safeId}" not found.`);
    }
    if (existsOnDisk || index.activeBaseId !== safeId) {
      const nextIndex: BasesIndex = {
        ...index,
        activeBaseId: safeId,
      };
      await writeJsonAtomic(getBasesIndexPath(rootPath), nextIndex);
    }
    return loadWorkspaceForBase(rootPath, safeId, index.bases);
  });
}

export async function deleteBaseFolderProfile(
  rootPath: string,
  baseId: string
): Promise<WorkspaceConfig> {
  await assertWorkspaceRootDir(rootPath);
  const safeId = normalizeBaseId(baseId);
  return withFileLock(getBasesIndexPath(rootPath), async () => {
    const { index } = await readBasesIndexUnsafe(rootPath);
    if (!index.bases.some((b) => b.id === safeId)) {
      throw new Error(`Base folder profile "${safeId}" not found.`);
    }
    if (index.bases.length <= 1) {
      throw new Error('Cannot remove the last Base Folder profile in this workspace.');
    }

    const remaining = index.bases.filter((b) => b.id !== safeId);
    const nextActiveId = index.activeBaseId === safeId ? remaining[0].id : index.activeBaseId;
    const nextIndex: BasesIndex = {
      version: 1,
      activeBaseId: nextActiveId,
      bases: remaining,
    };
    await writeJsonAtomic(getBasesIndexPath(rootPath), nextIndex);

    if (safeId === DEFAULT_BASE_ID) {
      const metaRoot = getMetaDir(rootPath);
      await Promise.all([
        fs.unlink(path.join(metaRoot, WORKSPACE_FILE)).catch(() => {}),
        fs.unlink(path.join(metaRoot, DRAFT_STATE_FILE)).catch(() => {}),
        fs.unlink(path.join(metaRoot, HISTORY_FILE)).catch(() => {}),
      ]);
    } else {
      await fs.rm(getBaseMetaDir(rootPath, safeId), { recursive: true, force: true });
    }

    return loadWorkspaceForBase(rootPath, nextActiveId, remaining);
  });
}

export async function loadHistory(
  rootPath: string,
  baseId?: string
): Promise<TransactionBatch[]> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), HISTORY_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, []);
    return Array.isArray(raw) ? (raw as TransactionBatch[]) : [];
  });
}

export async function saveHistory(
  rootPath: string,
  batches: TransactionBatch[],
  baseId?: string
): Promise<void> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), HISTORY_FILE);
  await withFileLock(filePath, () =>
    writeJsonAtomic(filePath, batches.slice(0, MAX_HISTORY_BATCHES))
  );
}

export async function appendHistoryBatch(
  rootPath: string,
  batch: TransactionBatch,
  baseId?: string
): Promise<TransactionBatch[]> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), HISTORY_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, []);
    const existing = Array.isArray(raw) ? (raw as TransactionBatch[]) : [];
    const updated = [batch, ...existing].slice(0, MAX_HISTORY_BATCHES);
    await writeJsonAtomic(filePath, updated);
    return updated;
  });
}

export async function updateHistory(
  rootPath: string,
  updater: (existing: TransactionBatch[]) => TransactionBatch[],
  baseId?: string
): Promise<TransactionBatch[]> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), HISTORY_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, []);
    const existing = Array.isArray(raw) ? (raw as TransactionBatch[]) : [];
    const updated = updater(existing).slice(0, MAX_HISTORY_BATCHES);
    await writeJsonAtomic(filePath, updated);
    return updated;
  });
}

function hydrateDraftState(raw: unknown): VirtualDraftState {
  const empty = createEmptyVirtualDraft();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return empty;
  }
  const obj = raw as Partial<VirtualDraftState>;
  const syncedClassDirs =
    obj.syncedClassDirs &&
    typeof obj.syncedClassDirs === 'object' &&
    !Array.isArray(obj.syncedClassDirs)
      ? obj.syncedClassDirs
      : {};
  const dirs = Array.isArray(obj.dirs)
    ? obj.dirs.filter((d): d is string => typeof d === 'string')
    : [];
  const files = Array.isArray(obj.files) ? obj.files : [];
  const deckFiles = Array.isArray(obj.deckFiles) ? obj.deckFiles : undefined;
  return {
    syncedClassDirs,
    dirs,
    files,
    ...(deckFiles !== undefined ? { deckFiles } : {}),
  };
}

export async function loadDraftState(
  rootPath: string,
  baseId?: string
): Promise<VirtualDraftState> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), DRAFT_STATE_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, null);
    return hydrateDraftState(raw);
  });
}

export async function saveDraftState(
  rootPath: string,
  state: VirtualDraftState,
  baseId?: string
): Promise<void> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), DRAFT_STATE_FILE);
  await withFileLock(filePath, () =>
    writeJsonAtomic(filePath, hydrateDraftState(state))
  );
}

export async function updateDraftState(
  rootPath: string,
  updater: (current: VirtualDraftState) => VirtualDraftState,
  baseId?: string
): Promise<VirtualDraftState> {
  const targetBaseId = await resolveTargetBaseId(rootPath, baseId);
  const filePath = path.join(getBaseMetaDir(rootPath, targetBaseId), DRAFT_STATE_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, null);
    const current = hydrateDraftState(raw);
    const next = hydrateDraftState(updater(current));
    await writeJsonAtomic(filePath, next);
    return next;
  });
}

export interface RecentWorkspace {
  rootPath: string;
  lastOpenedIso: string;
}

export async function loadRecentWorkspaces(recentFilePath: string): Promise<RecentWorkspace[]> {
  return withFileLock(recentFilePath, async () => {
    const raw = await readJsonSafe<unknown>(recentFilePath, []);
    return Array.isArray(raw) ? (raw as RecentWorkspace[]) : [];
  });
}

export async function recordRecentWorkspace(
  recentFilePath: string,
  rootPath: string
): Promise<RecentWorkspace[]> {
  return withFileLock(recentFilePath, async () => {
    const raw = await readJsonSafe<unknown>(recentFilePath, []);
    const existing = Array.isArray(raw) ? (raw as RecentWorkspace[]) : [];
    const targetKey = toFsKey(rootPath);
    const filtered = existing.filter((entry) => {
      if (!entry || typeof entry.rootPath !== 'string') return false;
      return toFsKey(entry.rootPath) !== targetKey;
    });
    const updated: RecentWorkspace[] = [
      { rootPath, lastOpenedIso: new Date().toISOString() },
      ...filtered,
    ].slice(0, 10);
    await writeJsonAtomic(recentFilePath, updated);
    return updated;
  });
}

export async function removeRecentWorkspace(
  recentFilePath: string,
  rootPath: string
): Promise<RecentWorkspace[]> {
  return withFileLock(recentFilePath, async () => {
    const raw = await readJsonSafe<unknown>(recentFilePath, []);
    const existing = Array.isArray(raw) ? (raw as RecentWorkspace[]) : [];
    const targetKey = toFsKey(rootPath);
    const updated = existing.filter((entry) => {
      if (!entry || typeof entry.rootPath !== 'string') return false;
      return toFsKey(entry.rootPath) !== targetKey;
    });
    if (updated.length !== existing.length) {
      await writeJsonAtomic(recentFilePath, updated);
    }
    return updated;
  });
}
