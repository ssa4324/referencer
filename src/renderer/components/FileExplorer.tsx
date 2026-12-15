import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  Undo2,
} from 'lucide-react';
import type {
  ExplorerEntry,
  ExplorerListing,
  ExplorerPreviewResult,
  IndexExportFormat,
  OperationMode,
  PreviewDetailMode,
} from '../../core/types';
import { shouldHandleUnscopedListKey } from '../utils/keyboardFocus';
import { FilePreviewPanel, formatBytes } from './FilePreviewPanel';

const EXPLORER_DRAG_MIME = 'application/x-referencer-explorer';

interface ClipboardState {
  action: 'cut' | 'copy';
  relPaths: string[];
  entries: ExplorerEntry[];
}

interface FileExplorerProps {
  listing: ExplorerListing | null;
  workspaceKey?: string;
  previewEpoch?: number;
  mode: OperationMode;
  isBusy: boolean;
  isActive?: boolean;
  duplicatesByRel?: Record<string, string[]>;
  onNavigate: (relDir: string) => void;
  onRefresh: () => void;
  onCreateFolder: (parentRelDir: string, folderName: string) => Promise<void>;
  onRename: (relPath: string, newName: string) => Promise<string | boolean | void>;
  onMoveItems: (relPaths: string[], destRelDir: string) => Promise<boolean | void>;
  onCopyItems: (items: ExplorerEntry[], destRelDir: string) => Promise<void>;
  onDeleteItems: (relPaths: string[]) => Promise<void>;
  onSendBackToDeck?: (relPaths: string[]) => Promise<void> | void;
  onOpenItem: (entry: ExplorerEntry) => Promise<void>;
  onDropExternalFiles?: (targetRelDir: string, files: FileList) => Promise<void>;
  onReadPreview?: (
    entry: ExplorerEntry,
    detailMode?: PreviewDetailMode
  ) => Promise<ExplorerPreviewResult>;
  onExportIndex?: (format: IndexExportFormat) => Promise<void>;
  onFinalize: () => Promise<void>;
}

