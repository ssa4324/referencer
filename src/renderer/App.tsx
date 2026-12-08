import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  FilePlus2,
  FolderOpen,
  History,
  Layers,
  PanelRightOpen,
  Settings,
  X,
} from 'lucide-react';
import type { RecentWorkspace } from '../../electron/store';
import {
  addClassNode,
  deleteClassNode,
  findNodePath,
  flattenTree,
  moveClassNode,
  resolveNodeFolderSegments,
  updateClassNode,
  type TreeDropPosition,
} from '../core/hierarchy';
import {
  type ApplyImportMergeResult,
  type ImportAppliedSummary,
  type ImportIssue,
  type ScannedImportTree,
} from '../core/importDetect';
import { sanitizeWindowsName } from '../core/pattern';
import {
  computeDeckRouteSuggestions,
  reorderStagedFiles,
  stepStagedFileOrder,
} from '../core/routing';
import {
  getLevelFieldBlocks,
  resolveEffectiveFileBlocks,
} from '../core/schema';
import type {
  ClassAutoMatchRule,
  ClassNode,
  ExplorerEntry,
  ExplorerPreviewResult,
  FinalizeProgress,
  FinalizeSkippedItem,
  IndexExportFormat,
  OperationMode,
  PreviewDetailMode,
  SchemaBlock,
  SchemaTemplate,
  SmartNameConfig,
  StagedFile,
  TransactionBatch,
  VirtualDraftState,
  WorkspaceConfig,
} from '../core/types';
import {
  baseNameOf,
  buildFinalizePayload,
  buildMergedExplorerListing,
  createEmptyVirtualDraft,
  extractDraftFilesToDeck,
  findNodeIdByFolderRel,
  normalizeRel,
  parentRelOf,
  stageFilesIntoCustomVirtualDir,
  stageFilesIntoVirtualDraft,
  syncVirtualDraftWithTree,
  virtualCopyItems,
  virtualCreateFolder,
  virtualDeleteItems,
  virtualMoveItems,
  virtualRenameItem,
  type VirtualCopySourceItem,
} from '../core/virtualDraft';
import { AppMenuBar } from './components/AppMenuBar';
import { ClassTree } from './components/ClassTree';
import { FileExplorer } from './components/FileExplorer';
import { FilePreviewPanel, formatBytes } from './components/FilePreviewPanel';
import { FilePromptModal } from './components/FilePromptModal';
import { HistoryDrawer } from './components/HistoryDrawer';
import {
  ImportProgressModal,
  PostImportReportModal,
} from './components/ImportProgressModal';
import {
  SchemaBuilder,
  SchemaPreviewPane,
  type SchemaBuilderMode,
} from './components/SchemaBuilder';
import { StagingQueue } from './components/StagingQueue';
import { BaseFolderSetup, WorkspaceWelcome } from './components/WelcomeScreen';
import {
  FinalizeProgressModal,
  SkippedFilesModal,
  WorkspaceSettingsModal,
} from './components/WorkspaceModals';

