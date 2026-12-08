import crypto from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import {
  app,
  autoUpdater as electronCoreAutoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  protocol,
  session,
  shell,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import type {
  IndexExportFormat,
  OperationMode,
  PreviewDetailMode,
  VirtualDraftState,
  VirtualFinalizePayload,
  WorkspaceConfig,
} from '../src/core/types';
import {
  statFilesForStaging,
  undoTransactionBatch,
} from './fs-executor';
import {
  collectScannedFileSources,
  scanFolderForImport,
} from './import-scanner';
import {
  assertRealPathInside,
  clearParsedPreviewCache,
  collectFinalizedSubtree,
  finalizeVirtualDraftToBase,
  findDuplicateDraftFiles,
  generateWorkspaceIndexContent,
  listFinalizedDirectory,
  readExplorerItemPreview,
  resolveOpenableItemAbs,
} from './temp-explorer';
import {
  assertOpenableDirectory,
  isBlockedOpenExtension,
  isUncPath,
  toFsKey,
  WorkspaceAccessGuard,
} from './security';
import {
  getFinalBaseDir,
  loadDraftState,
  loadHistory,
  loadRecentWorkspaces,
  loadWorkspace,
  recordRecentWorkspace,
  removeRecentWorkspace,
  saveDraftState,
  saveWorkspace,
  WorkspaceRootMissingError,
} from './store';

let mainWindow: BrowserWindow | null = null;
let allowWindowClose = false;
let isInstallingUpdate = false;
let closeHandshakePending = false;
let closeSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let autoUpdaterInitialized = false;
let updateCheckInFlight = false;
let manualUpdateCheck = false;
const accessGuard = new WorkspaceAccessGuard();

if (process.platform === 'win32') {
  app.setAppUserModelId('com.referencer.app');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
}

process.on('uncaughtException', (err) => {
  console.error('Unhandled main-process exception:', err);
  if (app.isReady() && (!mainWindow || mainWindow.isDestroyed())) {
    dialog.showErrorBox(
      'Referencer — Unexpected Error',
      err instanceof Error ? err.message : String(err)
    );
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled main-process rejection:', reason);
});

function resolveWindowIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '../build/icon.png'),
    path.join(__dirname, '../build/icon.ico'),
    ...(process.resourcesPath
      ? [
          path.join(process.resourcesPath, 'build/icon.png'),
          path.join(process.resourcesPath, 'build/icon.ico'),
        ]
      : []),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}
interface PreviewStreamEntry {
  kind: 'pdf' | 'media';
  absPath: string;
  mimeType: string;
  finalBase?: string;
}
const previewStreamTokens = new Map<string, PreviewStreamEntry>();
const previewTokenByAbsKey = new Map<string, string>();
const MAX_PDF_PREVIEW_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_PREVIEW_BYTES = 15 * 1024 * 1024;
const MAX_STREAM_PREVIEW_TOKENS = 128;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'referencer-preview',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

function clearPdfPreviewTokens(): void {
  previewStreamTokens.clear();
  previewTokenByAbsKey.clear();
  clearParsedPreviewCache();
}

function registerStreamPreviewToken(
  kind: 'pdf' | 'media',
  absPath: string,
  mimeType: string,
  finalBase?: string
): string {
  const absKey = `${kind}::${toFsKey(absPath)}`;
  const ext = kind === 'pdf' ? '.pdf' : path.extname(absPath).toLowerCase();
  const existing = previewTokenByAbsKey.get(absKey);
  if (existing && previewStreamTokens.has(existing)) {
    const entry = previewStreamTokens.get(existing)!;
    if (entry.absPath === absPath && entry.mimeType === mimeType) {
      previewStreamTokens.delete(existing);
      previewStreamTokens.set(existing, { kind, absPath, mimeType, finalBase });
      return `referencer-preview://${kind}/${existing}${ext}`;
    }
    previewStreamTokens.delete(existing);
    previewTokenByAbsKey.delete(absKey);
  }

  const token = crypto.randomUUID();
  if (previewStreamTokens.size >= MAX_STREAM_PREVIEW_TOKENS) {
    const oldest = previewStreamTokens.keys().next().value;
    if (oldest) {
      const evicted = previewStreamTokens.get(oldest);
      previewStreamTokens.delete(oldest);
      if (evicted) {
        previewTokenByAbsKey.delete(`${evicted.kind}::${toFsKey(evicted.absPath)}`);
      }
    }
  }
  previewStreamTokens.set(token, { kind, absPath, mimeType, finalBase });
  previewTokenByAbsKey.set(absKey, token);
  return `referencer-preview://${kind}/${token}${ext}`;
}

