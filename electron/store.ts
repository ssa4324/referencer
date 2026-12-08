import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDefaultWorkspace } from '../src/core/hierarchy';
import { sanitizeWindowsName } from '../src/core/pattern';
import { createDefaultSchemas } from '../src/core/schema';
import { createEmptyVirtualDraft } from '../src/core/virtualDraft';
import { toFsKey } from './path-utils';
import type {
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
const MAX_HISTORY_BATCHES = 500;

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

export async function loadWorkspace(rootPath: string): Promise<WorkspaceConfig> {
  const rootStat = await fs.stat(rootPath).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new WorkspaceRootMissingError(rootPath);
  }
  const filePath = path.join(getMetaDir(rootPath), WORKSPACE_FILE);
  return withFileLock(filePath, async () => {
    const defaultWs = createDefaultWorkspace(rootPath);
    const loaded = await readJsonSafe<WorkspaceConfig | null>(filePath, null);
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
      await writeJsonAtomic(filePath, defaultWs);
      return defaultWs;
    }
    const hydrated: WorkspaceConfig = {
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
    const { workspace: migrated, changed } = migrateWorkspaceSchemas(hydrated);
    if (changed) {
      await writeJsonAtomic(filePath, migrated);
    }
    return migrated;
  });
}

export async function saveWorkspace(workspace: WorkspaceConfig): Promise<void> {
  const filePath = path.join(getMetaDir(workspace.rootPath), WORKSPACE_FILE);
  await withFileLock(filePath, () => writeJsonAtomic(filePath, workspace));
}

export async function loadHistory(rootPath: string): Promise<TransactionBatch[]> {
  const filePath = path.join(getMetaDir(rootPath), HISTORY_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, []);
    return Array.isArray(raw) ? (raw as TransactionBatch[]) : [];
  });
}

export async function saveHistory(
  rootPath: string,
  batches: TransactionBatch[]
): Promise<void> {
  const filePath = path.join(getMetaDir(rootPath), HISTORY_FILE);
  await withFileLock(filePath, () =>
    writeJsonAtomic(filePath, batches.slice(0, MAX_HISTORY_BATCHES))
  );
}

export async function appendHistoryBatch(
  rootPath: string,
  batch: TransactionBatch
): Promise<TransactionBatch[]> {
  const filePath = path.join(getMetaDir(rootPath), HISTORY_FILE);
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
  updater: (existing: TransactionBatch[]) => TransactionBatch[]
): Promise<TransactionBatch[]> {
  const filePath = path.join(getMetaDir(rootPath), HISTORY_FILE);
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

export async function loadDraftState(rootPath: string): Promise<VirtualDraftState> {
  const filePath = path.join(getMetaDir(rootPath), DRAFT_STATE_FILE);
  return withFileLock(filePath, async () => {
    const raw = await readJsonSafe<unknown>(filePath, null);
    return hydrateDraftState(raw);
  });
}

export async function saveDraftState(
  rootPath: string,
  state: VirtualDraftState
): Promise<void> {
  const filePath = path.join(getMetaDir(rootPath), DRAFT_STATE_FILE);
  await withFileLock(filePath, () =>
    writeJsonAtomic(filePath, hydrateDraftState(state))
  );
}

export async function updateDraftState(
  rootPath: string,
  updater: (current: VirtualDraftState) => VirtualDraftState
): Promise<VirtualDraftState> {
  const filePath = path.join(getMetaDir(rootPath), DRAFT_STATE_FILE);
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