type MainViewMode = 'stage' | 'schema' | 'explorer';

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceConfig | null>(null);
  const workspaceRef = useRef<WorkspaceConfig | null>(workspace);
  workspaceRef.current = workspace;
  const openWsReqIdRef = useRef(0);
  const [recentWorkspaces, setRecentWorkspaces] = useState<RecentWorkspace[]>([]);
  const [baseFolderDraft, setBaseFolderDraft] = useState('Organized_Vault');

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([]);
  const stagedFilesRef = useRef<StagedFile[]>(stagedFiles);
  stagedFilesRef.current = stagedFiles;
  const [smartNameConfigByFileId, setSmartNameConfigByFileId] = useState<
    Record<string, SmartNameConfig>
  >({});
  const [mode, setMode] = useState<OperationMode>('move');

  const [mainView, setMainView] = useState<MainViewMode>('stage');
  const [activeSchemaId, setActiveSchemaId] = useState<string>('');
  const [schemaBuilderMode, setSchemaBuilderMode] =
    useState<SchemaBuilderMode>('classes');

  const [explorerRelDir, setExplorerRelDir] = useState('');
  const [activeDeckFileId, setActiveDeckFileId] = useState<string | null>(null);
  const activeDeckFileIdRef = useRef<string | null>(activeDeckFileId);
  activeDeckFileIdRef.current = activeDeckFileId;
  const [isStagePreviewCollapsed, setIsStagePreviewCollapsed] = useState(false);
  const [isStagePreviewExpanded, setIsStagePreviewExpanded] = useState(false);
  const stagePreviewReqIdRef = useRef(0);
  const [stagePreviewState, setStagePreviewState] = useState<{
    result: ExplorerPreviewResult | null;
    loading: boolean;
    error: string | null;
  }>({ result: null, loading: false, error: null });
  const [virtualDraft, setVirtualDraft] = useState<VirtualDraftState>(
    createEmptyVirtualDraft
  );
  const virtualDraftRef = useRef(virtualDraft);
  virtualDraftRef.current = virtualDraft;
  const [finalizedCache, setFinalizedCache] = useState<Record<string, ExplorerEntry[]>>(
    {}
  );
  const finalizedCacheRef = useRef(finalizedCache);
  finalizedCacheRef.current = finalizedCache;
  const finalizedCacheKeyRef = useRef('');
  const draftLoadedRootRef = useRef<string | null>(null);
  const saveWsTimerRef = useRef<number | null>(null);
  const saveDraftTimerRef = useRef<number | null>(null);
  const pendingWsSaveRef = useRef<WorkspaceConfig | null>(null);
  const pendingDraftSaveRef = useRef<{
    rootPath: string;
    draft: VirtualDraftState;
  } | null>(null);
  const inFlightSavesRef = useRef<Set<Promise<unknown>>>(new Set());
  const trackSavePromise = useCallback(<T,>(promise: Promise<T>): Promise<T> => {
    const tracked = promise.catch(() => undefined);
    inFlightSavesRef.current.add(tracked);
    void tracked.finally(() => {
      inFlightSavesRef.current.delete(tracked);
    });
    return promise;
  }, []);
  const [history, setHistory] = useState<TransactionBatch[]>([]);

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsBaseDraft, setSettingsBaseDraft] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;
  const [finalizeProgress, setFinalizeProgress] = useState<FinalizeProgress | null>(null);
  const [skippedReport, setSkippedReport] = useState<FinalizeSkippedItem[] | null>(null);
  const [importScanned, setImportScanned] = useState<ScannedImportTree | null>(null);
  const [postImportReport, setPostImportReport] = useState<{
    summary: ImportAppliedSummary;
    scanIssues: ImportIssue[];
    postIssues: ImportIssue[];
  } | null>(null);
  type PendingPromptBatch = {
    files: StagedFile[];
    targetNodeId: string;
    targetRelDir: string;
    fields: Array<Extract<SchemaBlock, { kind: 'field' }>>;
  };
  const [pendingPromptQueue, setPendingPromptQueue] = useState<PendingPromptBatch[]>([]);
  const pendingFilePrompt = pendingPromptQueue[0] ?? null;
  const [duplicatesByRel, setDuplicatesByRel] = useState<Record<string, string[]>>({});
  const [isUndoingId, setIsUndoingId] = useState<string | null>(null);
  const isUndoingRef = useRef(false);
  isUndoingRef.current = isUndoingId !== null;
  const assigningFileIdsRef = useRef<Set<string>>(new Set());
  const [banner, setBanner] = useState<{ type: 'error' | 'success'; text: string } | null>(
    null
  );

  const mainRef = useRef<HTMLElement | null>(null);
  const DEFAULT_PANE_WIDTHS: Record<MainViewMode, { left: number; right: number }> = {
    stage: { left: 24, right: 38 },
    schema: { left: 20, right: 26 },
    explorer: { left: 22, right: 0 },
  };
  const [paneWidthsByView, setPaneWidthsByView] = useState<
    Record<MainViewMode, { left: number; right: number }>
  >(() => {
    const isValid = (w?: { left: number; right: number }, allowZeroRight = false) =>
      Boolean(
        w &&
          typeof w.left === 'number' &&
          typeof w.right === 'number' &&
          w.left >= 15 &&
          (allowZeroRight ? w.right === 0 : w.right >= 18) &&
          100 - w.left - w.right >= 18
      );
    try {
      const raw = localStorage.getItem('referencer.paneWidthsByView');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<
          Record<MainViewMode, { left: number; right: number }>
        >;
        return {
          stage: isValid(parsed.stage) ? parsed.stage! : DEFAULT_PANE_WIDTHS.stage,
          schema: isValid(parsed.schema) ? parsed.schema! : DEFAULT_PANE_WIDTHS.schema,
          explorer: isValid(parsed.explorer, true)
            ? parsed.explorer!
            : DEFAULT_PANE_WIDTHS.explorer,
        };
      }
    } catch {
      // Ignore storage error
    }
    return DEFAULT_PANE_WIDTHS;
  });
  const paneWidths = paneWidthsByView[mainView];
  const [resizingDivider, setResizingDivider] = useState<'left' | 'right' | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        'referencer.paneWidthsByView',
        JSON.stringify(paneWidthsByView)
      );
    } catch {
      // Ignore storage error
    }
  }, [paneWidthsByView]);

  useEffect(() => {
    if (!resizingDivider) return;

    const handleMouseMove = (e: MouseEvent) => {
      const el = mainRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const xPct = ((e.clientX - rect.left) / rect.width) * 100;

      setPaneWidthsByView((prevByView) => {
        const prev = prevByView[mainView];
        let next = prev;
        if (resizingDivider === 'left') {
          const reservedRight =
            mainView === 'explorer' ? 0 : prev.right;
          const maxLeft = Math.max(15, 100 - reservedRight - 18);
          next = { ...prev, left: Math.max(15, Math.min(maxLeft, xPct)) };
        } else {
          const rawRight = 100 - xPct;
          const maxRight = 100 - prev.left - 18;
          next = { ...prev, right: Math.max(18, Math.min(maxRight, rawRight)) };
        }
        return { ...prevByView, [mainView]: next };
      });
    };

    const handleMouseUp = () => {
      setResizingDivider(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizingDivider, mainView, isStagePreviewCollapsed]);

  const previewCacheRef = useRef<Map<string, ExplorerPreviewResult>>(new Map());
  const previewCacheEpochRef = useRef(0);
  const [previewEpoch, setPreviewEpoch] = useState(0);
  const lastStagePreviewStartRef = useRef(0);
  const MAX_PREVIEW_CACHE = 48;
  const [stagePreviewDetailMode, setStagePreviewDetailMode] =
    useState<PreviewDetailMode>('focused');

  const isPreviewCompleteForFull = useCallback((res: ExplorerPreviewResult): boolean => {
    if (res.kind === 'pdf' || res.kind === 'image' || res.kind === 'unsupported') {
      return true;
    }
    if (res.kind === 'text' || res.kind === 'word' || res.kind === 'pptx') {
      return !res.truncated;
    }
    if (res.kind === 'excel') {
      return (
        !res.truncatedSheets &&
        !res.sheets.some((s) => s.truncatedRows || s.truncatedCols)
      );
    }
    return false;
  }, []);

  const getCachedPreviewEntry = useCallback(
    (baseKey: string, detailMode: PreviewDetailMode): ExplorerPreviewResult | undefined => {
      const cache = previewCacheRef.current;
      const exactKey = `${baseKey}::${detailMode}`;
      const exactHit = cache.get(exactKey);
      if (exactHit) {
        cache.delete(exactKey);
        cache.set(exactKey, exactHit);
        return exactHit;
      }
      if (detailMode === 'full') {
        const focusedHit = cache.get(`${baseKey}::focused`);
        if (focusedHit && isPreviewCompleteForFull(focusedHit)) {
          return focusedHit;
        }
      } else {
        const fullHit = cache.get(`${baseKey}::full`);
        if (
          fullHit &&
          (fullHit.kind === 'pdf' ||
            fullHit.kind === 'image' ||
            fullHit.kind === 'unsupported' ||
            isPreviewCompleteForFull(fullHit))
        ) {
          return fullHit;
        }
      }
      return undefined;
    },
    [isPreviewCompleteForFull]
  );

  const invalidatePreviews = useCallback(() => {
    previewCacheEpochRef.current += 1;
    previewCacheRef.current.clear();
    setPreviewEpoch((e) => e + 1);
  }, []);

  const readPreviewCached = useCallback(
    async (
      ws: WorkspaceConfig,
      relPath: string,
      origin: 'draft' | 'finalized',
      sourcePath: string | undefined,
      sizeBytes: number,
      mtimeMs: number,
      detailMode: PreviewDetailMode = 'focused'
    ): Promise<ExplorerPreviewResult> => {
      const startEpoch = previewCacheEpochRef.current;
      const baseKey = `${ws.rootPath}::${origin}::${sourcePath || relPath}::${sizeBytes}::${mtimeMs}`;
      const hit = getCachedPreviewEntry(baseKey, detailMode);
      if (hit) {
        return hit;
      }
      const res = await window.referencerApi.readExplorerPreview(
        ws,
        relPath,
        origin,
        sourcePath,
        detailMode
      );
      if (previewCacheEpochRef.current === startEpoch) {
        const cache = previewCacheRef.current;
        const key = `${baseKey}::${detailMode}`;
        if (cache.size >= MAX_PREVIEW_CACHE) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, res);
      }
      return res;
    },
    [getCachedPreviewEntry]
  );

  useEffect(() => {
    window.referencerApi.getRecentWorkspaces().then(setRecentWorkspaces).catch(() => {});
    return window.referencerApi.onFinalizeProgress((progress) => {
      setFinalizeProgress(progress);
    });
  }, []);

  useEffect(() => {
    const ws = workspaceRef.current;
    if (!ws || !workspace?.rootPath || virtualDraft.files.length === 0) {
      setDuplicatesByRel({});
      return;
    }
    let cancelled = false;
    const filesSnapshot = virtualDraft.files;
    const timer = window.setTimeout(async () => {
      try {
        const dups = await window.referencerApi.findDuplicateDraftFiles(
          ws,
          filesSnapshot.map((f) => ({
            relPath: f.relPath,
            sourcePath: f.sourcePath,
            sizeBytes: f.sizeBytes,
            mtimeMs: f.mtimeMs,
          }))
        );
        if (!cancelled) setDuplicatesByRel(dups);
      } catch {
        // Non-blocking duplicate scan
      }
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workspace?.rootPath, workspace?.baseFolderName, virtualDraft.files]);

  useEffect(() => {
    if (!banner || banner.type !== 'success') return;
    const timer = window.setTimeout(() => {
      setBanner(null);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [banner]);

  const loadFinalizedDir = useCallback(
    async (
      ws: WorkspaceConfig,
      relDir: string,
      forceRefresh = false
    ): Promise<ExplorerEntry[]> => {
      if (!ws.baseFolderName) return [];
      const ownerKey = `${ws.rootPath}::${ws.baseFolderName}`;
      const cleanRel = normalizeRel(relDir);
      const dirKey = cleanRel.toLowerCase();

      if (!forceRefresh && finalizedCacheKeyRef.current === ownerKey) {
        const cached = finalizedCacheRef.current[dirKey];
        if (cached) return cached;
      }

      try {
        const entries = await window.referencerApi.listFinalizedDir(ws, cleanRel);
        if (
          workspaceRef.current &&
          (workspaceRef.current.rootPath !== ws.rootPath ||
            workspaceRef.current.baseFolderName !== ws.baseFolderName)
        ) {
          return [];
        }
        const isSameOwner = finalizedCacheKeyRef.current === ownerKey;
        finalizedCacheKeyRef.current = ownerKey;
        setFinalizedCache((prev) => {
          const next = {
            ...(isSameOwner ? prev : {}),
            [dirKey]: entries,
          };
          finalizedCacheRef.current = next;
          return next;
        });
        return entries;
      } catch (err) {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to list finalized folder.',
        });
        return [];
      }
    },
    []
  );

  const finalizedNamesByDir = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const [k, entries] of Object.entries(finalizedCache)) {
      out[k] = entries.map((e) => e.name);
    }
    return out;
  }, [finalizedCache]);
  const finalizedNamesByDirRef = useRef(finalizedNamesByDir);
  finalizedNamesByDirRef.current = finalizedNamesByDir;

  useEffect(() => {
    if (!workspace || !workspace.baseFolderName) return;
    const startRoot = workspace.rootPath;

    // Fetch finalized names for any draft target folders not yet cached so sequence sync avoids collisions
    const uncachedDirs = new Set<string>();
    for (const file of virtualDraftRef.current.files) {
      const parent = normalizeRel(parentRelOf(file.relPath));
      const key = parent.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(finalizedCacheRef.current, key)) {
        uncachedDirs.add(parent);
      }
    }

    const runSync = (namesByDir: Record<string, string[]>) => {
      setVirtualDraft((prev) => {
        const next = syncVirtualDraftWithTree(prev, workspace, namesByDir);
        virtualDraftRef.current = next;
        return next;
      });
    };

    // Purely in-memory reconciliation (<1ms) immediately, plus background backfill if needed
    runSync(finalizedNamesByDirRef.current);

    if (uncachedDirs.size > 0) {
      const ownerKey = `${workspace.rootPath}::${workspace.baseFolderName}`;
      void Promise.all(
        [...uncachedDirs].map(async (rel) => {
          const entries = await loadFinalizedDir(workspace, rel);
          return [normalizeRel(rel).toLowerCase(), entries] as const;
        })
      ).then((loadedPairs) => {
        if (
          workspaceRef.current?.rootPath !== startRoot ||
          workspaceRef.current?.baseFolderName !== workspace.baseFolderName
        ) {
          return;
        }
        const freshNamesByDir: Record<string, string[]> = {};
        if (finalizedCacheKeyRef.current === ownerKey) {
          for (const [k, entries] of Object.entries(finalizedCacheRef.current)) {
            freshNamesByDir[k] = entries.map((e) => e.name);
          }
        }
        for (const [k, entries] of loadedPairs) {
          freshNamesByDir[k] = entries.map((e) => e.name);
        }
        runSync(freshNamesByDir);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    workspace?.rootPath,
    workspace?.baseFolderName,
    workspace?.schemas,
    workspace?.defaultSchemaId,
    workspace?.codeSeparator,
    workspace?.tree,
  ]);

  useEffect(() => {
    if (!workspace || !workspace.baseFolderName) return;
    void loadFinalizedDir(workspace, explorerRelDir);
  }, [
    workspace?.rootPath,
    workspace?.baseFolderName,
    explorerRelDir,
    loadFinalizedDir,
  ]);

  const deckSuggestionsByFileId = useMemo(() => {
    if (!workspace || !workspace.baseFolderName || stagedFiles.length === 0) {
      return {};
    }
    return computeDeckRouteSuggestions(
      stagedFiles,
      workspace.tree,
      workspace.codeSeparator,
      {
        rootPath: workspace.rootPath,
        baseFolderName: workspace.baseFolderName,
        smartNameConfig: workspace.smartNameConfig,
        smartNameConfigByFileId,
      }
    );
  }, [workspace, stagedFiles, smartNameConfigByFileId]);

  useEffect(() => {
    if (!workspace || !workspace.baseFolderName || stagedFiles.length === 0) return;
    const ownerKey = `${workspace.rootPath}::${workspace.baseFolderName}`;
    const seenNodeIds = new Set<string>();
    for (const sug of Object.values(deckSuggestionsByFileId)) {
      const candIds = [sug.nodeId, ...(sug.alternates ?? []).map((a) => a.nodeId)];
      for (const nodeId of candIds) {
        if (seenNodeIds.has(nodeId)) continue;
        seenNodeIds.add(nodeId);
        const targetRel = normalizeRel(
          resolveNodeFolderSegments(workspace, nodeId).join('/')
        );
        const dirKey = targetRel.toLowerCase();
        if (
          finalizedCacheKeyRef.current !== ownerKey ||
          !Object.prototype.hasOwnProperty.call(finalizedCacheRef.current, dirKey)
        ) {
          void loadFinalizedDir(workspace, targetRel);
        }
      }
    }
  }, [workspace, stagedFiles.length, deckSuggestionsByFileId, loadFinalizedDir]);

  const activeDeckFile = useMemo(
    () => stagedFiles.find((f) => f.id === activeDeckFileId) ?? stagedFiles[0] ?? null,
    [stagedFiles, activeDeckFileId]
  );

  useEffect(() => {
    if (!activeDeckFile && isStagePreviewExpanded) {
      setIsStagePreviewExpanded(false);
    }
  }, [activeDeckFile, isStagePreviewExpanded]);

  useEffect(() => {
    setStagePreviewDetailMode('focused');
  }, [activeDeckFile?.id]);

  useEffect(() => {
    if (!workspace || !activeDeckFile || mainView !== 'stage' || isStagePreviewCollapsed) {
      stagePreviewReqIdRef.current += 1;
      if (!activeDeckFile) {
        setStagePreviewState({ result: null, loading: false, error: null });
      }
      return;
    }
    const reqId = ++stagePreviewReqIdRef.current;
    const fileName = `${activeDeckFile.originalName}${activeDeckFile.ext}`;
    const baseKey = `${workspace.rootPath}::draft::${activeDeckFile.sourcePath}::${activeDeckFile.sizeBytes}::${activeDeckFile.mtimeMs}`;
    const cached = getCachedPreviewEntry(baseKey, stagePreviewDetailMode);
    if (cached) {
      setStagePreviewState({ result: cached, loading: false, error: null });
      return;
    }

    const startFetch = () => {
      void readPreviewCached(
        workspace,
        fileName,
        'draft',
        activeDeckFile.sourcePath,
        activeDeckFile.sizeBytes,
        activeDeckFile.mtimeMs,
        stagePreviewDetailMode
      )
        .then((res) => {
          if (stagePreviewReqIdRef.current !== reqId) return;
          setStagePreviewState({ result: res, loading: false, error: null });
        })
        .catch((err) => {
          if (stagePreviewReqIdRef.current !== reqId) return;
          setStagePreviewState({
            result: null,
            loading: false,
            error: err instanceof Error ? err.message : 'Failed to load preview.',
          });
        });
    };

    const now = performance.now();
    const delayMs = now - lastStagePreviewStartRef.current < 140 ? 45 : 0;
    lastStagePreviewStartRef.current = now;

    setStagePreviewState({ result: null, loading: true, error: null });
    if (delayMs === 0) {
      startFetch();
      return;
    }
    const timer = window.setTimeout(startFetch, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    workspace?.rootPath,
    workspace?.baseFolderName,
    activeDeckFile?.id,
    activeDeckFile?.sourcePath,
    activeDeckFile?.sizeBytes,
    activeDeckFile?.mtimeMs,
    mainView,
    isStagePreviewCollapsed,
    stagePreviewDetailMode,
    previewEpoch,
    getCachedPreviewEntry,
    readPreviewCached,
  ]);

  const flushPendingSaves = useCallback((): Promise<void> => {
    const ops: Promise<unknown>[] = [...inFlightSavesRef.current];
    if (saveWsTimerRef.current !== null) {
      window.clearTimeout(saveWsTimerRef.current);
      saveWsTimerRef.current = null;
    }
    if (pendingWsSaveRef.current) {
      const wsToSave = pendingWsSaveRef.current;
      pendingWsSaveRef.current = null;
      ops.push(
        trackSavePromise(window.referencerApi.saveWorkspace(wsToSave)).catch(() => {})
      );
    }

    if (saveDraftTimerRef.current !== null) {
      window.clearTimeout(saveDraftTimerRef.current);
      saveDraftTimerRef.current = null;
    }
    if (pendingDraftSaveRef.current) {
      const { rootPath, draft } = pendingDraftSaveRef.current;
      pendingDraftSaveRef.current = null;
      ops.push(
        trackSavePromise(window.referencerApi.saveDraftState(rootPath, draft)).catch(() => {})
      );
    }
    return ops.length > 0 ? Promise.all(ops).then(() => {}) : Promise.resolve();
  }, [trackSavePromise]);

  useEffect(() => {
    if (!workspace || draftLoadedRootRef.current !== workspace.rootPath) return;
    if (saveDraftTimerRef.current !== null) {
      window.clearTimeout(saveDraftTimerRef.current);
    }
    const rootPath = workspace.rootPath;
    const draftToSave: VirtualDraftState = {
      ...virtualDraft,
      deckFiles: stagedFiles,
    };
    pendingDraftSaveRef.current = { rootPath, draft: draftToSave };
    saveDraftTimerRef.current = window.setTimeout(() => {
      saveDraftTimerRef.current = null;
      pendingDraftSaveRef.current = null;
      void trackSavePromise(
        window.referencerApi.saveDraftState(rootPath, draftToSave)
      ).catch(() => {});
    }, 350);
  }, [virtualDraft, stagedFiles, workspace?.rootPath, trackSavePromise]);

  useEffect(() => {
    const onBeforeUnload = () => {
      void flushPendingSaves();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    const unsubClose = window.referencerApi.onBeforeClose?.(() => {
      if (isBusyRef.current || isUndoingRef.current) {
        const reason = isUndoingRef.current
          ? 'An Undo operation is currently restoring files on disk.'
          : 'Finalize is currently writing files to disk.';
        void window.referencerApi.respondBeforeClose?.(false, reason);
        return;
      }
      void flushPendingSaves().finally(() => {
        void window.referencerApi.respondBeforeClose?.(true);
      });
    });
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubClose?.();
      void flushPendingSaves();
    };
  }, [flushPendingSaves]);

  useEffect(() => {
    if (!isSettingsOpen && !isHistoryOpen && !skippedReport && !isStagePreviewExpanded) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isStagePreviewExpanded) {
        e.preventDefault();
        setIsStagePreviewExpanded(false);
      } else if (skippedReport && skippedReport.length > 0) {
        e.preventDefault();
        setSkippedReport(null);
      } else if (isHistoryOpen) {
        e.preventDefault();
        setIsHistoryOpen(false);
      } else if (isSettingsOpen) {
        e.preventDefault();
        setIsSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSettingsOpen, isHistoryOpen, skippedReport, isStagePreviewExpanded]);

  const openWorkspacePath = async (rootPath: string) => {
    if (isBusyRef.current || isUndoingRef.current) return;
    const reqId = ++openWsReqIdRef.current;
    invalidatePreviews();
    try {
      await flushPendingSaves();
      if (openWsReqIdRef.current !== reqId) return;
      draftLoadedRootRef.current = null;

      const [ws, loadedDraft, hist] = await Promise.all([
        window.referencerApi.openWorkspace(rootPath),
        window.referencerApi.loadDraftState(rootPath),
        window.referencerApi.listHistory(rootPath),
      ]);
      if (openWsReqIdRef.current !== reqId) return;

      let initialFinalizedNames: Record<string, string[]> = {};
      let rootEntries: ExplorerEntry[] = [];
      if (ws.baseFolderName) {
        rootEntries = await window.referencerApi.listFinalizedDir(ws, '');
        if (openWsReqIdRef.current !== reqId) return;
        initialFinalizedNames = { '': rootEntries.map((e) => e.name) };
      }

      const syncedDraft = ws.baseFolderName
        ? syncVirtualDraftWithTree(loadedDraft, ws, initialFinalizedNames)
        : loadedDraft;

      const savedDeck = Array.isArray(loadedDraft.deckFiles)
        ? loadedDraft.deckFiles
        : [];
      let restoredDeck: StagedFile[] = [];
      if (savedDeck.length > 0) {
        const liveStats = await window.referencerApi
          .statPaths(savedDeck.map((f) => f.sourcePath))
          .catch(() => []);
        if (openWsReqIdRef.current !== reqId) return;
        const statByPath = new Map(
          liveStats.map((s) => [s.sourcePath.toLowerCase(), s])
        );
        restoredDeck = savedDeck.flatMap((item) => {
          const fresh = statByPath.get(item.sourcePath.toLowerCase());
          if (!fresh) return [];
          return [{ ...item, sizeBytes: fresh.sizeBytes, mtimeMs: fresh.mtimeMs }];
        });
      }

      const { deckFiles: _ignoredDeck, ...cleanVirtualDraft } = syncedDraft;
      finalizedCacheKeyRef.current = `${ws.rootPath}::${ws.baseFolderName ?? ''}`;
      const nextFinalizedCache: Record<string, ExplorerEntry[]> = ws.baseFolderName
        ? { '': rootEntries }
        : {};
      finalizedCacheRef.current = nextFinalizedCache;
      setFinalizedCache(nextFinalizedCache);
      workspaceRef.current = ws;
      setWorkspace(ws);
      virtualDraftRef.current = cleanVirtualDraft;
      setVirtualDraft(cleanVirtualDraft);
      draftLoadedRootRef.current = ws.rootPath;
      setHistory(hist);
      stagedFilesRef.current = restoredDeck;
      setStagedFiles(restoredDeck);
      setSmartNameConfigByFileId({});
      setPendingPromptQueue([]);
      setIsHistoryOpen(false);
      setIsSettingsOpen(false);
      setSkippedReport(null);
      setImportScanned(null);
      setPostImportReport(null);
      setIsStagePreviewExpanded(false);
      setExplorerRelDir('');
      const initialActiveId = restoredDeck[0]?.id ?? null;
      activeDeckFileIdRef.current = initialActiveId;
      setActiveDeckFileId(initialActiveId);
      setActiveSchemaId(ws.defaultSchemaId || ws.schemas[0]?.id || '');
      const flat = flattenTree(ws.tree, ws.codeSeparator);
      setSelectedNodeId(flat.length > 0 ? flat[0].node.id : null);
      setMainView('stage');
      const recents = await window.referencerApi.getRecentWorkspaces();
      if (openWsReqIdRef.current !== reqId) return;
      setRecentWorkspaces(recents);
      setBanner(null);
    } catch (err) {
      if (openWsReqIdRef.current !== reqId) return;
      if (workspaceRef.current) {
        draftLoadedRootRef.current = workspaceRef.current.rootPath;
      }
      window.referencerApi.getRecentWorkspaces().then(setRecentWorkspaces).catch(() => {});
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to open workspace.',
      });
    }
  };

  const handlePickWorkspace = async () => {
    if (isBusyRef.current || isUndoingRef.current) return;
    const dir = await window.referencerApi.pickWorkspaceDirectory();
    if (dir) {
      await openWorkspacePath(dir);
    }
  };

  const persistWorkspace = useCallback(
    (
      updater: WorkspaceConfig | ((prev: WorkspaceConfig) => WorkspaceConfig),
      immediate = false
    ) => {
      const prevWs = workspaceRef.current;
      const nextWs =
        typeof updater === 'function'
          ? prevWs
            ? updater(prevWs)
            : null
          : updater;
      if (!nextWs) return;
      if (prevWs && prevWs.baseFolderName !== nextWs.baseFolderName) {
        finalizedCacheKeyRef.current = `${nextWs.rootPath}::${nextWs.baseFolderName ?? ''}`;
        finalizedCacheRef.current = {};
        setFinalizedCache({});
        invalidatePreviews();
      }
      workspaceRef.current = nextWs;
      setWorkspace(nextWs);

      if (saveWsTimerRef.current !== null) {
        window.clearTimeout(saveWsTimerRef.current);
        saveWsTimerRef.current = null;
      }
      const writeNow = () => {
        pendingWsSaveRef.current = null;
        void trackSavePromise(window.referencerApi.saveWorkspace(nextWs)).catch((err) => {
          setBanner({
            type: 'error',
            text: err instanceof Error ? err.message : 'Failed to save workspace config.',
          });
        });
      };
      if (immediate) {
        writeNow();
      } else {
        pendingWsSaveRef.current = nextWs;
        saveWsTimerRef.current = window.setTimeout(() => {
          saveWsTimerRef.current = null;
          writeNow();
        }, 250);
      }
    },
    [trackSavePromise]
  );

  const handleCreateBaseFolder = async () => {
    if (!workspace) return;
    let safeName = sanitizeWindowsName(baseFolderDraft, 'Organized_Vault');
    if (safeName.toLowerCase() === '.referencer') {
      safeName = '.referencer_Vault';
    }
    const nextWs: WorkspaceConfig = { ...workspace, baseFolderName: safeName };
    persistWorkspace(nextWs, true);
    finalizedCacheKeyRef.current = `${nextWs.rootPath}::${safeName}`;
    setFinalizedCache({});
    const rootEntries = await loadFinalizedDir(nextWs, '', true);
    if (workspaceRef.current?.rootPath !== nextWs.rootPath) return;
    setVirtualDraft((prev) => {
      const next = syncVirtualDraftWithTree(prev, nextWs, {
        '': rootEntries.map((e) => e.name),
      });
      virtualDraftRef.current = next;
      return next;
    });
    setExplorerRelDir('');
  };

  const handleSelectTreeNode = (nodeId: string, openExplorer = false) => {
    setSelectedNodeId(nodeId);
    if (openExplorer) {
      setMainView('explorer');
    }
    if (!workspace || !workspace.baseFolderName) return;
    const segments = resolveNodeFolderSegments(workspace, nodeId);
    if (segments.length > 0) {
      setExplorerRelDir(segments.join('/'));
    }
  };

  const handleAddNode = (
    parentId: string | null,
    payload: {
      index: number;
      name: string;
      schemaId?: string | null;
      fieldValues: Record<string, string>;
      autoMatch?: ClassAutoMatchRule | null;
    }
  ) => {
    if (!workspace) return;
    const id = crypto.randomUUID();
    const nextTree = addClassNode(workspace.tree, parentId, {
      id,
      index: payload.index,
      name: payload.name,
      schemaId: payload.schemaId,
      fieldValues: payload.fieldValues,
      autoMatch: payload.autoMatch,
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const nextWs = { ...workspace, tree: nextTree };
    persistWorkspace(nextWs);
    setSelectedNodeId(id);
    const segments = resolveNodeFolderSegments(nextWs, id);
    if (segments.length > 0) {
      setExplorerRelDir(segments.join('/'));
    }
  };

  const handleUpdateNode = (
    nodeId: string,
    patch: {
      index: number;
      name: string;
      schemaId?: string | null;
      fieldValues: Record<string, string>;
      autoMatch?: ClassAutoMatchRule | null;
    }
  ) => {
    if (!workspace) return;
    const nextTree = updateClassNode(workspace.tree, nodeId, patch);
    const nextWs = { ...workspace, tree: nextTree };
    persistWorkspace(nextWs);
    if (selectedNodeId) {
      const selectedPath = findNodePath(nextTree, selectedNodeId);
      if (selectedPath?.some((n) => n.id === nodeId)) {
        const segments = resolveNodeFolderSegments(nextWs, selectedNodeId);
        if (segments.length > 0) {
          setExplorerRelDir(segments.join('/'));
        }
      }
    }
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!workspace) return;
    const nextTree = deleteClassNode(workspace.tree, nodeId);
    const nextWs = { ...workspace, tree: nextTree };
    persistWorkspace(nextWs);
    if (selectedNodeId && !findNodePath(nextTree, selectedNodeId)) {
      const flat = flattenTree(nextTree, workspace.codeSeparator);
      const fallbackId = flat.length > 0 ? flat[0].node.id : null;
      setSelectedNodeId(fallbackId);
      if (fallbackId) {
        const segments = resolveNodeFolderSegments(nextWs, fallbackId);
        setExplorerRelDir(segments.join('/'));
      } else {
        setExplorerRelDir('');
      }
    }
  };

  const handleMoveNode = (
    sourceNodeId: string,
    targetParentId: string | null,
    position: TreeDropPosition
  ) => {
    if (!workspace) return;
    const nextTree = moveClassNode(
      workspace.tree,
      sourceNodeId,
      targetParentId,
      position,
      workspace.defaultSchemaId
    );
    if (nextTree === workspace.tree) return;
    const nextWs = { ...workspace, tree: nextTree };
    persistWorkspace(nextWs);
    if (selectedNodeId === sourceNodeId) {
      const segments = resolveNodeFolderSegments(nextWs, sourceNodeId);
      if (segments.length > 0) {
        setExplorerRelDir(segments.join('/'));
      }
    }
  };

  const handleOpenSchemaInMain = (schemaId?: string | null, focusNodeId?: string) => {
    if (schemaId) {
      setActiveSchemaId(schemaId);
    } else if (workspace) {
      setActiveSchemaId(
        activeSchemaId || workspace.defaultSchemaId || workspace.schemas[0]?.id || ''
      );
    }
    if (focusNodeId) {
      setSelectedNodeId(focusNodeId);
      setSchemaBuilderMode('classes');
    }
    setMainView('schema');
  };

  const handleUpdateNodeSchema = (
    nodeId: string,
    patch: Partial<
      Pick<ClassNode, 'schemaId' | 'customFolderBlocks' | 'customFileBlocks' | 'autoMatch'>
    >
  ) => {
    persistWorkspace((prev) => ({
      ...prev,
      tree: updateClassNode(prev.tree, nodeId, patch),
    }));
  };

  const handleSaveSchemas = (schemas: SchemaTemplate[]) => {
    persistWorkspace((prev) => {
      const validIds = new Set(schemas.map((s) => s.id));
      const scrubDeletedSchemas = (nodes: ClassNode[]): ClassNode[] =>
        nodes.map((node) => ({
          ...node,
          schemaId:
            node.schemaId && validIds.has(node.schemaId) ? node.schemaId : null,
          children: scrubDeletedSchemas(node.children),
        }));
      const defaultStillExists = validIds.has(prev.defaultSchemaId);
      return {
        ...prev,
        schemas,
        defaultSchemaId: defaultStillExists
          ? prev.defaultSchemaId
          : schemas[0]?.id ?? '',
        tree: scrubDeletedSchemas(prev.tree),
      };
    });
  };

  const removeStagedFilesById = useCallback((idSet: Set<string>) => {
    const prev = stagedFilesRef.current;
    const remaining = prev.filter((f) => !idSet.has(f.id));
    stagedFilesRef.current = remaining;
    setStagedFiles(remaining);

    const curActiveId = activeDeckFileIdRef.current;
    if (curActiveId && idSet.has(curActiveId)) {
      const oldIdx = prev.findIndex((f) => f.id === curActiveId);
      const nextActive =
        remaining[Math.min(Math.max(oldIdx, 0), remaining.length - 1)] ?? null;
      const nextId = nextActive?.id ?? null;
      activeDeckFileIdRef.current = nextId;
      setActiveDeckFileId(nextId);
    }

    setSmartNameConfigByFileId((prevCfg) => {
      let changed = false;
      const next: Record<string, SmartNameConfig> = {};
      for (const [fid, cfg] of Object.entries(prevCfg)) {
        if (idSet.has(fid)) {
          changed = true;
        } else {
          next[fid] = cfg;
        }
      }
      return changed ? next : prevCfg;
    });
  }, []);

  const appendStagedStats = useCallback(
    (
      stats: Array<{
        sourcePath: string;
        originalName: string;
        ext: string;
        sizeBytes: number;
        mtimeMs: number;
      }>
    ) => {
      if (stats.length === 0) return;
      const prev = stagedFilesRef.current;
      const existingPaths = new Set(prev.map((f) => f.sourcePath.toLowerCase()));
      const additions: StagedFile[] = stats
        .filter((s) => !existingPaths.has(s.sourcePath.toLowerCase()))
        .map((s) => ({
          id: crypto.randomUUID(),
          sourcePath: s.sourcePath,
          originalName: s.originalName,
          ext: s.ext,
          targetNodeId: '',
          fieldValues: {},
          sizeBytes: s.sizeBytes,
          mtimeMs: s.mtimeMs,
        }));
      if (additions.length === 0) return;
      const next = [...prev, ...additions];
      stagedFilesRef.current = next;
      setStagedFiles(next);
    },
    []
  );

  const commitAssignFilesToNode = async (
    filesToAssign: StagedFile[],
    targetNodeId: string
  ): Promise<boolean> => {
    const startWs = workspaceRef.current;
    if (!startWs || filesToAssign.length === 0) return false;

    const claimable = filesToAssign.filter((f) => {
      if (assigningFileIdsRef.current.has(f.id)) return false;
      if (virtualDraftRef.current.files.some((vf) => vf.id === f.id)) return false;
      return true;
    });
    if (claimable.length === 0) return false;

    for (const f of claimable) {
      assigningFileIdsRef.current.add(f.id);
    }

    setBanner(null);
    try {
      const targetRelDir = normalizeRel(
        resolveNodeFolderSegments(startWs, targetNodeId).join('/')
      );
      const finalizedEntries = await loadFinalizedDir(startWs, targetRelDir);
      const latestWs = workspaceRef.current;
      if (!latestWs || latestWs.rootPath !== startWs.rootPath) return false;

      const freshClaimable = claimable.filter(
        (f) => !virtualDraftRef.current.files.some((vf) => vf.id === f.id)
      );
      if (freshClaimable.length === 0) return false;

      const { nextState, stagedCount } = stageFilesIntoVirtualDraft(
        virtualDraftRef.current,
        latestWs,
        freshClaimable,
        targetNodeId,
        finalizedEntries.filter((e) => !e.isDir).map((e) => e.name)
      );
      applyDraftMutation(nextState);
      const assignedIds = new Set(freshClaimable.map((f) => f.id));
      removeStagedFilesById(assignedIds);
      setSelectedNodeId(targetNodeId);
      setExplorerRelDir(targetRelDir);
      setBanner({
        type: 'success',
        text: `Staged ${stagedCount} file(s) into "${targetRelDir}" (virtual preview). Edit in File Explorer, then Finalize.`,
      });
      return true;
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to stage files into preview.',
      });
      return false;
    } finally {
      for (const f of claimable) {
        assigningFileIdsRef.current.delete(f.id);
      }
    }
  };

  const assignFilesToNode = async (filesToAssign: StagedFile[], targetNodeId: string) => {
    if (!workspace || filesToAssign.length === 0) return;
    const nodePath = findNodePath(workspace.tree, targetNodeId);
    if (nodePath && nodePath.length > 0) {
      const fileInfo = resolveEffectiveFileBlocks(workspace, nodePath);
      const promptFields = getLevelFieldBlocks(fileInfo.blocks);
      if (promptFields.length > 0) {
        const targetRelDir = normalizeRel(
          resolveNodeFolderSegments(workspace, targetNodeId).join('/')
        );
        setPendingPromptQueue((prev) => [
          ...prev,
          {
            files: filesToAssign,
            targetNodeId,
            targetRelDir,
            fields: promptFields,
          },
        ]);
        return;
      }
    }
    await commitAssignFilesToNode(filesToAssign, targetNodeId);
  };

  const handleAutoRouteMatches = async (
    matches: Array<{ fileId: string; targetNodeId: string; nextOriginalName?: string }>
  ) => {
    const startWs = workspaceRef.current;
    if (!startWs || matches.length === 0) return;

    const stagedById = new Map(stagedFilesRef.current.map((f) => [f.id, f]));
    const grouped = new Map<string, StagedFile[]>();
    for (const m of matches) {
      if (assigningFileIdsRef.current.has(m.fileId)) continue;
      const file = stagedById.get(m.fileId);
      if (!file) continue;
      const trimmedNext = m.nextOriginalName?.trim();
      const safeNextOrig = trimmedNext
        ? sanitizeWindowsName(trimmedNext, file.originalName)
        : file.originalName;
      const effectiveFile =
        safeNextOrig && safeNextOrig !== file.originalName
          ? { ...file, originalName: safeNextOrig }
          : file;
      const bucket = grouped.get(m.targetNodeId) ?? [];
      bucket.push(effectiveFile);
      grouped.set(m.targetNodeId, bucket);
    }

    const immediateGroups: Array<{ targetNodeId: string; files: StagedFile[] }> = [];
    const promptBatches: PendingPromptBatch[] = [];

    for (const [targetNodeId, groupFiles] of grouped.entries()) {
      const nodePath = findNodePath(startWs.tree, targetNodeId);
      const promptFields =
        nodePath && nodePath.length > 0
          ? getLevelFieldBlocks(resolveEffectiveFileBlocks(startWs, nodePath).blocks)
          : [];
      if (promptFields.length > 0) {
        promptBatches.push({
          files: groupFiles,
          targetNodeId,
          targetRelDir: normalizeRel(
            resolveNodeFolderSegments(startWs, targetNodeId).join('/')
          ),
          fields: promptFields,
        });
      } else {
        immediateGroups.push({ targetNodeId, files: groupFiles });
      }
    }

    let routedCount = 0;
    let routedClassCount = 0;
    for (const grp of immediateGroups) {
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;
      const ok = await commitAssignFilesToNode(grp.files, grp.targetNodeId);
      if (ok) {
        routedCount += grp.files.length;
        routedClassCount += 1;
      }
    }

    if (workspaceRef.current?.rootPath !== startWs.rootPath) return;

    if (promptBatches.length > 0) {
      setPendingPromptQueue((prev) => [...prev, ...promptBatches]);
    }

    if (routedClassCount > 1 && routedCount > 0) {
      setBanner({
        type: 'success',
        text: `Auto-routed ${routedCount} file(s) across ${routedClassCount} classes${promptBatches.length > 0 ? ` (${promptBatches.length} class prompt(s) queued)` : ''}.`,
      });
    }
  };

  const extractDroppedStats = async (fileList: FileList) => {
    const stats = await window.referencerApi.statDroppedFiles(fileList);
    return stats.length > 0 ? stats : null;
  };

  const handleDropOsFilesIntoQueue = async (fileList: FileList) => {
    try {
      const stats = await extractDroppedStats(fileList);
      if (!stats) return;
      appendStagedStats(stats);
      setMainView('stage');
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to read dropped files or folders.',
      });
    }
  };

  const handleDropOsFilesOnNode = async (nodeId: string, fileList: FileList) => {
    try {
      const stats = await extractDroppedStats(fileList);
      if (!stats) return;
      const tempFiles: StagedFile[] = stats.map((s) => ({
        id: crypto.randomUUID(),
        sourcePath: s.sourcePath,
        originalName: s.originalName,
        ext: s.ext,
        targetNodeId: nodeId,
        fieldValues: {},
        sizeBytes: s.sizeBytes,
        mtimeMs: s.mtimeMs,
      }));
      await assignFilesToNode(tempFiles, nodeId);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to read dropped files or folders.',
      });
    }
  };

  const handleDropOsFilesIntoExplorer = async (
    targetRelDir: string,
    fileList: FileList
  ) => {
    if (!workspace) return;
    setBanner(null);
    try {
      const stats = await extractDroppedStats(fileList);
      if (!stats || stats.length === 0) return;

      const matchedNodeId = findNodeIdByFolderRel(workspace, targetRelDir);
      const tempFiles: StagedFile[] = stats.map((s) => ({
        id: crypto.randomUUID(),
        sourcePath: s.sourcePath,
        originalName: s.originalName,
        ext: s.ext,
        targetNodeId: matchedNodeId ?? '',
        fieldValues: {},
        sizeBytes: s.sizeBytes,
        mtimeMs: s.mtimeMs,
      }));

      if (matchedNodeId) {
        await assignFilesToNode(tempFiles, matchedNodeId);
        return;
      }

      const startRoot = workspace.rootPath;
      const finalizedNames = await ensureFinalizedNames(targetRelDir);
      if (workspaceRef.current?.rootPath !== startRoot) return;
      const { nextState, stagedCount } = stageFilesIntoCustomVirtualDir(
        virtualDraftRef.current,
        tempFiles,
        targetRelDir,
        finalizedNames
      );
      applyDraftMutation(nextState);
      setExplorerRelDir(targetRelDir);
      setBanner({
        type: 'success',
        text: `Added ${stagedCount} file(s) into "${targetRelDir || workspace.baseFolderName}" (virtual preview).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to add dropped files.',
      });
    }
  };

  const handlePickFiles = async () => {
    try {
      const stats = await window.referencerApi.pickFiles();
      if (stats.length > 0) {
        appendStagedStats(stats);
        setMainView('stage');
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to pick files.',
      });
    }
  };

  const handlePickFolders = async () => {
    try {
      const stats = await window.referencerApi.pickFolders();
      if (stats.length > 0) {
        appendStagedStats(stats);
        setMainView('stage');
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to pick folder.',
      });
    }
  };

  const ensureFinalizedNames = async (relDir: string): Promise<string[]> => {
    if (!workspace) return [];
    const cleanLower = normalizeRel(relDir).toLowerCase();
    const cached = Object.prototype.hasOwnProperty.call(
      finalizedCacheRef.current,
      cleanLower
    )
      ? finalizedCacheRef.current[cleanLower]
      : undefined;
    if (cached) return cached.map((e) => e.name);
    const loaded = await loadFinalizedDir(workspace, relDir);
    return loaded.map((e) => e.name);
  };

  const applyDraftMutation = (nextState: VirtualDraftState) => {
    virtualDraftRef.current = nextState;
    setVirtualDraft(nextState);
  };

  const handleExplorerCreateFolder = async (
    parentRelDir: string,
    folderName: string
  ) => {
    const startRoot = workspaceRef.current?.rootPath;
    if (!startRoot) return;
    setBanner(null);
    try {
      const siblingNames = await ensureFinalizedNames(parentRelDir);
      if (workspaceRef.current?.rootPath !== startRoot) return;
      const { nextState } = virtualCreateFolder(
        virtualDraftRef.current,
        parentRelDir,
        folderName,
        siblingNames
      );
      applyDraftMutation(nextState);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to create folder.',
      });
    }
  };

  const handleExplorerRename = async (
    relPath: string,
    newName: string
  ): Promise<string | boolean> => {
    const startRoot = workspaceRef.current?.rootPath;
    if (!startRoot) return false;
    setBanner(null);
    try {
      const siblingNames = await ensureFinalizedNames(parentRelOf(relPath));
      if (workspaceRef.current?.rootPath !== startRoot) return false;
      const { nextState, renamedRel } = virtualRenameItem(
        virtualDraftRef.current,
        relPath,
        newName,
        siblingNames
      );
      applyDraftMutation(nextState);
      return renamedRel;
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to rename item.',
      });
      return false;
    }
  };

  const handleExplorerMove = async (
    relPaths: string[],
    destRelDir: string
  ): Promise<boolean> => {
    const startRoot = workspaceRef.current?.rootPath;
    if (!startRoot) return false;
    setBanner(null);
    try {
      const destNames = await ensureFinalizedNames(destRelDir);
      if (workspaceRef.current?.rootPath !== startRoot) return false;
      const nextState = virtualMoveItems(
        virtualDraftRef.current,
        relPaths,
        destRelDir,
        destNames
      );
      applyDraftMutation(nextState);
      return true;
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to move items.',
      });
      return false;
    }
  };

  const handleExplorerCopy = async (items: ExplorerEntry[], destRelDir: string) => {
    const startWs = workspaceRef.current;
    if (!startWs || items.length === 0) return;
    setBanner(null);
    try {
      const destNames = await ensureFinalizedNames(destRelDir);
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;
      const copyInputs: VirtualCopySourceItem[] = await Promise.all(
        items.map(async (entry): Promise<VirtualCopySourceItem> => {
          if (entry.isDir) {
            const subtree = await window.referencerApi.listFinalizedSubtree(
              startWs,
              entry.relPath
            );
            return {
              relPath: entry.relPath,
              origin: entry.origin,
              isDir: true,
              finalizedSubtree: subtree,
            };
          }
          return {
            relPath: entry.relPath,
            origin: entry.origin,
            isDir: entry.isDir,
            absPath: entry.absPath,
            sizeBytes: entry.sizeBytes,
            mtimeMs: entry.mtimeMs,
          };
        })
      );
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;

      const nextState = virtualCopyItems(
        virtualDraftRef.current,
        copyInputs,
        destRelDir,
        destNames,
        () => crypto.randomUUID()
      );
      applyDraftMutation(nextState);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to copy items.',
      });
    }
  };

  const handleExplorerDelete = async (relPaths: string[]) => {
    setBanner(null);
    applyDraftMutation(virtualDeleteItems(virtualDraftRef.current, relPaths));
  };

  const handleSendDraftFilesToDeck = async (relPaths: string[]) => {
    setBanner(null);
    const { nextState, restoredFiles } = extractDraftFilesToDeck(
      virtualDraftRef.current,
      relPaths
    );
    if (restoredFiles.length === 0) return;

    applyDraftMutation(nextState);
    const existingPaths = new Set(
      stagedFilesRef.current.map((f) => f.sourcePath.toLowerCase())
    );
    const additions = restoredFiles.filter(
      (f) => !existingPaths.has(f.sourcePath.toLowerCase())
    );
    if (additions.length > 0) {
      const nextDeck = [...stagedFilesRef.current, ...additions];
      stagedFilesRef.current = nextDeck;
      setStagedFiles(nextDeck);
      if (!activeDeckFileIdRef.current) {
        activeDeckFileIdRef.current = additions[0].id;
        setActiveDeckFileId(additions[0].id);
      }
    }
    setBanner({
      type: 'success',
      text: `Sent ${restoredFiles.length} file(s) back to File Deck.`,
    });
  };

  const handleExportIndex = async (format: IndexExportFormat) => {
    if (!workspace) return;
    setBanner(null);
    try {
      const res = await window.referencerApi.exportWorkspaceIndex(
        workspace,
        virtualDraftRef.current,
        format
      );
      if (!res.canceled) {
        setBanner({
          type: 'success',
          text: `Exported ${res.fileCount} file(s) index to ${res.filePath}`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to export index.',
      });
    }
  };

  const handleFinalize = async () => {
    const startWs = workspaceRef.current;
    if (!startWs || isBusyRef.current || isUndoingRef.current) return;
    isBusyRef.current = true;
    setIsBusy(true);
    setBanner(null);
    setSkippedReport(null);
    try {
      if (saveWsTimerRef.current !== null) {
        window.clearTimeout(saveWsTimerRef.current);
        saveWsTimerRef.current = null;
      }
      if (pendingWsSaveRef.current) {
        const pendingWs = pendingWsSaveRef.current;
        pendingWsSaveRef.current = null;
        await window.referencerApi.saveWorkspace(pendingWs);
      }
      if (saveDraftTimerRef.current !== null) {
        window.clearTimeout(saveDraftTimerRef.current);
        saveDraftTimerRef.current = null;
      }
      if (pendingDraftSaveRef.current) {
        const pendingDraft = pendingDraftSaveRef.current;
        pendingDraftSaveRef.current = null;
        await window.referencerApi.saveDraftState(
          pendingDraft.rootPath,
          pendingDraft.draft
        );
      }
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;

      const payload = buildFinalizePayload(virtualDraftRef.current);
      setFinalizeProgress({
        processed: 0,
        total: payload.files.length,
        currentFile: '',
      });

      const { batch, skipped } = await window.referencerApi.finalizeVirtualDraft(
        startWs,
        mode,
        payload
      );
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;

      const nextSynced: Record<string, string> = {};
      for (const { node } of flattenTree(startWs.tree, startWs.codeSeparator)) {
        const segs = resolveNodeFolderSegments(startWs, node.id);
        if (segs.length > 0) nextSynced[node.id] = normalizeRel(segs.join('/'));
      }

      if (skipped.length > 0) {
        const skippedSet = new Set(skipped.map((s) => normalizeRel(s.relPath).toLowerCase()));
        const remainingFiles = virtualDraftRef.current.files.filter((f) =>
          skippedSet.has(normalizeRel(f.relPath).toLowerCase())
        );
        const remainingDirsSet = new Map<string, string>();
        for (const f of remainingFiles) {
          const parent = parentRelOf(f.relPath);
          if (!parent) continue;
          const parts = parent.split('/').filter(Boolean);
          for (let i = 1; i <= parts.length; i++) {
            const prefix = parts.slice(0, i).join('/');
            remainingDirsSet.set(prefix.toLowerCase(), prefix);
          }
        }
        applyDraftMutation({
          syncedClassDirs: nextSynced,
          dirs: [...remainingDirsSet.values()],
          files: remainingFiles,
        });
        setSkippedReport(skipped);
      } else {
        applyDraftMutation({ syncedClassDirs: nextSynced, dirs: [], files: [] });
      }

      finalizedCacheKeyRef.current = `${startWs.rootPath}::${startWs.baseFolderName ?? ''}`;
      invalidatePreviews();
      finalizedCacheRef.current = {};
      setFinalizedCache({});
      setExplorerRelDir('');
      const [, hist] = await Promise.all([
        loadFinalizedDir(startWs, '', true),
        window.referencerApi.listHistory(startWs.rootPath),
      ]);
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;
      setHistory(hist);
      if (batch) {
        setBanner({
          type: skipped.length > 0 ? 'error' : 'success',
          text: `${batch.summary}. You can revert anytime from History.`,
        });
      } else if (skipped.length > 0) {
        setBanner({
          type: 'error',
          text: `Skipped ${skipped.length} locked or missing file(s). None were transferred.`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to finalize Base Folder.',
      });
    } finally {
      isBusyRef.current = false;
      setIsBusy(false);
      setFinalizeProgress(null);
    }
  };

  const handleUndoBatch = async (batchId: string) => {
    const startWs = workspaceRef.current;
    if (!startWs || isBusyRef.current || isUndoingRef.current) return;
    isUndoingRef.current = true;
    setIsUndoingId(batchId);
    setBanner(null);
    try {
      const updated = await window.referencerApi.undoBatch(startWs.rootPath, batchId);
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;
      setHistory(updated);
      invalidatePreviews();
      finalizedCacheRef.current = {};
      setFinalizedCache({});
      await loadFinalizedDir(startWs, explorerRelDir, true);
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;
      setBanner({
        type: 'success',
        text: 'Batch reverted cleanly. Original filenames and locations restored.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to undo batch.',
      });
    } finally {
      isUndoingRef.current = false;
      setIsUndoingId(null);
    }
  };

  const explorerListing = useMemo(() => {
    if (!workspace?.baseFolderName) return null;
    const ownerKey = `${workspace.rootPath}::${workspace.baseFolderName}`;
    const cleanLower = normalizeRel(explorerRelDir).toLowerCase();
    const finalizedEntries =
      finalizedCacheKeyRef.current === ownerKey &&
      Object.prototype.hasOwnProperty.call(finalizedCache, cleanLower)
        ? finalizedCache[cleanLower]
        : [];
    return buildMergedExplorerListing(
      virtualDraft,
      workspace.baseFolderName,
      explorerRelDir,
      finalizedEntries
    );
  }, [
    workspace?.rootPath,
    workspace?.baseFolderName,
    virtualDraft,
    explorerRelDir,
    finalizedCache,
  ]);

  const stagedCountsByNode = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const file of stagedFiles) {
      if (file.targetNodeId) {
        counts[file.targetNodeId] = (counts[file.targetNodeId] ?? 0) + 1;
      }
    }
    return counts;
  }, [stagedFiles]);

  const closeWorkspaceToWelcome = () => {
    if (isBusyRef.current || isUndoingRef.current) return;
    void flushPendingSaves();
    openWsReqIdRef.current += 1;
    draftLoadedRootRef.current = null;
    finalizedCacheKeyRef.current = '';
    invalidatePreviews();
    finalizedCacheRef.current = {};
    setFinalizedCache({});
    const empty = createEmptyVirtualDraft();
    virtualDraftRef.current = empty;
    setVirtualDraft(empty);
    stagedFilesRef.current = [];
    setStagedFiles([]);
    setSmartNameConfigByFileId({});
    activeDeckFileIdRef.current = null;
    setActiveDeckFileId(null);
    setHistory([]);
    setPendingPromptQueue([]);
    setIsHistoryOpen(false);
    setIsSettingsOpen(false);
    setIsStagePreviewExpanded(false);
    setSkippedReport(null);
    setImportScanned(null);
    setPostImportReport(null);
    setBanner(null);
    workspaceRef.current = null;
    setWorkspace(null);
  };

  const handleStartImportProgress = async () => {
    const startWs = workspaceRef.current;
    if (!startWs || !startWs.baseFolderName || isBusyRef.current) return;
    setBanner(null);
    try {
      const scanned = await window.referencerApi.pickAndScanImportFolder();
      if (!scanned) return;
      if (workspaceRef.current?.rootPath !== startWs.rootPath) return;

      const subtree = await window.referencerApi.listFinalizedSubtree(startWs, '');
      if (
        workspaceRef.current?.rootPath !== startWs.rootPath ||
        workspaceRef.current?.baseFolderName !== startWs.baseFolderName
      ) {
        return;
      }

      const byDir: Record<string, ExplorerEntry[]> = { '': [] };
      const ensureDirBucket = (dirKey: string): ExplorerEntry[] => {
        if (!Object.prototype.hasOwnProperty.call(byDir, dirKey)) {
          byDir[dirKey] = [];
        }
        return byDir[dirKey];
      };

      for (const dirRel of subtree.dirs) {
        const cleanDir = normalizeRel(dirRel);
        if (!cleanDir) continue;
        ensureDirBucket(cleanDir.toLowerCase());
        const parentKey = parentRelOf(cleanDir).toLowerCase();
        ensureDirBucket(parentKey).push({
          name: baseNameOf(cleanDir),
          relPath: cleanDir,
          absPath: '',
          isDir: true,
          sizeBytes: 0,
          mtimeMs: 0,
          origin: 'finalized',
        });
      }

      for (const ff of subtree.files) {
        const cleanFile = normalizeRel(ff.relPath);
        if (!cleanFile) continue;
        const parentKey = parentRelOf(cleanFile).toLowerCase();
        ensureDirBucket(parentKey).push({
          name: baseNameOf(cleanFile),
          relPath: cleanFile,
          absPath: ff.absPath,
          isDir: false,
          sizeBytes: ff.sizeBytes,
          mtimeMs: ff.mtimeMs,
          origin: 'finalized',
        });
      }

      const ownerKey = `${startWs.rootPath}::${startWs.baseFolderName}`;
      finalizedCacheKeyRef.current = ownerKey;
      finalizedCacheRef.current = byDir;
      setFinalizedCache(byDir);

      setImportScanned(scanned);
    } catch (err) {
      setBanner({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to scan folder for import.',
      });
    }
  };

  const handleConfirmImport = (result: ApplyImportMergeResult) => {
    const currentScanned = importScanned;
    setImportScanned(null);
    persistWorkspace(result.nextWorkspace, true);
    applyDraftMutation(result.nextDraft);

    if (result.addedDeckFiles.length > 0) {
      const prev = stagedFilesRef.current;
      const nextDeck = [...prev, ...result.addedDeckFiles];
      stagedFilesRef.current = nextDeck;
      setStagedFiles(nextDeck);
      if (!activeDeckFileIdRef.current) {
        const firstId = result.addedDeckFiles[0].id;
        activeDeckFileIdRef.current = firstId;
        setActiveDeckFileId(firstId);
      }
    }

    if (!selectedNodeId && result.nextWorkspace.tree.length > 0) {
      const flat = flattenTree(
        result.nextWorkspace.tree,
        result.nextWorkspace.codeSeparator
      );
      if (flat.length > 0) {
        setSelectedNodeId(flat[0].node.id);
      }
    }

    setMainView(result.addedDeckFiles.length > 0 ? 'stage' : 'explorer');

    const s = result.appliedSummary;
    const classTouchCount =
      s.addedClassCount + s.mergedClassCount + s.reindexedClassCount;
    setBanner({
      type: 'success',
      text: `Imported progress: ${classTouchCount} class(es) (${s.addedClassCount} new, ${s.mergedClassCount} merged${s.reindexedClassCount > 0 ? `, ${s.reindexedClassCount} re-indexed` : ''}), ${s.stagedFileCount} referenced file(s) staged, ${s.addedDeckFileCount} item(s) added to File Deck${s.skippedAlreadyFinalizedCount > 0 ? ` (${s.skippedAlreadyFinalizedCount} already finalized)` : ''}.`,
    });

    const scanIssues = currentScanned?.scanIssues ?? [];
    if (scanIssues.length > 0 || result.postIssues.length > 0) {
      setPostImportReport({
        summary: s,
        scanIssues,
        postIssues: result.postIssues,
      });
    }
  };

  const handleOpenBaseFolder = async () => {
    if (!workspace?.baseFolderName) return;
    try {
      await window.referencerApi.openBaseFolder(workspace);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to open Base Folder.',
      });
    }
  };

  const openExplorerItemSafely = useCallback(
    async (
      ws: WorkspaceConfig,
      relPath: string,
      origin: 'draft' | 'finalized',
      sourcePath?: string
    ) => {
      try {
        await window.referencerApi.explorerOpenItem(ws, relPath, origin, sourcePath);
      } catch (err) {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to open file.',
        });
      }
    },
    []
  );

  const handleExplorerReadPreview = useCallback(
    (entry: ExplorerEntry, detailMode?: PreviewDetailMode) => {
      const ws = workspaceRef.current;
      if (!ws) return Promise.reject(new Error('No workspace open.'));
      return readPreviewCached(
        ws,
        entry.relPath,
        entry.origin,
        entry.absPath,
        entry.sizeBytes,
        entry.mtimeMs,
        detailMode
      );
    },
    [readPreviewCached]
  );

  const hasDraftFilesInExplorer =
    virtualDraft.files.length > 0 || virtualDraft.dirs.length > 0;

  const globalKeyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  globalKeyHandlerRef.current = (e: KeyboardEvent) => {
    if (!workspace?.baseFolderName || e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target?.isContentEditable
    ) {
      return;
    }
    if (document.querySelector('[role="menu"], [role="dialog"], .fixed.inset-0')) {
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'z') {
      if (hasDraftFilesInExplorer && !isBusy) {
        e.preventDefault();
        void handleFinalize();
      }
    } else if (e.key === 'F5' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void loadFinalizedDir(workspace, explorerRelDir, true);
    }
  };

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => globalKeyHandlerRef.current(e);
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  const bannerElement = banner ? (
    <div
      className={`flex items-center justify-between border-b px-4 py-2 text-xs ${
        banner.type === 'error'
          ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
      }`}
    >
      <span>{banner.text}</span>
      <button type="button" onClick={() => setBanner(null)}>
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null;

  const menuBarElement = (
    <AppMenuBar
      hasWorkspace={Boolean(workspace)}
      hasBaseFolder={Boolean(workspace?.baseFolderName)}
      workspaceName={workspace?.baseFolderName}
      mainView={mainView}
      mode={mode}
      stagedCount={stagedFiles.length}
      hasDraftFiles={hasDraftFilesInExplorer}
      isBusy={isBusy || isUndoingId !== null}
      isStagePreviewCollapsed={isStagePreviewCollapsed}
      onOpenWorkspace={() => void handlePickWorkspace()}
      onCloseWorkspace={closeWorkspaceToWelcome}
      onPickFiles={() => void handlePickFiles()}
      onPickFolders={() => void handlePickFolders()}
      onImportProgress={() => void handleStartImportProgress()}
      onOpenBaseFolder={() => void handleOpenBaseFolder()}
      onExportIndex={(fmt) => void handleExportIndex(fmt)}
      onFinalize={() => void handleFinalize()}
      onSetMode={setMode}
      onClearDeck={() => {
        stagedFilesRef.current = [];
        setStagedFiles([]);
        setSmartNameConfigByFileId({});
        activeDeckFileIdRef.current = null;
        setActiveDeckFileId(null);
        setPendingPromptQueue([]);
      }}
      onOpenHistory={() => setIsHistoryOpen(true)}
      onOpenSettings={() => {
        if (!workspace) return;
        setSettingsBaseDraft(workspace.baseFolderName ?? 'Vault');
        setIsSettingsOpen(true);
      }}
      onSetMainView={(view) => {
        if (view === 'schema') handleOpenSchemaInMain();
        else setMainView(view);
      }}
      onToggleStagePreview={() => setIsStagePreviewCollapsed((v) => !v)}
      onResetLayout={() =>
        setPaneWidthsByView((prev) => ({
          ...prev,
          [mainView]: DEFAULT_PANE_WIDTHS[mainView],
        }))
      }
      onFocusTreeSearch={() => {
        const el = document.querySelector<HTMLInputElement>('[data-keytip="T"]');
        el?.focus();
        el?.select();
      }}
      onRefreshExplorer={() => {
        if (workspace) {
          void loadFinalizedDir(workspace, explorerRelDir, true);
        }
      }}
      onCheckForUpdates={() => {
        void window.referencerApi.checkForUpdates();
      }}
    />
  );

  // Screen 1: Pick root directory
  if (!workspace) {
    return (
      <div className="flex h-full flex-col bg-slate-950 text-slate-100">
        {menuBarElement}
        {bannerElement}
        <div className="min-h-0 flex-1">
          <WorkspaceWelcome
            recentWorkspaces={recentWorkspaces}
            onPickWorkspace={() => void handlePickWorkspace()}
            onOpenRecent={(rootPath) => void openWorkspacePath(rootPath)}
          />
        </div>
      </div>
    );
  }

  // Screen 2: Create Base Folder before creating classes
  if (!workspace.baseFolderName) {
    return (
      <div className="flex h-full flex-col bg-slate-950 text-slate-100">
        {menuBarElement}
        {bannerElement}
        <div className="min-h-0 flex-1">
          <BaseFolderSetup
            rootPath={workspace.rootPath}
            baseFolderDraft={baseFolderDraft}
            onChangeDraft={setBaseFolderDraft}
            onBack={closeWorkspaceToWelcome}
            onCreate={() => void handleCreateBaseFolder()}
          />
        </div>
      </div>
    );
  }

  const activeBatchesCount = history.filter((b) => !b.reverted).length;
  const currentSchemaId =
    activeSchemaId || workspace.defaultSchemaId || workspace.schemas[0]?.id || '';

  const sharedExplorerProps = {
    mode,
    isBusy: isBusy || isUndoingId !== null,
    duplicatesByRel,
    onCreateFolder: handleExplorerCreateFolder,
    onRename: handleExplorerRename,
    onMoveItems: handleExplorerMove,
    onCopyItems: handleExplorerCopy,
    onDeleteItems: handleExplorerDelete,
    onSendBackToDeck: handleSendDraftFilesToDeck,
    onOpenItem: (entry: ExplorerEntry) =>
      openExplorerItemSafely(
        workspace,
        entry.relPath,
        entry.origin,
        entry.absPath
      ),
    onDropExternalFiles: handleDropOsFilesIntoExplorer,
    onReadPreview: handleExplorerReadPreview,
    onExportIndex: handleExportIndex,
    onFinalize: handleFinalize,
  };

  const renameStagedFile = (fileId: string, newName: string) => {
    setStagedFiles((prev) =>
      prev.map((f) => {
        if (f.id !== fileId) return f;
        const safeFull = sanitizeWindowsName(newName, `${f.originalName}${f.ext}`);
        const dotIdx = safeFull.lastIndexOf('.');
        const hasExt = dotIdx > 0;
        return {
          ...f,
          originalName: hasExt ? safeFull.slice(0, dotIdx) : safeFull,
          ext: hasExt ? safeFull.slice(dotIdx) : f.ext,
        };
      })
    );
  };

  const renderStagePreview = (inModal: boolean) => (
    <FilePreviewPanel
      title={
        activeDeckFile
          ? `${activeDeckFile.originalName}${activeDeckFile.ext}`
          : ''
      }
      subtitle={
        activeDeckFile
          ? `${formatBytes(activeDeckFile.sizeBytes)} · File Deck`
          : ''
      }
      headerBadge={
        activeDeckFile
          ? (activeDeckFile.ext.replace(/^\./, '').toUpperCase() || 'FILE')
          : undefined
      }
      preview={activeDeckFile ? stagePreviewState.result : null}
      detailMode={stagePreviewDetailMode}
      onChangeDetailMode={setStagePreviewDetailMode}
      loading={activeDeckFile ? stagePreviewState.loading : false}
      error={activeDeckFile ? stagePreviewState.error : null}
      canRename={Boolean(activeDeckFile)}
      onRename={
        activeDeckFile
          ? (newName) => renameStagedFile(activeDeckFile.id, newName)
          : undefined
      }
      onOpenExternal={
        activeDeckFile
          ? () =>
              void openExplorerItemSafely(
                workspace,
                `${activeDeckFile.originalName}${activeDeckFile.ext}`,
                'draft',
                activeDeckFile.sourcePath
              )
          : undefined
      }
      isExpanded={inModal || isStagePreviewExpanded}
      onToggleExpand={
        activeDeckFile
          ? () => setIsStagePreviewExpanded((v) => !v)
          : undefined
      }
      onClose={inModal ? () => setIsStagePreviewExpanded(false) : undefined}
      onCollapse={inModal ? undefined : () => setIsStagePreviewCollapsed(true)}
      emptyMessage="Select any file in the File Deck to preview it here."
    />
  );

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100">
      {menuBarElement}

      {/* Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/90 px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1">
            <span
              className="truncate font-mono text-xs text-slate-300"
              title={`${workspace.rootPath}\\${workspace.baseFolderName}`}
            >
              {workspace.rootPath}\<strong className="text-indigo-300">{workspace.baseFolderName}</strong>
            </span>
            <button
              type="button"
              onClick={() => void handleOpenBaseFolder()}
              data-keytip="O"
              data-keytip-label="Open Base Folder"
              className="text-slate-400 hover:text-indigo-300"
              title="Open Base Folder in Windows Explorer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={isBusy || isUndoingId !== null}
            onClick={handlePickWorkspace}
            data-keytip="W"
            data-keytip-label="Switch Workspace"
            className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            Switch
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('move')}
              data-keytip="M"
              data-keytip-label="Move Mode"
              className={`rounded px-2.5 py-1 font-medium transition ${
                mode === 'move'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Move
            </button>
            <button
              type="button"
              onClick={() => setMode('copy')}
              data-keytip="C"
              data-keytip-label="Copy Mode"
              className={`rounded px-2.5 py-1 font-medium transition ${
                mode === 'copy'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Copy
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setSettingsBaseDraft(workspace.baseFolderName ?? 'Vault');
              setIsSettingsOpen(true);
            }}
            data-keytip="G"
            data-keytip-label="Settings"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            title="Workspace settings"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setIsHistoryOpen(true)}
            data-keytip="H"
            data-keytip-label="History"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <History className="h-3.5 w-3.5 text-indigo-400" />
            History ({activeBatchesCount})
          </button>
        </div>
      </header>

      {bannerElement}

      {/* 3-Pane Resizable Main Workspace */}
      <main
        ref={mainRef}
        className={`flex min-h-0 flex-1 overflow-hidden ${
          resizingDivider ? 'cursor-col-resize select-none' : ''
        }`}
      >
        <div
          className="min-h-0 min-w-0 shrink-0"
          style={{ width: `${paneWidths.left}%` }}
        >
          <ClassTree
            key={workspace.rootPath}
            workspace={workspace}
            selectedNodeId={selectedNodeId}
            stagedCountsByNode={stagedCountsByNode}
            onSelectNode={handleSelectTreeNode}
            onAddNode={handleAddNode}
            onUpdateNode={handleUpdateNode}
            onMoveNode={handleMoveNode}
            onDeleteNode={handleDeleteNode}
            onDropFilesOnNode={handleDropOsFilesOnNode}
            onDropStagedIdsOnNode={async (nodeId, stagedIds) => {
              const idSet = new Set(stagedIds);
              const matching = stagedFiles.filter((f) => idSet.has(f.id));
              await assignFilesToNode(matching, nodeId);
            }}
            onOpenSchemaBuilder={handleOpenSchemaInMain}
            onImportProgress={() => void handleStartImportProgress()}
          />
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          onMouseDown={() => setResizingDivider('left')}
          onDoubleClick={() =>
            setPaneWidthsByView((prev) => ({
              ...prev,
              [mainView]: DEFAULT_PANE_WIDTHS[mainView],
            }))
          }
          title="Drag to resize (double-click to reset)"
          className={`w-1 shrink-0 cursor-col-resize transition-colors ${
            resizingDivider === 'left'
              ? 'bg-indigo-500'
              : 'bg-slate-800/80 hover:bg-indigo-500/70'
          }`}
        />

        {/* Center / Main Pane: Stage Files | Schema Builder | File Explorer */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-1.5">
            <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMainView('stage')}
                data-keytip="1"
                data-keytip-label="Stage Files"
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  mainView === 'stage'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Stage Files
                {stagedFiles.length > 0 && (
                  <span className="rounded-full bg-black/25 px-1.5 py-0.2 font-mono text-[10px]">
                    {stagedFiles.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleOpenSchemaInMain()}
                data-keytip="2"
                data-keytip-label="Schema Builder"
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  mainView === 'schema'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Schema Builder
              </button>
              <button
                type="button"
                onClick={() => setMainView('explorer')}
                data-keytip="3"
                data-keytip-label="File Explorer"
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  mainView === 'explorer'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                File Explorer
                {virtualDraft.files.length > 0 && (
                  <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.2 font-mono text-[10px] text-emerald-300">
                    {virtualDraft.files.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {mainView === 'stage' && (
            <StagingQueue
              key={workspace.rootPath}
              workspace={workspace}
              virtualDraft={virtualDraft}
              finalizedNamesByDir={finalizedNamesByDir}
              stagedFiles={stagedFiles}
              suggestionsByFileId={deckSuggestionsByFileId}
              smartNameConfigByFileId={smartNameConfigByFileId}
              activePreviewFileId={activeDeckFile?.id ?? null}
              onSelectPreviewFile={(file) => {
                setActiveDeckFileId(file.id);
                setIsStagePreviewCollapsed(false);
              }}
              onOpenFile={(file) => {
                void openExplorerItemSafely(
                  workspace,
                  `${file.originalName}${file.ext}`,
                  'draft',
                  file.sourcePath
                );
              }}
              onPickFiles={handlePickFiles}
              onPickFolders={handlePickFolders}
              onImportProgress={() => void handleStartImportProgress()}
              onDropFiles={handleDropOsFilesIntoQueue}
              onBulkAssignTarget={async (stagedIds, targetNodeId) => {
                const idSet = new Set(stagedIds);
                const matching = stagedFiles.filter((f) => idSet.has(f.id));
                await assignFilesToNode(matching, targetNodeId);
              }}
              onReorderFiles={(draggedId, targetId) => {
                setStagedFiles((prev) => reorderStagedFiles(prev, draggedId, targetId));
              }}
              onStepFileOrder={(fileId, delta) => {
                setStagedFiles((prev) => stepStagedFileOrder(prev, fileId, delta));
              }}
              onAutoRouteMatches={(matches) => {
                void handleAutoRouteMatches(matches);
              }}
              onUpdateSmartNameConfig={(smartNameConfig) => {
                persistWorkspace((prev) => ({
                  ...prev,
                  smartNameConfig,
                }));
              }}
              onUpdateFileSmartNameConfigs={(fileIds, nextConfig) => {
                setSmartNameConfigByFileId((prev) => {
                  const next = { ...prev };
                  for (const fid of fileIds) {
                    if (nextConfig === null) {
                      delete next[fid];
                    } else {
                      next[fid] = { ...nextConfig };
                    }
                  }
                  return next;
                });
              }}
              onRenameFile={renameStagedFile}
              onRemoveItems={(stagedIds) => {
                const idSet = new Set(stagedIds);
                removeStagedFilesById(idSet);
                setPendingPromptQueue((prev) =>
                  prev
                    .map((batch) => ({
                      ...batch,
                      files: batch.files.filter((f) => !idSet.has(f.id)),
                    }))
                    .filter((batch) => batch.files.length > 0)
                );
              }}
              onClearAll={() => {
                stagedFilesRef.current = [];
                setStagedFiles([]);
                setSmartNameConfigByFileId({});
                activeDeckFileIdRef.current = null;
                setActiveDeckFileId(null);
                setPendingPromptQueue([]);
              }}
            />
          )}

          {mainView === 'schema' && (
            <SchemaBuilder
              workspace={workspace}
              selectedNodeId={selectedNodeId}
              activeSchemaId={currentSchemaId}
              builderMode={schemaBuilderMode}
              onChangeBuilderMode={setSchemaBuilderMode}
              onSelectNode={handleSelectTreeNode}
              onSelectSchema={setActiveSchemaId}
              onSaveSchemas={handleSaveSchemas}
              onUpdateNodeSchema={handleUpdateNodeSchema}
            />
          )}

          <div
            className={
              mainView === 'explorer' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'
            }
          >
            <FileExplorer
              {...sharedExplorerProps}
              workspaceKey={`${workspace.rootPath}::${workspace.baseFolderName ?? ''}`}
              previewEpoch={previewEpoch}
              isActive={mainView === 'explorer'}
              listing={explorerListing}
              onNavigate={setExplorerRelDir}
              onRefresh={() => void loadFinalizedDir(workspace, explorerRelDir, true)}
            />
          </div>
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          onMouseDown={() => setResizingDivider('right')}
          onDoubleClick={() =>
            setPaneWidthsByView((prev) => ({
              ...prev,
              [mainView]: DEFAULT_PANE_WIDTHS[mainView],
            }))
          }
          title="Drag to resize (double-click to reset)"
          className={`w-1 shrink-0 cursor-col-resize transition-colors ${
            mainView === 'explorer' || (mainView === 'stage' && isStagePreviewCollapsed)
              ? 'hidden'
              : ''
          } ${
            resizingDivider === 'right'
              ? 'bg-indigo-500'
              : 'bg-slate-800/80 hover:bg-indigo-500/70'
          }`}
        />

        {/* Right Pane: Collapsible File Preview (Stage) or Live Schema Preview (Schema) */}
        {mainView === 'stage' && isStagePreviewCollapsed ? (
          <button
            type="button"
            onClick={() => setIsStagePreviewCollapsed(false)}
            data-keytip="PC"
            data-keytip-pos="top-right"
            data-keytip-label="Expand File Preview"
            title="Expand File Preview"
            className="flex w-8 shrink-0 flex-col items-center gap-2 border-l border-slate-800 bg-slate-900/70 py-3 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <PanelRightOpen className="h-4 w-4 text-indigo-400" />
            <span
              style={{ writingMode: 'vertical-rl' }}
              className="rotate-180 text-[10px] font-semibold tracking-wider uppercase"
            >
              Preview
            </span>
          </button>
        ) : (
          <div
            className={
              mainView === 'explorer' ? 'hidden' : 'min-h-0 min-w-0 shrink-0'
            }
            style={{ width: `${paneWidths.right}%` }}
          >
            {mainView === 'schema' && (
              <SchemaPreviewPane
                workspace={workspace}
                selectedNodeId={selectedNodeId}
                activeSchemaId={currentSchemaId}
                builderMode={schemaBuilderMode}
                onSelectNode={handleSelectTreeNode}
                onSaveSchemas={handleSaveSchemas}
              />
            )}
            {mainView === 'stage' && (
              <div className="h-full border-l border-slate-800">
                {isStagePreviewExpanded ? null : renderStagePreview(false)}
              </div>
            )}
          </div>
        )}
      </main>

      {mainView === 'stage' &&
        isStagePreviewExpanded &&
        activeDeckFile && (
          <div
            data-keytip-modal="true"
            onClick={() => setIsStagePreviewExpanded(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="h-[95vh] w-[96vw] overflow-hidden rounded-xl border border-slate-700 shadow-2xl"
            >
              {renderStagePreview(true)}
            </div>
          </div>
        )}

      <FilePromptModal
        isOpen={Boolean(pendingFilePrompt)}
        workspace={workspace}
        targetNodeId={pendingFilePrompt?.targetNodeId ?? ''}
        targetFolderRel={pendingFilePrompt?.targetRelDir ?? ''}
        files={pendingFilePrompt?.files ?? []}
        fields={pendingFilePrompt?.fields ?? []}
        onCancel={() => setPendingPromptQueue((prev) => prev.slice(1))}
        onConfirm={(enteredValues) => {
          if (!pendingFilePrompt) return;
          const { files, targetNodeId, fields } = pendingFilePrompt;
          setPendingPromptQueue((prev) => prev.slice(1));
          const enriched = files.map((f) => {
            const nextFields = { ...(f.fieldValues ?? {}) };
            for (const fld of fields) {
              const v = enteredValues[fld.key];
              if (v !== undefined) nextFields[fld.key] = v;
              else delete nextFields[fld.key];
            }
            return { ...f, fieldValues: nextFields };
          });
          void commitAssignFilesToNode(enriched, targetNodeId);
        }}
      />

      <FinalizeProgressModal
        baseFolderName={workspace.baseFolderName}
        progress={finalizeProgress}
      />

      <SkippedFilesModal
        skipped={skippedReport}
        onClose={() => setSkippedReport(null)}
      />

      <HistoryDrawer
        isOpen={isHistoryOpen}
        batches={history}
        isUndoingId={isUndoingId}
        onClose={() => setIsHistoryOpen(false)}
        onUndoBatch={handleUndoBatch}
      />

      <WorkspaceSettingsModal
        isOpen={isSettingsOpen}
        workspace={workspace}
        baseDraft={settingsBaseDraft}
        onChangeBaseDraft={setSettingsBaseDraft}
        onPersistWorkspace={persistWorkspace}
        onClose={() => setIsSettingsOpen(false)}
      />

      {importScanned && (
        <ImportProgressModal
          key={importScanned.root.absPath}
          isOpen
          scanned={importScanned}
          workspace={workspace}
          virtualDraft={virtualDraft}
          finalizedEntriesByDir={finalizedCache}
          existingDeckPaths={stagedFiles.map((f) => f.sourcePath)}
          onCancel={() => setImportScanned(null)}
          onConfirm={handleConfirmImport}
        />
      )}

      <PostImportReportModal
        isOpen={Boolean(postImportReport)}
        summary={postImportReport?.summary ?? null}
        scanIssues={postImportReport?.scanIssues ?? []}
        postIssues={postImportReport?.postIssues ?? []}
        onClose={() => setPostImportReport(null)}
      />
    </div>
  );
}