function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number
): { ok: true; start: number; end: number } | { ok: false } {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m || totalSize <= 0) return { ok: false };
  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return { ok: false };

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { ok: false };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false };
    end = Math.min(end, totalSize - 1);
  }
  if (start < 0 || start >= totalSize || end < start) {
    return { ok: false };
  }
  return { ok: true, start, end };
}

async function assertAuthorizedRoot(rootPath: string): Promise<string> {
  return accessGuard.assertAuthorizedRoot(rootPath, () =>
    loadRecentWorkspaces(getRecentFilePath())
  );
}

function isAllowedDevUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function getRecentFilePath(): string {
  return path.join(app.getPath('userData'), 'recent-workspaces.json');
}

function createWindow() {
  Menu.setApplicationMenu(null);

  const rawDevUrl = process.env.VITE_DEV_SERVER_URL;
  const devUrl = rawDevUrl && isAllowedDevUrl(rawDevUrl) ? rawDevUrl : undefined;
  const distIndexUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;

  const windowIcon = resolveWindowIconPath();
  allowWindowClose = false;
  closeHandshakePending = false;
  if (closeSafetyTimer) {
    clearTimeout(closeSafetyTimer);
    closeSafetyTimer = null;
  }

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1020,
    minHeight: 660,
    show: false,
    backgroundColor: '#020617',
    title: 'Referencer',
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const showFallback = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  }, 4000);

  mainWindow.once('ready-to-show', () => {
    clearTimeout(showFallback);
    mainWindow?.show();
  });

  mainWindow.on('close', (event) => {
    if (allowWindowClose || isInstallingUpdate || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.webContents.isDestroyed()) return;
    event.preventDefault();
    if (closeHandshakePending) return;
    closeHandshakePending = true;
    closeSafetyTimer = setTimeout(() => {
      closeSafetyTimer = null;
      closeHandshakePending = false;
      allowWindowClose = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.close();
      }
    }, 2000);
    mainWindow.webContents.send('app:beforeClose');
  });

  mainWindow.on('closed', () => {
    clearTimeout(showFallback);
    if (closeSafetyTimer) {
      clearTimeout(closeSafetyTimer);
      closeSafetyTimer = null;
    }
    closeHandshakePending = false;
    allowWindowClose = false;
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      if (devUrl) {
        if (new URL(targetUrl).origin === new URL(devUrl).origin) return;
      } else if (targetUrl === distIndexUrl) {
        return;
      }
    } catch {
      // Invalid URL; fall through to block navigation
    }
    event.preventDefault();
  });

  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  const rawDevUrl = process.env.VITE_DEV_SERVER_URL;
  const devOrigin = rawDevUrl && isAllowedDevUrl(rawDevUrl) ? new URL(rawDevUrl).origin : null;

  protocol.handle('referencer-preview', async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const parsed = new URL(request.url);
      if (parsed.hostname !== 'pdf' && parsed.hostname !== 'media') {
        return new Response('Not found', { status: 404 });
      }
      const token = parsed.pathname.replace(/^\/+/, '').replace(/\.[^.]+$/, '');
      const entry = previewStreamTokens.get(token);
      if (!entry || entry.kind !== parsed.hostname) {
        return new Response('Preview expired or not found', { status: 404 });
      }
      // Refresh LRU ordering
      previewStreamTokens.delete(token);
      previewStreamTokens.set(token, entry);

      if (entry.finalBase) {
        await assertRealPathInside(entry.finalBase, entry.absPath);
      }
      const realAbs = await fs.realpath(entry.absPath);
      if (isUncPath(realAbs)) {
        return new Response('Preview unavailable', { status: 403 });
      }
      const stat = await fs.stat(realAbs);
      const maxSize =
        entry.kind === 'pdf' ? MAX_PDF_PREVIEW_BYTES : MAX_MEDIA_PREVIEW_BYTES;
      if (!stat.isFile() || stat.size > maxSize) {
        return new Response('Preview unavailable', { status: 403 });
      }

      const headers: Record<string, string> = {
        'Content-Type': entry.mimeType,
        'Accept-Ranges': 'bytes',
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      };
      if (entry.mimeType === 'image/svg+xml') {
        headers['Content-Security-Policy'] =
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
      }

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const range = parseSingleByteRange(rangeHeader, stat.size);
        if (!range.ok) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: {
              'Content-Range': `bytes */${stat.size}`,
            },
          });
        }
        const chunkLen = range.end - range.start + 1;
        const partialHeaders = {
          ...headers,
          'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
          'Content-Length': String(chunkLen),
        };
        if (request.method === 'HEAD') {
          return new Response(null, { status: 206, headers: partialHeaders });
        }
        const sliceStream = Readable.toWeb(
          createReadStream(realAbs, { start: range.start, end: range.end })
        ) as ReadableStream;
        return new Response(sliceStream, { status: 206, headers: partialHeaders });
      }

      headers['Content-Length'] = String(stat.size);
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }
      const webStream = Readable.toWeb(createReadStream(realAbs)) as ReadableStream;
      return new Response(webStream, { status: 200, headers });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return new Response('Preview file not found', { status: 404 });
      }
      return new Response('Failed to read preview', { status: 500 });
    }
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    let isAppDevMainFrame = false;
    if (details.resourceType === 'mainFrame' && devOrigin !== null) {
      try {
        isAppDevMainFrame = new URL(details.url).origin === devOrigin;
      } catch {
        isAppDevMainFrame = false;
      }
    }
    if (isAppDevMainFrame) {
      const csp = [
        `default-src 'self' blob:`,
        `script-src 'self' 'unsafe-inline' ${devOrigin}`,
        `style-src 'self' 'unsafe-inline'`,
        `img-src 'self' data: blob: referencer-preview:`,
        `frame-src 'self' referencer-preview: blob:`,
        `connect-src 'self' ${devOrigin} ws://localhost:* ws://127.0.0.1:*`,
        `object-src 'none'`,
        `base-uri 'self'`,
      ].join('; ');
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
        },
      });
      return;
    }
    callback({ responseHeaders: details.responseHeaders });
  });

  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  registerIpcHandlers();
  setupAutoUpdater();
  createWindow();

  if (app.isPackaged) {
    setTimeout(() => {
      void triggerUpdateCheck(false);
    }, 4000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

async function assertApprovedDraftSource(
  workspace: WorkspaceConfig,
  sourcePath?: string
): Promise<void> {
  return accessGuard.assertApprovedDraftSource(workspace, sourcePath);
}

function showUpdaterMessage(opts: Electron.MessageBoxOptions) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  return win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
}

function setupAutoUpdater(): void {
  if (autoUpdaterInitialized || !app.isPackaged) return;
  autoUpdaterInitialized = true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableWebInstaller = true;

  electronCoreAutoUpdater.on('before-quit-for-update', () => {
    isInstallingUpdate = true;
    allowWindowClose = true;
  });

  autoUpdater.on('update-available', (info) => {
    if (!manualUpdateCheck) return;
    manualUpdateCheck = false;
    void showUpdaterMessage({
      type: 'info',
      title: 'Update Available',
      message: `Referencer v${info.version} is available.`,
      detail: 'Downloading the update in the background. You will be prompted when it is ready to install.',
      noLink: true,
    });
  });

  autoUpdater.on('update-not-available', () => {
    if (!manualUpdateCheck) return;
    manualUpdateCheck = false;
    void showUpdaterMessage({
      type: 'info',
      title: 'Up to Date',
      message: `Referencer v${app.getVersion()} is the latest version.`,
      noLink: true,
    });
  });

  autoUpdater.on('update-downloaded', async (info) => {
    manualUpdateCheck = false;
    const choice = await showUpdaterMessage({
      type: 'info',
      buttons: ['Restart & Update', 'Later'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      title: 'Update Ready',
      message: `Referencer v${info.version} is ready to install.`,
      detail: 'Restart now to apply the update, or choose Later to install automatically when you quit.',
    });
    if (choice.response === 0) {
      isInstallingUpdate = true;
      allowWindowClose = true;
      autoUpdater.quitAndInstall(true, true);
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-update error:', err);
    if (!manualUpdateCheck) return;
    manualUpdateCheck = false;
    void showUpdaterMessage({
      type: 'warning',
      title: 'Update Check Failed',
      message: 'Could not check for updates right now.',
      detail: err instanceof Error ? err.message : String(err),
      noLink: true,
    });
  });
}

async function triggerUpdateCheck(manual: boolean): Promise<{ started: boolean; packaged: boolean }> {
  if (!app.isPackaged) {
    if (manual) {
      await showUpdaterMessage({
        type: 'info',
        title: 'Updates Disabled in Dev Mode',
        message: `Running Referencer v${app.getVersion()} in development mode.`,
        detail: 'Auto-updates only check GitHub Releases in packaged builds.',
        noLink: true,
      });
    }
    return { started: false, packaged: false };
  }
  setupAutoUpdater();
  if (manual) {
    manualUpdateCheck = true;
  }
  if (updateCheckInFlight) {
    return { started: true, packaged: true };
  }
  updateCheckInFlight = true;
  try {
    await autoUpdater.checkForUpdates();
    return { started: true, packaged: true };
  } catch (err) {
    console.error('Failed to check for updates:', err);
    if (manual && manualUpdateCheck) {
      manualUpdateCheck = false;
      await showUpdaterMessage({
        type: 'warning',
        title: 'Update Check Failed',
        message: 'Could not check for updates right now.',
        detail: err instanceof Error ? err.message : String(err),
        noLink: true,
      });
    }
    return { started: false, packaged: true };
  } finally {
    updateCheckInFlight = false;
  }
}

function registerIpcHandlers() {
  ipcMain.handle('app:checkForUpdates', () => triggerUpdateCheck(true));

  ipcMain.handle(
    'app:respondClose',
    async (
      _event,
      payload: { canClose?: boolean; busyReason?: string } | undefined
    ) => {
      if (closeSafetyTimer) {
        clearTimeout(closeSafetyTimer);
        closeSafetyTimer = null;
      }
      if (!mainWindow || mainWindow.isDestroyed()) {
        closeHandshakePending = false;
        return;
      }
      if (payload?.canClose) {
        closeHandshakePending = false;
        allowWindowClose = true;
        mainWindow.close();
        return;
      }

      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['Keep Running (Recommended)', 'Force Close'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Operation in Progress',
        message: payload?.busyReason || 'A file operation is currently in progress.',
        detail:
          'Closing now may interrupt active file transfers or undo recovery. Are you sure you want to force close Referencer?',
      });
      closeHandshakePending = false;
      if (choice.response === 1 && !mainWindow.isDestroyed()) {
        allowWindowClose = true;
        mainWindow.close();
      }
    }
  );

  ipcMain.handle('workspace:pickDirectory', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select Referencer Root Folder',
    };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const picked = result.filePaths[0];
    accessGuard.authorizeRoot(picked);
    return picked;
  });

  ipcMain.handle('workspace:open', async (_event, rootPath: string) => {
    await assertAuthorizedRoot(rootPath);
    clearPdfPreviewTokens();
    try {
      const workspace = await loadWorkspace(rootPath);
      await recordRecentWorkspace(getRecentFilePath(), rootPath);
      return workspace;
    } catch (err) {
      if (err instanceof WorkspaceRootMissingError) {
        await removeRecentWorkspace(getRecentFilePath(), rootPath).catch(() => {});
      }
      throw err;
    }
  });

  ipcMain.handle('workspace:save', async (_event, workspace: WorkspaceConfig) => {
    if (!workspace || typeof workspace !== 'object') {
      throw new Error('Invalid workspace payload.');
    }
    await assertAuthorizedRoot(workspace.rootPath);
    await saveWorkspace(workspace);
  });

  ipcMain.handle('workspace:recent', async () => {
    const recents = await loadRecentWorkspaces(getRecentFilePath());
    for (const rw of recents) {
      if (rw.rootPath) {
        accessGuard.authorizeRoot(rw.rootPath);
      }
    }
    return recents;
  });

  ipcMain.handle('fs:pickFiles', async () => {
    const win =
      BrowserWindow.getFocusedWindow() ??
      (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      title: 'Select Files to Stage',
    };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    const items = await statFilesForStaging(result.filePaths);
    accessGuard.approveDraftPaths(items);
    return items;
  });

  ipcMain.handle('fs:pickFolders', async () => {
    const win =
      BrowserWindow.getFocusedWindow() ??
      (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'multiSelections'],
      title: 'Select Folders to Stage All Files Inside',
    };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    const items = await statFilesForStaging(result.filePaths);
    accessGuard.approveDraftPaths(items);
    return items;
  });

  ipcMain.handle('fs:statDroppedPaths', async (_event, paths: string[]) => {
    if (!Array.isArray(paths)) {
      throw new Error('Invalid paths list.');
    }
    const safePaths = paths.filter(
      (p): p is string => typeof p === 'string' && p.trim() !== '' && !isUncPath(p)
    );
    const items = await statFilesForStaging(safePaths);
    accessGuard.approveDraftPaths(items);
    return items;
  });

  ipcMain.handle('fs:statPaths', async (_event, paths: string[]) => {
    if (!Array.isArray(paths)) {
      throw new Error('Invalid paths list.');
    }
    const allowedPaths = await accessGuard.filterApprovedOrWorkspacePaths(paths);
    return statFilesForStaging(allowedPaths);
  });

  ipcMain.handle('import:pickAndScanFolder', async () => {
    const win =
      BrowserWindow.getFocusedWindow() ??
      (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
      title: 'Select Folder to Import Progress From',
    };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const picked = result.filePaths[0];
    const tree = await scanFolderForImport(picked);
    accessGuard.approveDraftPaths(collectScannedFileSources(tree.root));
    return tree;
  });

  ipcMain.handle('import:scanDroppedFolder', async (_event, folderPath: string) => {
    const tree = await scanFolderForImport(folderPath);
    accessGuard.approveDraftPaths(collectScannedFileSources(tree.root));
    return tree;
  });

  ipcMain.handle('history:list', async (_event, rootPath: string) => {
    await assertAuthorizedRoot(rootPath);
    return loadHistory(rootPath);
  });

  ipcMain.handle('history:undo', async (_event, rootPath: string, batchId: string) => {
    await assertAuthorizedRoot(rootPath);
    if (!batchId || typeof batchId !== 'string') {
      throw new Error('Invalid batch ID.');
    }
    clearPdfPreviewTokens();
    return undoTransactionBatch(rootPath, batchId);
  });

  ipcMain.handle('fs:openBaseFolder', async (_event, workspace: WorkspaceConfig) => {
    if (!workspace || typeof workspace !== 'object') {
      throw new Error('Invalid workspace payload.');
    }
    await assertAuthorizedRoot(workspace.rootPath);
    const baseName = workspace.baseFolderName?.trim();
    if (!baseName) {
      throw new Error('Base Folder is not set for this workspace.');
    }
    const finalBase = getFinalBaseDir(workspace.rootPath, baseName);
    const realDir = await assertOpenableDirectory(workspace.rootPath, finalBase);
    const openErr = await shell.openPath(realDir);
    if (openErr) {
      throw new Error(openErr);
    }
  });

  ipcMain.handle('fs:openInExplorer', async (_event, folderPath: string) => {
    if (!folderPath || typeof folderPath !== 'string' || isUncPath(folderPath)) {
      throw new Error('Invalid folder path.');
    }
    const insideRoot = await accessGuard.isInsideAnyAuthorizedRoot(folderPath);
    if (!insideRoot) {
      throw new Error('Refusing to open folder outside workspace.');
    }
    const realDir = await assertOpenableDirectory(insideRoot, folderPath);
    const openErr = await shell.openPath(realDir);
    if (openErr) {
      throw new Error(openErr);
    }
  });

  ipcMain.handle('draft:load', async (_event, rootPath: string) => {
    await assertAuthorizedRoot(rootPath);
    const draft = await loadDraftState(rootPath);
    const approveSafeExistingLocal = async <T extends { sourcePath?: string }>(
      items: T[]
    ): Promise<T[]> => {
      const out: T[] = [];
      for (const item of items) {
        const sp = item?.sourcePath;
        if (!sp || typeof sp !== 'string' || sp.trim() === '' || isUncPath(sp)) {
          continue;
        }
        const linkTarget = await fs.readlink(sp).catch(() => null);
        if (linkTarget && isUncPath(linkTarget)) continue;
        const real = await fs.realpath(sp).catch(() => null);
        if (real && isUncPath(real)) continue;
        if (real) {
          const st = await fs.stat(real).catch(() => null);
          if (st?.isFile()) {
            accessGuard.approveDraftPaths([{ sourcePath: sp }]);
          }
        }
        out.push(item);
      }
      return out;
    };
    const safeFiles = await approveSafeExistingLocal(draft.files);
    const safeDeckFiles = draft.deckFiles
      ? await approveSafeExistingLocal(draft.deckFiles)
      : undefined;
    return {
      ...draft,
      files: safeFiles,
      ...(safeDeckFiles !== undefined ? { deckFiles: safeDeckFiles } : {}),
    };
  });

  ipcMain.handle(
    'draft:save',
    async (_event, rootPath: string, draft: VirtualDraftState) => {
      await assertAuthorizedRoot(rootPath);
      if (!draft || typeof draft !== 'object') {
        throw new Error('Invalid draft payload.');
      }
      const safeDraft = await accessGuard.filterDraftToApprovedSources(rootPath, draft);
      await saveDraftState(rootPath, safeDraft);
    }
  );

  ipcMain.handle(
    'explorer:listFinalized',
    async (_event, workspace: WorkspaceConfig, relDir: string) => {
      await assertAuthorizedRoot(workspace.rootPath);
      return listFinalizedDirectory(workspace, relDir);
    }
  );

  ipcMain.handle(
    'explorer:listFinalizedSubtree',
    async (_event, workspace: WorkspaceConfig, relDir: string) => {
      await assertAuthorizedRoot(workspace.rootPath);
      return collectFinalizedSubtree(workspace, relDir);
    }
  );

  ipcMain.handle(
    'explorer:openItem',
    async (
      _event,
      workspace: WorkspaceConfig,
      relPath: string,
      origin: 'draft' | 'finalized',
      sourcePath?: string
    ) => {
      await assertAuthorizedRoot(workspace.rootPath);
      if (origin !== 'draft' && origin !== 'finalized') {
        throw new Error('Invalid explorer item origin.');
      }
      if (origin === 'draft') {
        await assertApprovedDraftSource(workspace, sourcePath);
      }
      const abs = await resolveOpenableItemAbs(workspace, relPath, origin, sourcePath);
      const realAbs = await fs.realpath(abs);
      if (isUncPath(realAbs)) {
        throw new Error('Opening remote network paths is blocked.');
      }
      const stat = await fs.stat(realAbs);
      if (!stat.isFile()) {
        throw new Error('Only regular files can be opened directly.');
      }
      const blockedExt = isBlockedOpenExtension(realAbs);
      if (blockedExt) {
        throw new Error(
          `Opening "${blockedExt}" executable/script files is blocked for safety.`
        );
      }
      const openErr = await shell.openPath(realAbs);
      if (openErr) {
        throw new Error(openErr);
      }
    }
  );

  ipcMain.handle(
    'explorer:readPreview',
    async (
      _event,
      workspace: WorkspaceConfig,
      relPath: string,
      origin: 'draft' | 'finalized',
      sourcePath?: string,
      detailMode: PreviewDetailMode = 'focused'
    ) => {
      await assertAuthorizedRoot(workspace.rootPath);
      if (origin !== 'draft' && origin !== 'finalized') {
        throw new Error('Invalid explorer item origin.');
      }
      if (origin === 'draft') {
        await assertApprovedDraftSource(workspace, sourcePath);
      }
      const finalBase =
        origin === 'finalized' && workspace.baseFolderName
          ? getFinalBaseDir(workspace.rootPath, workspace.baseFolderName)
          : undefined;
      return readExplorerItemPreview(
        workspace,
        relPath,
        origin,
        sourcePath,
        (absPath) =>
          registerStreamPreviewToken('pdf', absPath, 'application/pdf', finalBase),
        detailMode === 'full' ? 'full' : 'focused',
        (absPath, mimeType) =>
          registerStreamPreviewToken('media', absPath, mimeType, finalBase)
      );
    }
  );

  ipcMain.handle(
    'explorer:findDuplicates',
    async (
      _event,
      workspace: WorkspaceConfig,
      draftFiles: Array<{
        relPath: string;
        sourcePath: string;
        sizeBytes: number;
        mtimeMs: number;
      }>
    ) => {
      await assertAuthorizedRoot(workspace.rootPath);
      if (!Array.isArray(draftFiles)) {
        throw new Error('Invalid draft files list.');
      }
      for (const item of draftFiles) {
        await assertApprovedDraftSource(workspace, item?.sourcePath);
      }
      return findDuplicateDraftFiles(workspace, draftFiles);
    }
  );

  ipcMain.handle(
    'explorer:exportIndex',
    async (
      event,
      workspace: WorkspaceConfig,
      draft: VirtualDraftState,
      format: IndexExportFormat
    ) => {
      await assertAuthorizedRoot(workspace.rootPath);
      const { content, defaultFileName, fileCount } =
        await generateWorkspaceIndexContent(workspace, draft, format);
      const win = BrowserWindow.fromWebContents(event.sender);
      const opts: Electron.SaveDialogOptions = {
        title: `Export File Index (${format.toUpperCase()})`,
        defaultPath: path.join(workspace.rootPath, defaultFileName),
        filters:
          format === 'csv'
            ? [{ name: 'CSV Spreadsheet', extensions: ['csv'] }]
            : [{ name: 'Markdown Document', extensions: ['md'] }],
      };
      const result = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts);
      if (result.canceled || !result.filePath) {
        return { canceled: true as const, filePath: '', fileCount };
      }
      await fs.writeFile(result.filePath, content, 'utf-8');
      return { canceled: false as const, filePath: result.filePath, fileCount };
    }
  );

  ipcMain.handle(
    'explorer:finalize',
    async (
      event,
      workspace: WorkspaceConfig,
      mode: OperationMode,
      payload: VirtualFinalizePayload
    ) => {
      if (!workspace || typeof workspace !== 'object') {
        throw new Error('Invalid workspace payload.');
      }
      await assertAuthorizedRoot(workspace.rootPath);
      if (mode !== 'move' && mode !== 'copy') {
        throw new Error('Invalid finalize operation mode.');
      }
      if (!payload || !Array.isArray(payload.dirs) || !Array.isArray(payload.files)) {
        throw new Error('Invalid finalize payload.');
      }
      for (const file of payload.files) {
        await assertApprovedDraftSource(workspace, file?.sourcePath);
      }
      clearPdfPreviewTokens();
      return finalizeVirtualDraftToBase(workspace, mode, payload, (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('explorer:finalizeProgress', progress);
        }
      });
    }
  );
}
