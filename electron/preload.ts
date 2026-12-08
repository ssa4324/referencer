import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ScannedImportTree } from '../src/core/importDetect';
import type {
  ExplorerEntry,
  ExplorerPreviewResult,
  FinalizeProgress,
  FinalizeResult,
  IndexExportFormat,
  OperationMode,
  PreviewDetailMode,
  TransactionBatch,
  VirtualDraftState,
  VirtualFinalizePayload,
  WorkspaceConfig,
} from '../src/core/types';
import type { RecentWorkspace } from './store';

export interface ReferencerApi {
  pickWorkspaceDirectory: () => Promise<string | null>;
  openWorkspace: (rootPath: string) => Promise<WorkspaceConfig>;
  saveWorkspace: (workspace: WorkspaceConfig) => Promise<void>;
  getRecentWorkspaces: () => Promise<RecentWorkspace[]>;
  pickFiles: () => Promise<
    Array<{
      sourcePath: string;
      originalName: string;
      ext: string;
      sizeBytes: number;
      mtimeMs: number;
    }>
  >;
  pickFolders: () => Promise<
    Array<{
      sourcePath: string;
      originalName: string;
      ext: string;
      sizeBytes: number;
      mtimeMs: number;
    }>
  >;
  statPaths: (paths: string[]) => Promise<
    Array<{
      sourcePath: string;
      originalName: string;
      ext: string;
      sizeBytes: number;
      mtimeMs: number;
    }>
  >;
  statDroppedFiles: (files: FileList | File[]) => Promise<
    Array<{
      sourcePath: string;
      originalName: string;
      ext: string;
      sizeBytes: number;
      mtimeMs: number;
    }>
  >;
  pickAndScanImportFolder: () => Promise<ScannedImportTree | null>;
  scanImportFolderFromDrop: (files: FileList | File[]) => Promise<ScannedImportTree | null>;
  listHistory: (rootPath: string) => Promise<TransactionBatch[]>;
  undoBatch: (rootPath: string, batchId: string) => Promise<TransactionBatch[]>;
  openBaseFolder: (workspace: WorkspaceConfig) => Promise<void>;
  openFolderInExplorer: (folderPath: string) => Promise<void>;
  loadDraftState: (rootPath: string) => Promise<VirtualDraftState>;
  saveDraftState: (rootPath: string, draft: VirtualDraftState) => Promise<void>;
  listFinalizedDir: (
    workspace: WorkspaceConfig,
    relDir: string
  ) => Promise<ExplorerEntry[]>;
  listFinalizedSubtree: (
    workspace: WorkspaceConfig,
    relDir: string
  ) => Promise<{
    dirs: string[];
    files: Array<{
      relPath: string;
      absPath: string;
      sizeBytes: number;
      mtimeMs: number;
    }>;
  }>;
  explorerOpenItem: (
    workspace: WorkspaceConfig,
    relPath: string,
    origin: 'draft' | 'finalized',
    sourcePath?: string
  ) => Promise<void>;
  readExplorerPreview: (
    workspace: WorkspaceConfig,
    relPath: string,
    origin: 'draft' | 'finalized',
    sourcePath?: string,
    detailMode?: PreviewDetailMode
  ) => Promise<ExplorerPreviewResult>;
  findDuplicateDraftFiles: (
    workspace: WorkspaceConfig,
    draftFiles: Array<{
      relPath: string;
      sourcePath: string;
      sizeBytes: number;
      mtimeMs: number;
    }>
  ) => Promise<Record<string, string[]>>;
  exportWorkspaceIndex: (
    workspace: WorkspaceConfig,
    draft: VirtualDraftState,
    format: IndexExportFormat
  ) => Promise<{ canceled: boolean; filePath: string; fileCount: number }>;
  finalizeVirtualDraft: (
    workspace: WorkspaceConfig,
    mode: OperationMode,
    payload: VirtualFinalizePayload
  ) => Promise<FinalizeResult>;
  onFinalizeProgress: (cb: (progress: FinalizeProgress) => void) => () => void;
  onBeforeClose: (cb: () => void) => () => void;
  respondBeforeClose: (canClose: boolean, busyReason?: string) => Promise<void>;
  checkForUpdates: () => Promise<{ started: boolean; packaged: boolean }>;
}