export function FileExplorer({
  listing,
  workspaceKey = '',
  previewEpoch = 0,
  mode,
  isBusy,
  isActive = false,
  duplicatesByRel = {},
  onNavigate,
  onRefresh,
  onCreateFolder,
  onRename,
  onMoveItems,
  onCopyItems,
  onDeleteItems,
  onSendBackToDeck,
  onOpenItem,
  onDropExternalFiles,
  onReadPreview,
  onExportIndex,
  onFinalize,
}: FileExplorerProps) {
  const [selectedRels, setSelectedRels] = useState<Set<string>>(new Set());
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [cursorIdx, setCursorIdx] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);

  const [renamingRel, setRenamingRel] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderDraft, setNewFolderDraft] = useState('New Folder');

  const [dragOverRel, setDragOverRel] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: ExplorerEntry | null;
  } | null>(null);

  const entries = listing?.entries ?? [];
  const currentRelDir = listing?.currentRelDir ?? '';
  const baseFolderName = listing?.baseFolderName ?? 'Vault';
  const draftFileCount = listing?.draftFileCount ?? 0;

  const [navHistory, setNavHistory] = useState<{ stack: string[]; index: number }>({
    stack: [currentRelDir],
    index: 0,
  });
  const historyMoveTargetRef = useRef<string | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const previewReqIdRef = useRef(0);
  const lastExplorerNavPreviewMsRef = useRef(0);

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [isPreviewExpanded, setIsPreviewExpanded] = useState(false);
  const [previewWidthPct, setPreviewWidthPct] = useState(56);
  const [isResizingPreview, setIsResizingPreview] = useState(false);
  const rowRenameDoneRef = useRef(false);
  const newFolderDoneRef = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const previewPaneRef = useRef<HTMLDivElement | null>(null);
  const prevWorkspaceKeyRef = useRef(workspaceKey);
  const prevPreviewEpochRef = useRef(previewEpoch);
  const onReadPreviewRef = useRef(onReadPreview);
  onReadPreviewRef.current = onReadPreview;
  const [previewDetailMode, setPreviewDetailMode] =
    useState<PreviewDetailMode>('focused');
  const [previewState, setPreviewState] = useState<{
    isOpen: boolean;
    entry: ExplorerEntry | null;
    result: ExplorerPreviewResult | null;
    loading: boolean;
    error: string | null;
  }>({
    isOpen: false,
    entry: null,
    result: null,
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (!isResizingPreview) return;
    const onMove = (e: MouseEvent) => {
      const el = splitContainerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rightPct = ((rect.right - e.clientX) / rect.width) * 100;
      setPreviewWidthPct(Math.max(30, Math.min(78, rightPct)));
    };
    const onUp = () => setIsResizingPreview(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizingPreview]);

  useEffect(() => {
    // Clear selection when directory changes and keep Back/Forward history synced
    setSelectedRels(new Set());
    setLastClickedIdx(null);
    setCursorIdx(null);
    setRenamingRel(null);
    setIsCreatingFolder(false);
    setContextMenu(null);
    setExportMenuOpen(false);

    if (historyMoveTargetRef.current === currentRelDir) {
      historyMoveTargetRef.current = null;
      return;
    }

    setNavHistory((prev) => {
      if (prev.stack[prev.index] === currentRelDir) return prev;
      const truncated = prev.stack.slice(0, prev.index + 1);
      truncated.push(currentRelDir);
      return { stack: truncated, index: truncated.length - 1 };
    });
  }, [currentRelDir]);

  const activeSelectedEntries = entries.filter((e) => selectedRels.has(e.relPath));
  const selectedDraftEntries = activeSelectedEntries.filter((e) => e.origin === 'draft');
  const selectedDraftFileEntries = selectedDraftEntries.filter((e) => !e.isDir);
  const singleSelected =
    activeSelectedEntries.length === 1 ? activeSelectedEntries[0] : null;
  const singleSelectedRef = useRef<ExplorerEntry | null>(singleSelected);
  singleSelectedRef.current = singleSelected;

  const openQuickPreview = useCallback(
    async (entry: ExplorerEntry, detailMode: PreviewDetailMode = 'focused') => {
      const readPreview = onReadPreviewRef.current;
      if (entry.isDir || !readPreview) return;
      const reqId = ++previewReqIdRef.current;
      setPreviewDetailMode(detailMode);
      setPreviewState((prev) => ({
        isOpen: true,
        entry,
        result:
          prev.isOpen &&
          prev.entry?.relPath === entry.relPath &&
          prev.entry?.origin === entry.origin
            ? prev.result
            : null,
        loading: true,
        error: null,
      }));
      try {
        const res = await readPreview(entry, detailMode);
        if (previewReqIdRef.current !== reqId) return;
        setPreviewState({
          isOpen: true,
          entry,
          result: res,
          loading: false,
          error: null,
        });
      } catch (err) {
        if (previewReqIdRef.current !== reqId) return;
        setPreviewState({
          isOpen: true,
          entry,
          result: null,
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load preview.',
        });
      }
    },
    []
  );

  const closeQuickPreview = () => {
    previewReqIdRef.current += 1;
    setIsPreviewExpanded(false);
    setPreviewState((prev) => ({ ...prev, isOpen: false }));
    requestAnimationFrame(() => {
      asideRef.current?.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    if (prevPreviewEpochRef.current === previewEpoch) return;
    prevPreviewEpochRef.current = previewEpoch;
    previewReqIdRef.current += 1;
    setIsPreviewExpanded(false);
    setPreviewState({
      isOpen: false,
      entry: null,
      result: null,
      loading: false,
      error: null,
    });
    setClipboard((prev) => {
      if (!prev) return null;
      const remainingEntries = prev.entries.filter((e) => e.origin !== 'finalized');
      if (remainingEntries.length === 0) return null;
      return {
        ...prev,
        entries: remainingEntries,
        relPaths: remainingEntries.map((e) => e.relPath),
      };
    });
  }, [previewEpoch]);

  useEffect(() => {
    if (prevWorkspaceKeyRef.current === workspaceKey) return;
    prevWorkspaceKeyRef.current = workspaceKey;
    previewReqIdRef.current += 1;
    historyMoveTargetRef.current = null;
    setSelectedRels(new Set());
    setLastClickedIdx(null);
    setCursorIdx(null);
    setRenamingRel(null);
    setIsCreatingFolder(false);
    setContextMenu(null);
    setExportMenuOpen(false);
    setNavHistory({ stack: [''], index: 0 });
    setClipboard(null);
    setIsPreviewExpanded(false);
    setPreviewState({
      isOpen: false,
      entry: null,
      result: null,
      loading: false,
      error: null,
    });
  }, [workspaceKey]);

  useEffect(() => {
    if (
      previewState.isOpen &&
      previewState.entry &&
      !entries.some((e) => e.relPath === previewState.entry!.relPath)
    ) {
      previewReqIdRef.current += 1;
      setIsPreviewExpanded(false);
      setPreviewState((prev) => ({ ...prev, isOpen: false }));
    }
  }, [entries, previewState.isOpen, previewState.entry]);

  useEffect(() => {
    if (
      previewState.isOpen &&
      singleSelected &&
      !singleSelected.isDir &&
      previewState.entry?.relPath !== singleSelected.relPath
    ) {
      const target = singleSelected;
      const now = performance.now();
      const delayMs = now - lastExplorerNavPreviewMsRef.current < 140 ? 45 : 0;
      lastExplorerNavPreviewMsRef.current = now;
      if (delayMs === 0) {
        void openQuickPreview(target);
        return;
      }
      const timer = window.setTimeout(() => {
        void openQuickPreview(target);
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
  }, [
    previewState.isOpen,
    previewState.entry?.relPath,
    singleSelected,
    openQuickPreview,
  ]);

  const breadcrumbs = currentRelDir ? currentRelDir.split('/').filter(Boolean) : [];
  const canGoBack = navHistory.index > 0;
  const canGoForward = navHistory.index < navHistory.stack.length - 1;

  const goBack = () => {
    if (!canGoBack) return;
    const nextIdx = navHistory.index - 1;
    const target = navHistory.stack[nextIdx];
    historyMoveTargetRef.current = target;
    setNavHistory((prev) => ({ ...prev, index: nextIdx }));
    onNavigate(target);
  };

  const goForward = () => {
    if (!canGoForward) return;
    const nextIdx = navHistory.index + 1;
    const target = navHistory.stack[nextIdx];
    historyMoveTargetRef.current = target;
    setNavHistory((prev) => ({ ...prev, index: nextIdx }));
    onNavigate(target);
  };

  const goUp = () => {
    if (!currentRelDir) return;
    const parts = currentRelDir.split('/').filter(Boolean);
    parts.pop();
    onNavigate(parts.join('/'));
  };

  const handleSelectRow = (
    entry: ExplorerEntry,
    idx: number,
    e: React.MouseEvent
  ) => {
    asideRef.current?.focus({ preventScroll: true });
    if (e.shiftKey && lastClickedIdx !== null && lastClickedIdx < entries.length) {
      const start = Math.min(lastClickedIdx, idx);
      const end = Math.max(lastClickedIdx, idx);
      const next = new Set(e.ctrlKey || e.metaKey ? selectedRels : []);
      for (let i = start; i <= end; i++) {
        next.add(entries[i].relPath);
      }
      setSelectedRels(next);
      setCursorIdx(idx);
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedRels);
      if (next.has(entry.relPath)) next.delete(entry.relPath);
      else next.add(entry.relPath);
      setSelectedRels(next);
      setLastClickedIdx(idx);
      setCursorIdx(idx);
    } else {
      setSelectedRels(new Set([entry.relPath]));
      setLastClickedIdx(idx);
      setCursorIdx(idx);
    }
  };

  const startRename = (entry: ExplorerEntry) => {
    if (entry.origin !== 'draft') return;
    rowRenameDoneRef.current = false;
    setRenamingRel(entry.relPath);
    setRenameDraft(entry.name);
    setContextMenu(null);
  };

  const commitRename = async (restoreFocus = true) => {
    if (rowRenameDoneRef.current || !renamingRel) return;
    rowRenameDoneRef.current = true;
    const target = renamingRel;
    const trimmed = renameDraft.trim();
    setRenamingRel(null);
    if (restoreFocus) {
      asideRef.current?.focus({ preventScroll: true });
    }
    if (!trimmed) return;
    const result = await onRename(target, trimmed);
    if (typeof result === 'string' && result) {
      const nextBase = result.slice(result.lastIndexOf('/') + 1);
      setSelectedRels((prev) => {
        if (!prev.has(target)) return prev;
        const next = new Set(prev);
        next.delete(target);
        next.add(result);
        return next;
      });
      setPreviewState((prev) =>
        prev.entry && prev.entry.relPath === target
          ? { ...prev, entry: { ...prev.entry, name: nextBase, relPath: result } }
          : prev
      );
    }
  };

  const startNewFolder = () => {
    newFolderDoneRef.current = false;
    setContextMenu(null);
    setNewFolderDraft('New Folder');
    setIsCreatingFolder(true);
  };

  const commitNewFolder = async (restoreFocus = true) => {
    if (newFolderDoneRef.current || !isCreatingFolder) return;
    newFolderDoneRef.current = true;
    const trimmed = newFolderDraft.trim();
    setIsCreatingFolder(false);
    setNewFolderDraft('New Folder');
    if (restoreFocus) {
      asideRef.current?.focus({ preventScroll: true });
    }
    if (!trimmed) return;
    await onCreateFolder(currentRelDir, trimmed);
  };

  const handleCut = () => {
    if (selectedDraftEntries.length === 0) return;
    setClipboard({
      action: 'cut',
      relPaths: selectedDraftEntries.map((e) => e.relPath),
      entries: selectedDraftEntries,
    });
    setContextMenu(null);
  };

  const handleCopy = () => {
    if (activeSelectedEntries.length === 0) return;
    setClipboard({
      action: 'copy',
      relPaths: activeSelectedEntries.map((e) => e.relPath),
      entries: activeSelectedEntries,
    });
    setContextMenu(null);
  };

  const handlePaste = async (destRelDir = currentRelDir) => {
    if (!clipboard || clipboard.relPaths.length === 0) return;
    setContextMenu(null);
    if (clipboard.action === 'cut') {
      const moved = await onMoveItems(clipboard.relPaths, destRelDir);
      if (moved !== false) {
        setClipboard(null);
      }
    } else {
      await onCopyItems(clipboard.entries, destRelDir);
    }
  };

  const handleDelete = async () => {
    if (selectedDraftEntries.length === 0) return;
    setContextMenu(null);
    await onDeleteItems(selectedDraftEntries.map((e) => e.relPath));
    setSelectedRels(new Set());
  };

  const handleSendToDeck = async () => {
    if (!onSendBackToDeck || selectedDraftFileEntries.length === 0) return;
    setContextMenu(null);
    await onSendBackToDeck(selectedDraftFileEntries.map((e) => e.relPath));
    setSelectedRels(new Set());
  };

  const moveSelection = (targetIdx: number, extend: boolean, focusOnly = false) => {
    if (entries.length === 0) return;
    const clamped = Math.max(0, Math.min(entries.length - 1, targetIdx));
    const entry = entries[clamped];

    if (!focusOnly) {
      if (extend) {
        const anchor = lastClickedIdx ?? cursorIdx ?? clamped;
        const start = Math.min(anchor, clamped);
        const end = Math.max(anchor, clamped);
        const next = new Set<string>();
        for (let i = start; i <= end; i++) {
          next.add(entries[i].relPath);
        }
        setSelectedRels(next);
        if (lastClickedIdx === null) setLastClickedIdx(anchor);
      } else {
        setSelectedRels(new Set([entry.relPath]));
        setLastClickedIdx(clamped);
      }
    }

    setCursorIdx(clamped);
    rowRefs.current
      .get(`${entry.origin}:${entry.relPath}`)
      ?.scrollIntoView({ block: 'nearest' });
  };

  const openEntry = (entry: ExplorerEntry) => {
    if (entry.isDir) {
      onNavigate(entry.relPath);
    } else {
      void onOpenItem(entry);
    }
  };

  type ExplorerKeyEvent = {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
    preventDefault: () => void;
  };

  const handleKeyDown = (e: ExplorerKeyEvent): boolean => {
    if (renamingRel || isCreatingFolder) return false;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return false;
    }
    // Allow text selection / Ctrl+C / Ctrl+A inside Quick Preview content
    if (target && previewPaneRef.current?.contains(target) && e.key !== 'Escape') {
      return false;
    }

    const mod = e.ctrlKey || e.metaKey;
    const isModalPreviewOpen = previewState.isOpen && isPreviewExpanded;
    if (isModalPreviewOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeQuickPreview();
        return true;
      }
      return false;
    }

    if (e.altKey && !mod && !e.shiftKey && e.key.toLowerCase() === 'v') {
      if (previewState.isOpen) {
        e.preventDefault();
        document
          .querySelector<HTMLElement>('[data-keyboard-region="preview"]')
          ?.focus({ preventScroll: true });
        return true;
      }
      if (singleSelected && !singleSelected.isDir && onReadPreview) {
        e.preventDefault();
        void openQuickPreview(singleSelected).then(() => {
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>('[data-keyboard-region="preview"]')
              ?.focus({ preventScroll: true });
          });
        });
        return true;
      }
      return false;
    }

    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      goBack();
      return true;
    } else if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      goForward();
      return true;
    } else if ((e.altKey && e.key === 'ArrowUp') || (e.key === 'Backspace' && !mod && !e.altKey)) {
      e.preventDefault();
      goUp();
      return true;
    } else if (e.key === 'F5') {
      e.preventDefault();
      onRefresh();
      return true;
    } else if (e.key === 'ArrowDown' && !e.altKey) {
      e.preventDefault();
      const base = cursorIdx ?? lastClickedIdx;
      moveSelection(base === null ? 0 : base + 1, e.shiftKey, mod);
      return true;
    } else if (e.key === 'ArrowUp' && !e.altKey) {
      e.preventDefault();
      const base = cursorIdx ?? lastClickedIdx;
      moveSelection(base === null ? entries.length - 1 : base - 1, e.shiftKey, mod);
      return true;
    } else if (e.key === 'Home' && !mod && !e.altKey) {
      e.preventDefault();
      moveSelection(0, e.shiftKey);
      return true;
    } else if (e.key === 'End' && !mod && !e.altKey) {
      e.preventDefault();
      moveSelection(entries.length - 1, e.shiftKey);
      return true;
    } else if (e.key === 'Enter' && !mod && !e.altKey) {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) {
        return false;
      }
      const primary =
        singleSelected ??
        (cursorIdx !== null && cursorIdx < entries.length ? entries[cursorIdx] : null);
      if (primary) {
        e.preventDefault();
        openEntry(primary);
        return true;
      }
      return false;
    } else if (e.key === ' ' && mod && !e.altKey) {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) {
        return false;
      }
      e.preventDefault();
      if (entries.length > 0) {
        const idx = Math.max(
          0,
          Math.min(entries.length - 1, cursorIdx ?? lastClickedIdx ?? 0)
        );
        const entry = entries[idx];
        setSelectedRels((prev) => {
          const next = new Set(prev);
          if (next.has(entry.relPath)) next.delete(entry.relPath);
          else next.add(entry.relPath);
          return next;
        });
        setLastClickedIdx(idx);
        setCursorIdx(idx);
      }
      return true;
    } else if (e.key === ' ' && !mod && !e.altKey) {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) {
        return false;
      }
      if (previewState.isOpen) {
        e.preventDefault();
        closeQuickPreview();
        return true;
      } else if (singleSelected && !singleSelected.isDir && onReadPreview) {
        e.preventDefault();
        void openQuickPreview(singleSelected);
        return true;
      }
      return false;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (previewState.isOpen) {
        closeQuickPreview();
      } else if (exportMenuOpen) {
        setExportMenuOpen(false);
      } else if (contextMenu) {
        setContextMenu(null);
      } else if (clipboard) {
        setClipboard(null);
      } else {
        setSelectedRels(new Set());
        setCursorIdx(null);
      }
      return true;
    } else if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      if (entries.length > 0) {
        setSelectedRels(new Set(entries.map((entry) => entry.relPath)));
        setLastClickedIdx(0);
        setCursorIdx(entries.length - 1);
      }
      return true;
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      startNewFolder();
      return true;
    } else if (e.key === 'F2' && singleSelected && singleSelected.origin === 'draft') {
      e.preventDefault();
      startRename(singleSelected);
      return true;
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'x') {
      e.preventDefault();
      handleCut();
      return true;
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'c') {
      if (window.getSelection()?.toString()) {
        return false;
      }
      e.preventDefault();
      handleCopy();
      return true;
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      handlePaste();
      return true;
    } else if (e.key === 'Delete' && selectedDraftEntries.length > 0) {
      e.preventDefault();
      handleDelete();
      return true;
    }
    return false;
  };

  const explorerKeyHandlerRef = useRef(handleKeyDown);
  explorerKeyHandlerRef.current = handleKeyDown;

  useEffect(() => {
    if (!isActive) return;
    const raf = requestAnimationFrame(() => {
      if (document.querySelector('[role="dialog"], .fixed.inset-0')) return;
      asideRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive, workspaceKey]);

  useEffect(() => {
    if (!isActive) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!shouldHandleUnscopedListKey(e)) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'c' &&
        window.getSelection()?.toString()
      ) {
        return;
      }
      if (explorerKeyHandlerRef.current(e)) {
        if (!(e.altKey && e.key.toLowerCase() === 'v')) {
          asideRef.current?.focus({ preventScroll: true });
        }
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);
    const onFocusExplorerPreview = () => {
      const target = singleSelectedRef.current;
      if (target && !target.isDir && onReadPreviewRef.current) {
        void openQuickPreview(target).then(() => {
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>('[data-keyboard-region="preview"]')
              ?.focus({ preventScroll: true });
          });
        });
      }
    };
    window.addEventListener('referencer:focus-explorer-preview', onFocusExplorerPreview);
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener(
        'referencer:focus-explorer-preview',
        onFocusExplorerPreview
      );
    };
  }, [isActive, openQuickPreview]);

  const hasDraftEntries = draftFileCount > 0 || entries.some((e) => e.origin === 'draft');

  const canAcceptDrop = (e: React.DragEvent): boolean =>
    e.dataTransfer.types.includes(EXPLORER_DRAG_MIME) ||
    (Boolean(onDropExternalFiles) && e.dataTransfer.types.includes('Files'));

  const handleDropIntoDir = async (e: React.DragEvent, destRelDir: string) => {
    setDragOverRel(null);
    const explorerPayload = e.dataTransfer.getData(EXPLORER_DRAG_MIME);
    if (explorerPayload) {
      e.preventDefault();
      e.stopPropagation();
      try {
        const paths = JSON.parse(explorerPayload) as string[];
        if (Array.isArray(paths) && paths.length > 0) {
          await onMoveItems(paths, destRelDir);
        }
      } catch {
        // Ignore malformed internal drag payload
      }
      return;
    }
    if (onDropExternalFiles && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      await onDropExternalFiles(destRelDir, e.dataTransfer.files);
    }
  };

  const renderPreviewPanel = () => {
    const entry = previewState.entry;
    if (!entry) return null;
    return (
      <FilePreviewPanel
        title={entry.name}
        subtitle={`${formatBytes(entry.sizeBytes)} · ${entry.origin === 'draft' ? 'Draft' : 'Saved'}`}
        preview={previewState.result}
        detailMode={previewDetailMode}
        onChangeDetailMode={(nextMode) => {
          setPreviewDetailMode(nextMode);
          void openQuickPreview(entry, nextMode);
        }}
        loading={previewState.loading}
        error={previewState.error}
        canRename={entry.origin === 'draft'}
        onRename={async (newName) => {
          const prevRel = entry.relPath;
          const res = await onRename(prevRel, newName);
          if (res === false) return;
          const slash = prevRel.lastIndexOf('/');
          const nextRel =
            typeof res === 'string' && res
              ? res
              : slash === -1
                ? newName
                : `${prevRel.slice(0, slash + 1)}${newName}`;
          const nextBase = nextRel.slice(nextRel.lastIndexOf('/') + 1);
          setSelectedRels((prev) => {
            if (!prev.has(prevRel)) return prev;
            const next = new Set(prev);
            next.delete(prevRel);
            next.add(nextRel);
            return next;
          });
          setPreviewState((prev) =>
            prev.entry
              ? { ...prev, entry: { ...prev.entry, name: nextBase, relPath: nextRel } }
              : prev
          );
        }}
        onOpenExternal={() => void onOpenItem(entry)}
        isExpanded={isPreviewExpanded}
        onToggleExpand={() => setIsPreviewExpanded((v) => !v)}
        onClose={closeQuickPreview}
      />
    );
  };

  return (
    <aside
      ref={asideRef}
      tabIndex={0}
      data-keyboard-region="explorer-list"
      data-keytip="L"
      data-keytip-action="focus"
      data-keytip-label="Focus Explorer List"
      onKeyDown={handleKeyDown}
      onMouseUp={(e) => {
        if (e.button === 3) {
          e.preventDefault();
          goBack();
        } else if (e.button === 4) {
          e.preventDefault();
          goForward();
        }
      }}
      onClick={() => {
        setContextMenu(null);
        setExportMenuOpen(false);
      }}
      className="relative flex h-full flex-col bg-slate-900/60 focus:outline-none"
    >
      {/* Header & Navigation */}
      <div className="border-b border-slate-800 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
            File Explorer
          </h2>

          <div className="flex items-center gap-1">
            {onReadPreview && (
              <button
                type="button"
                disabled={!previewState.isOpen && (!singleSelected || singleSelected.isDir)}
                onClick={() => {
                  if (previewState.isOpen) {
                    closeQuickPreview();
                  } else if (singleSelected && !singleSelected.isDir) {
                    void openQuickPreview(singleSelected);
                  }
                }}
                data-keytip="EV"
                data-keytip-label="Quick Preview"
                className={`rounded p-1 transition disabled:opacity-30 ${
                  previewState.isOpen
                    ? 'bg-indigo-600/30 text-indigo-300'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
                title="Quick Preview (Spacebar)"
              >
                <Eye className="h-3.5 w-3.5" />
              </button>
            )}

            {onExportIndex && (
              <div className="relative" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setExportMenuOpen((o) => !o)}
                  data-keytip="EI"
                  data-keytip-label="Export Index"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  title="Export folder & file index"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export Index</span>
                </button>
                {exportMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 z-50 mt-1 w-36 rounded-lg border border-slate-700 bg-slate-900 py-1 text-xs text-slate-200 shadow-2xl"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        void onExportIndex('csv');
                      }}
                      className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800"
                    >
                      Export CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        void onExportIndex('markdown');
                      }}
                      className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800"
                    >
                      Export Markdown
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={onRefresh}
              data-keytip="ER"
              data-keytip-label="Refresh Explorer"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              title="Refresh (F5)"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Address / Breadcrumb Bar */}
        <div className="mt-2 flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={goBack}
            data-keytip="EB"
            data-keytip-label="Back"
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
            title="Back (Alt+Left)"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={goForward}
            data-keytip="EF"
            data-keytip-label="Forward"
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
            title="Forward (Alt+Right)"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!currentRelDir}
            onClick={goUp}
            data-keytip="EU"
            data-keytip-label="Up Folder"
            className="mr-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
            title="Up one level (Alt+Up / Backspace)"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
            <button
              type="button"
              onDragOver={(e) => {
                if (!canAcceptDrop(e)) return;
                e.preventDefault();
                setDragOverRel('__ROOT__');
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (dragOverRel === '__ROOT__') setDragOverRel(null);
              }}
              onDrop={(e) => void handleDropIntoDir(e, '')}
              onClick={() => onNavigate('')}
              className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-slate-800 ${
                !currentRelDir ? 'font-semibold text-indigo-300' : 'text-slate-300'
              } ${dragOverRel === '__ROOT__' ? 'ring-1 ring-indigo-400' : ''}`}
            >
              <HardDrive className="h-3 w-3 text-indigo-400" />
              {baseFolderName}
            </button>

            {breadcrumbs.map((part, idx) => {
              const targetRel = breadcrumbs.slice(0, idx + 1).join('/');
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <div key={targetRel} className="flex shrink-0 items-center gap-0.5">
                  <ChevronRight className="h-3 w-3 text-slate-600" />
                  <button
                    type="button"
                    onDragOver={(e) => {
                      if (!canAcceptDrop(e)) return;
                      e.preventDefault();
                      setDragOverRel(targetRel);
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      if (dragOverRel === targetRel) setDragOverRel(null);
                    }}
                    onDrop={(e) => void handleDropIntoDir(e, targetRel)}
                    onClick={() => onNavigate(targetRel)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-slate-800 ${
                      isLast ? 'font-semibold text-indigo-300' : 'text-slate-300'
                    } ${dragOverRel === targetRel ? 'ring-1 ring-indigo-400' : ''}`}
                  >
                    {part}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Explorer Action Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 bg-slate-900/40 px-2.5 py-1.5 text-[11px]">
        <button
          type="button"
          onClick={startNewFolder}
          data-keytip="EN"
          data-keytip-label="New Folder"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="New Folder (Ctrl+Shift+N)"
        >
          <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
          New Folder
        </button>

        <button
          type="button"
          disabled={!singleSelected || singleSelected.origin !== 'draft'}
          onClick={() => singleSelected && startRename(singleSelected)}
          data-keytip="EM"
          data-keytip-label="Rename Item"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-30"
          title="Rename (F2)"
        >
          <Pencil className="h-3.5 w-3.5" />
          Rename
        </button>

        <button
          type="button"
          disabled={selectedDraftEntries.length === 0}
          onClick={handleCut}
          data-keytip="EX"
          data-keytip-label="Cut Items"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-30"
          title="Cut (Ctrl+X)"
        >
          <Scissors className="h-3.5 w-3.5" />
          Cut
        </button>

        <button
          type="button"
          disabled={activeSelectedEntries.length === 0}
          onClick={handleCopy}
          data-keytip="EC"
          data-keytip-label="Copy Items"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-30"
          title="Copy (Ctrl+C)"
        >
          <Copy className="h-3.5 w-3.5" />
          Copy
        </button>

        <button
          type="button"
          disabled={!clipboard}
          onClick={() => handlePaste(currentRelDir)}
          data-keytip="EP"
          data-keytip-label="Paste Items"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-30"
          title="Paste here (Ctrl+V)"
        >
          <ClipboardPaste className="h-3.5 w-3.5 text-indigo-400" />
          Paste{clipboard ? ` (${clipboard.relPaths.length})` : ''}
        </button>

        <button
          type="button"
          disabled={selectedDraftEntries.length === 0}
          onClick={handleDelete}
          data-keytip="ED"
          data-keytip-label="Delete Items"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-300 hover:bg-rose-500/15 disabled:opacity-30"
          title="Delete selected draft items (Del)"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </button>

        {onSendBackToDeck && (
          <button
            type="button"
            disabled={selectedDraftFileEntries.length === 0}
            onClick={() => void handleSendToDeck()}
            data-keytip="EK"
            data-keytip-label="Send to File Deck"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-amber-200 hover:bg-amber-500/15 disabled:opacity-30"
            title="Send selected draft file(s) back to File Deck"
          >
            <Undo2 className="h-3.5 w-3.5" />
            To Deck
          </button>
        )}
      </div>

      {/* Directory Listing + Resizable Tab Preview Split */}
      <div
        ref={splitContainerRef}
        className={`flex min-h-0 flex-1 overflow-hidden ${
          isResizingPreview ? 'cursor-col-resize select-none' : ''
        }`}
      >
        <div
          onDragOver={(e) => {
            if (!onDropExternalFiles || !e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            if (dragOverRel !== '__BG__') setDragOverRel('__BG__');
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            if (dragOverRel === '__BG__') setDragOverRel(null);
          }}
          onDrop={(e) => {
            if (onDropExternalFiles && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              void handleDropIntoDir(e, currentRelDir);
            } else {
              setDragOverRel(null);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
          }}
          className={`min-w-0 flex-1 overflow-y-auto p-2 ${
            dragOverRel === '__BG__' ? 'bg-indigo-500/5 ring-1 ring-inset ring-indigo-500/40' : ''
          }`}
        >
        {isCreatingFolder && (
          <div className="mb-1.5 flex items-center gap-2 rounded-md border border-indigo-500/50 bg-slate-950 px-2.5 py-1.5">
            <Folder className="h-4 w-4 shrink-0 text-amber-400" />
            <input
              type="text"
              autoFocus
              value={newFolderDraft}
              onChange={(e) => setNewFolderDraft(e.target.value)}
              onBlur={(e) => {
                const next = e.relatedTarget as HTMLElement | null;
                const movedToOtherInput =
                  next &&
                  (next.tagName === 'INPUT' ||
                    next.tagName === 'TEXTAREA' ||
                    next.tagName === 'SELECT');
                void commitNewFolder(!movedToOtherInput);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  void commitNewFolder();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  newFolderDoneRef.current = true;
                  setIsCreatingFolder(false);
                  asideRef.current?.focus({ preventScroll: true });
                }
              }}
              className="w-full bg-transparent text-xs text-slate-100 focus:outline-none"
            />
          </div>
        )}

        {entries.length === 0 && !isCreatingFolder ? (
          <div className="mt-12 text-center text-xs text-slate-500">
            This folder is empty.
          </div>
        ) : (
          <div className="space-y-0.5">
            {entries.map((entry, idx) => {
              const isSelected = selectedRels.has(entry.relPath);
              const isCut =
                clipboard?.action === 'cut' &&
                clipboard.relPaths.includes(entry.relPath);
              const isRenaming = renamingRel === entry.relPath;
              const isDropTarget = entry.isDir && dragOverRel === entry.relPath;

              return (
                <div
                  key={`${entry.origin}:${entry.relPath}`}
                  ref={(el) => {
                    const key = `${entry.origin}:${entry.relPath}`;
                    if (el) rowRefs.current.set(key, el);
                    else rowRefs.current.delete(key);
                  }}
                  draggable={entry.origin === 'draft' && !isRenaming}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSelectRow(entry, idx, e);
                  }}
                  onDoubleClick={() => openEntry(entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!selectedRels.has(entry.relPath)) {
                      setSelectedRels(new Set([entry.relPath]));
                    }
                    setContextMenu({ x: e.clientX, y: e.clientY, entry });
                  }}
                  onDragStart={(e) => {
                    const dragPaths =
                      isSelected && selectedDraftEntries.length > 1
                        ? selectedDraftEntries.map((s) => s.relPath)
                        : [entry.relPath];
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData(
                      EXPLORER_DRAG_MIME,
                      JSON.stringify(dragPaths)
                    );
                  }}
                  onDragEnd={() => setDragOverRel(null)}
                  onDragOver={(e) => {
                    if (!entry.isDir) return;
                    if (!canAcceptDrop(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverRel(entry.relPath);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    if (dragOverRel === entry.relPath) setDragOverRel(null);
                  }}
                  onDrop={(e) => {
                    if (!entry.isDir) return;
                    void handleDropIntoDir(e, entry.relPath);
                  }}
                  className={`flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs select-none transition ${
                    isDropTarget
                      ? 'bg-emerald-500/20 ring-1 ring-emerald-400'
                      : isSelected
                        ? `bg-indigo-600/25 text-indigo-100 ring-1 ${
                            cursorIdx === idx ? 'ring-indigo-400/80' : 'ring-indigo-500/40'
                          }`
                        : cursorIdx === idx
                          ? 'text-slate-100 ring-1 ring-inset ring-slate-500/70 hover:bg-slate-800/60'
                          : 'text-slate-200 hover:bg-slate-800/60'
                  } ${isCut ? 'opacity-45' : ''}`}
                >
                  {entry.isDir ? (
                    <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <FileText className="h-4 w-4 shrink-0 text-sky-400" />
                  )}

                  {isRenaming ? (
                    <input
                      type="text"
                      autoFocus
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={(e) => {
                        const next = e.relatedTarget as HTMLElement | null;
                        const movedToOtherInput =
                          next &&
                          (next.tagName === 'INPUT' ||
                            next.tagName === 'TEXTAREA' ||
                            next.tagName === 'SELECT');
                        void commitRename(!movedToOtherInput);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          void commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          rowRenameDoneRef.current = true;
                          setRenamingRel(null);
                          asideRef.current?.focus({ preventScroll: true });
                        }
                      }}
                      className="min-w-0 flex-1 rounded border border-indigo-500 bg-slate-950 px-1.5 py-0.5 text-xs text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  )}

                  {!entry.isDir && (
                    <span className="shrink-0 font-mono text-[10px] text-slate-500">
                      {formatBytes(entry.sizeBytes)}
                    </span>
                  )}

                  {!entry.isDir &&
                    entry.origin === 'draft' &&
                    duplicatesByRel[entry.relPath.toLowerCase()] && (
                      <span
                        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-300 ring-1 ring-amber-500/30"
                        title={`Duplicate content matches:\n${duplicatesByRel[entry.relPath.toLowerCase()].join('\n')}`}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        Dup
                      </span>
                    )}

                  {entry.origin === 'finalized' && (
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                      Saved
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </div>

        {!isPreviewExpanded &&
          previewState.isOpen &&
          previewState.entry && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                onMouseDown={() => setIsResizingPreview(true)}
                onDoubleClick={() => setPreviewWidthPct(56)}
                title="Drag to resize preview (double-click to reset)"
                className={`w-1 shrink-0 cursor-col-resize transition-colors ${
                  isResizingPreview
                    ? 'bg-indigo-500'
                    : 'bg-slate-800 hover:bg-indigo-500/70'
                }`}
              />
              <div
                ref={previewPaneRef}
                style={{ width: `${previewWidthPct}%` }}
                className="min-w-[280px] shrink-0 border-l border-slate-800"
              >
                {renderPreviewPanel()}
              </div>
            </>
          )}
      </div>

      {previewState.isOpen &&
        previewState.entry &&
        isPreviewExpanded && (
          <div
            data-keytip-modal="true"
            onClick={closeQuickPreview}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`overflow-hidden rounded-xl border border-slate-700 shadow-2xl ${
                isPreviewExpanded
                  ? 'h-[95vh] w-[96vw]'
                  : 'h-[90vh] w-[min(94vw,1240px)]'
              }`}
            >
              {renderPreviewPanel()}
            </div>
          </div>
        )}

      {/* Context Menu */}
      {contextMenu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 220)),
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 190)),
          }}
          className="fixed z-50 w-44 rounded-lg border border-slate-700 bg-slate-900 py-1 text-xs text-slate-200 shadow-2xl"
        >
          {contextMenu.entry && (
            <>
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.entry!;
                  setContextMenu(null);
                  if (target.isDir) onNavigate(target.relPath);
                  else void onOpenItem(target);
                }}
                className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800"
              >
                Open
              </button>
              {contextMenu.entry.origin === 'draft' && (
                <button
                  type="button"
                  onClick={() => startRename(contextMenu.entry!)}
                  className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800"
                >
                  Rename (F2)
                </button>
              )}
              <div className="my-1 border-t border-slate-800" />
            </>
          )}
          <button
            type="button"
            disabled={selectedDraftEntries.length === 0}
            onClick={handleCut}
            className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
          >
            Cut (Ctrl+X)
          </button>
          <button
            type="button"
            disabled={activeSelectedEntries.length === 0}
            onClick={handleCopy}
            className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
          >
            Copy (Ctrl+C)
          </button>
          <button
            type="button"
            disabled={!clipboard}
            onClick={() =>
              handlePaste(
                contextMenu.entry?.isDir ? contextMenu.entry.relPath : currentRelDir
              )
            }
            className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
          >
            Paste (Ctrl+V)
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            onClick={startNewFolder}
            className="flex w-full px-3 py-1.5 text-left hover:bg-slate-800"
          >
            New Folder
          </button>
          {onSendBackToDeck && selectedDraftFileEntries.length > 0 && (
            <button
              type="button"
              onClick={() => void handleSendToDeck()}
              className="flex w-full px-3 py-1.5 text-left text-amber-200 hover:bg-amber-500/15"
            >
              Send to File Deck
            </button>
          )}
          {selectedDraftEntries.length > 0 && (
            <button
              type="button"
              onClick={handleDelete}
              className="flex w-full px-3 py-1.5 text-left text-rose-300 hover:bg-rose-500/15"
            >
              Delete (Del)
            </button>
          )}
        </div>
      )}

      {/* Footer / Finalize */}
      <div className="border-t border-slate-800 bg-slate-900/90 p-3">
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="text-slate-400">
            <strong className="text-emerald-300">{draftFileCount}</strong> draft file(s)
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
            Mode: {mode}
          </span>
        </div>

        <button
          type="button"
          disabled={!hasDraftEntries || isBusy}
          onClick={onFinalize}
          data-keytip="Z"
          data-keytip-label="Finalize"
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
        >
          <Play className="h-3.5 w-3.5" />
          {isBusy
            ? 'Finalizing...'
            : mode === 'move'
              ? 'Finalize & Move to Base Folder'
              : 'Finalize & Copy to Base Folder'}
        </button>
      </div>
    </aside>
  );
}