const api: ReferencerApi = {
  pickWorkspaceDirectory: () => ipcRenderer.invoke('workspace:pickDirectory'),
  openWorkspace: (rootPath) => ipcRenderer.invoke('workspace:open', rootPath),
  saveWorkspace: (workspace) => ipcRenderer.invoke('workspace:save', workspace),
  getRecentWorkspaces: () => ipcRenderer.invoke('workspace:recent'),
  pickFiles: () => ipcRenderer.invoke('fs:pickFiles'),
  pickFolders: () => ipcRenderer.invoke('fs:pickFolders'),
  statPaths: (paths) => ipcRenderer.invoke('fs:statPaths', paths),
  statDroppedFiles: (files) => {
    const paths: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file) continue;
      try {
        const p = webUtils.getPathForFile(file);
        if (p) paths.push(p);
      } catch {
        // Ignore non-native File objects
      }
    }
    if (paths.length === 0) return Promise.resolve([]);
    return ipcRenderer.invoke('fs:statDroppedPaths', paths);
  },
  pickAndScanImportFolder: () => ipcRenderer.invoke('import:pickAndScanFolder'),
  scanImportFolderFromDrop: (files) => {
    const first = files && files.length > 0 ? files[0] : undefined;
    if (!first) return Promise.resolve(null);
    let folderPath = '';
    try {
      folderPath = webUtils.getPathForFile(first);
    } catch {
      // Ignore non-native File objects
    }
    if (!folderPath) return Promise.resolve(null);
    return ipcRenderer.invoke('import:scanDroppedFolder', folderPath);
  },
  listHistory: (rootPath) => ipcRenderer.invoke('history:list', rootPath),
  undoBatch: (rootPath, batchId) => ipcRenderer.invoke('history:undo', rootPath, batchId),
  openBaseFolder: (workspace) => ipcRenderer.invoke('fs:openBaseFolder', workspace),
  openFolderInExplorer: (folderPath) => ipcRenderer.invoke('fs:openInExplorer', folderPath),
  loadDraftState: (rootPath) => ipcRenderer.invoke('draft:load', rootPath),
  saveDraftState: (rootPath, draft) => ipcRenderer.invoke('draft:save', rootPath, draft),
  listFinalizedDir: (workspace, relDir) =>
    ipcRenderer.invoke('explorer:listFinalized', workspace, relDir),
  listFinalizedSubtree: (workspace, relDir) =>
    ipcRenderer.invoke('explorer:listFinalizedSubtree', workspace, relDir),
  explorerOpenItem: (workspace, relPath, origin, sourcePath) =>
    ipcRenderer.invoke('explorer:openItem', workspace, relPath, origin, sourcePath),
  readExplorerPreview: (workspace, relPath, origin, sourcePath, detailMode) =>
    ipcRenderer.invoke(
      'explorer:readPreview',
      workspace,
      relPath,
      origin,
      sourcePath,
      detailMode
    ),
  findDuplicateDraftFiles: (workspace, draftFiles) =>
    ipcRenderer.invoke('explorer:findDuplicates', workspace, draftFiles),
  exportWorkspaceIndex: (workspace, draft, format) =>
    ipcRenderer.invoke('explorer:exportIndex', workspace, draft, format),
  finalizeVirtualDraft: (workspace, mode, payload) =>
    ipcRenderer.invoke('explorer:finalize', workspace, mode, payload),
  onFinalizeProgress: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: FinalizeProgress) => {
      cb(progress);
    };
    ipcRenderer.on('explorer:finalizeProgress', handler);
    return () => ipcRenderer.removeListener('explorer:finalizeProgress', handler);
  },
  onBeforeClose: (cb) => {
    const handler = () => {
      cb();
    };
    ipcRenderer.on('app:beforeClose', handler);
    return () => ipcRenderer.removeListener('app:beforeClose', handler);
  },
  respondBeforeClose: (canClose, busyReason) =>
    ipcRenderer.invoke('app:respondClose', { canClose, busyReason }),
  checkForUpdates: () => ipcRenderer.invoke('app:checkForUpdates'),
};

contextBridge.exposeInMainWorld('referencerApi', api);
