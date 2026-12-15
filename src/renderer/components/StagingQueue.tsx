import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckSquare,
  Eye,
  FilePlus2,
  Filter,
  FolderInput,
  FolderPlus,
  GripVertical,
  Pencil,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ImportedDeckFile } from '../../core/importDetect';
import {
  computeDeckRouteSuggestions,
  DEFAULT_SMART_NAME_CONFIG,
  hasAutoMatchRule,
  normalizeSmartNameConfig,
  type DeckRouteCandidate,
  type DeckRouteConfidence,
  type DeckRouteSuggestion,
} from '../../core/routing';
import {
  buildClassSearchOptions,
  filterStagedFiles,
  type ClassSearchOption,
} from '../../core/search';
import type {
  ClassNode,
  SmartNameConfig,
  StagedFile,
  VirtualDraftState,
  WorkspaceConfig,
} from '../../core/types';
import { previewStagedRouteTargets } from '../../core/virtualDraft';
import { shouldHandleUnscopedListKey } from '../utils/keyboardFocus';
import { AssignTreeModal } from './AssignTreeModal';
import { formatBytes } from './FilePreviewPanel';

export const STAGED_DRAG_MIME = 'application/x-referencer-staged';
const STAGED_REORDER_MIME = 'application/x-referencer-deck-reorder';

type DeckSortKey = 'added' | 'name' | 'type' | 'size';

function getTypeBadge(ext: string): { label: string; className: string } {
  const clean = ext.replace(/^\./, '').toUpperCase();
  if (!clean) {
    return {
      label: 'FILE',
      className: 'border-slate-700 bg-slate-800/80 text-slate-300',
    };
  }
  if (clean === 'PDF') {
    return {
      label: clean,
      className: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    };
  }
  if (['XLSX', 'XLS', 'XLSM', 'CSV', 'ODS'].includes(clean)) {
    return {
      label: clean,
      className: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (['DOC', 'DOCX', 'ODT', 'RTF'].includes(clean)) {
    return {
      label: clean,
      className: 'border-blue-500/30 bg-blue-500/15 text-blue-300',
    };
  }
  if (['PPT', 'PPTX', 'ODP'].includes(clean)) {
    return {
      label: clean,
      className: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    };
  }
  if (['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'BMP', 'SVG'].includes(clean)) {
    return {
      label: clean,
      className: 'border-violet-500/30 bg-violet-500/15 text-violet-300',
    };
  }
  if (['TXT', 'MD', 'JSON', 'LOG', 'XML', 'YAML', 'YML'].includes(clean)) {
    return {
      label: clean,
      className: 'border-cyan-500/30 bg-cyan-500/15 text-cyan-300',
    };
  }
  return {
    label: clean.slice(0, 6),
    className: 'border-slate-700 bg-slate-800/80 text-slate-300',
  };
}

function getConfidenceBadgeMeta(confidence: DeckRouteConfidence): {
  label: string;
  pillClass: string;
  dotClass: string;
  badgeClass: string;
} {
  if (confidence === 'high') {
    return {
      label: 'HIGH',
      pillClass:
        'border border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25',
      dotClass: 'bg-emerald-400',
      badgeClass:
        'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (confidence === 'medium') {
    return {
      label: 'MEDIUM',
      pillClass:
        'border border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25',
      dotClass: 'bg-amber-400',
      badgeClass: 'border border-amber-500/40 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    label: 'LOW',
    pillClass:
      'border border-dashed border-sky-400/40 bg-sky-500/10 text-sky-200/90 hover:bg-sky-500/20',
    dotClass: 'bg-sky-400',
    badgeClass: 'border border-sky-400/40 bg-sky-500/10 text-sky-300',
  };
}

function getParentFolderName(sourcePath: string): string {
  const parts = sourcePath.split(/[/\\]+/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : '';
}

function formatDeckDate(mtimeMs: number): string {
  if (!mtimeMs) return '—';
  return new Date(mtimeMs).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

interface StagingQueueProps {
  workspace: WorkspaceConfig;
  virtualDraft?: VirtualDraftState;
  finalizedNamesByDir?: Record<string, string[]>;
  stagedFiles: StagedFile[];
  suggestionsByFileId?: Record<string, DeckRouteSuggestion>;
  smartNameConfigByFileId?: Record<string, SmartNameConfig>;
  activePreviewFileId?: string | null;
  onSelectPreviewFile?: (file: StagedFile) => void;
  onOpenFile?: (file: StagedFile) => void;
  onPickFiles: () => void;
  onPickFolders: () => void;
  onImportProgress?: () => void;
  onDropFiles: (files: FileList) => void;
  onBulkAssignTarget: (stagedIds: string[], newNodeId: string) => void;
  onReorderFiles?: (draggedId: string, targetId: string) => void;
  onStepFileOrder?: (fileId: string, delta: -1 | 1) => void;
  onAutoRouteMatches?: (
    matches: Array<{
      fileId: string;
      targetNodeId: string;
      nextOriginalName?: string;
    }>
  ) => void;
  onUpdateSmartNameConfig?: (nextConfig: SmartNameConfig) => void;
  onUpdateFileSmartNameConfigs?: (
    fileIds: string[],
    nextConfig: SmartNameConfig | null
  ) => void;
  onRenameFile?: (fileId: string, newName: string) => void;
  onRemoveItems: (stagedIds: string[]) => void;
  onClearAll: () => void;
}

export function StagingQueue({
  workspace,
  virtualDraft,
  finalizedNamesByDir,
  stagedFiles,
  suggestionsByFileId: externalSuggestionsByFileId,
  smartNameConfigByFileId,
  activePreviewFileId,
  onSelectPreviewFile,
  onOpenFile,
  onPickFiles,
  onPickFolders,
  onImportProgress,
  onDropFiles,
  onBulkAssignTarget,
  onReorderFiles,
  onStepFileOrder,
  onAutoRouteMatches,
  onUpdateSmartNameConfig,
  onUpdateFileSmartNameConfigs,
  onRenameFile,
  onRemoveItems,
  onClearAll,
}: StagingQueueProps) {
  const [isDraggingOsFiles, setIsDraggingOsFiles] = useState(false);
  const [dragReorderTargetId, setDragReorderTargetId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<DeckSortKey>('added');
  const [suggestionFilter, setSuggestionFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedFileId, setLastClickedFileId] = useState<string | null>(null);
  const [isAssignOpen, setIsAssignOpen] = useState(false);
  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dismissedNamesByFileId, setDismissedNamesByFileId] = useState<
    Record<string, string>
  >({});
  const [selectedAltNodeByFileId, setSelectedAltNodeByFileId] = useState<
    Record<string, string>
  >({});
  const [openAltMenuFileId, setOpenAltMenuFileId] = useState<string | null>(null);
  const [useSmartNames, setUseSmartNames] = useState(true);
  const [isSmartConfigOpen, setIsSmartConfigOpen] = useState(false);
  const [excludeWordDraft, setExcludeWordDraft] = useState('');
  const [smartNameEnabledOverrideById, setSmartNameEnabledOverrideById] =
    useState<Record<string, boolean>>({});
  const smartConfigPopoverRef = useRef<HTMLDivElement | null>(null);
  const [confirmModalItems, setConfirmModalItems] = useState<
    Array<{
      file: StagedFile;
      suggestion: DeckRouteSuggestion;
      checked: boolean;
      useSmartName: boolean;
      customStem: string;
      manualStemEdited?: boolean;
    }> | null
  >(null);
  const renameDoneRef = useRef(false);
  const deckListRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const classOptions = useMemo(
    () => buildClassSearchOptions(workspace.tree, workspace.codeSeparator),
    [workspace.tree, workspace.codeSeparator]
  );

  const optionsById = useMemo(() => {
    const map: Record<string, ClassSearchOption> = {};
    for (const opt of classOptions) {
      map[opt.nodeId] = opt;
    }
    return map;
  }, [classOptions]);

  const suggestionsByFileId = useMemo(
    () =>
      externalSuggestionsByFileId ??
      computeDeckRouteSuggestions(
        stagedFiles,
        workspace.tree,
        workspace.codeSeparator,
        {
          rootPath: workspace.rootPath,
          baseFolderName: workspace.baseFolderName,
          smartNameConfig: workspace.smartNameConfig,
          smartNameConfigByFileId,
        }
      ),
    [
      externalSuggestionsByFileId,
      stagedFiles,
      workspace.tree,
      workspace.codeSeparator,
      workspace.rootPath,
      workspace.baseFolderName,
      workspace.smartNameConfig,
      smartNameConfigByFileId,
    ]
  );

  const activeCandidateByFileId = useMemo(() => {
    const out: Record<
      string,
      {
        candidate: DeckRouteSuggestion;
        allOptions: Array<
          | DeckRouteSuggestion
          | NonNullable<DeckRouteSuggestion['alternates']>[number]
        >;
      }
    > = {};
    for (const file of stagedFiles) {
      const sug = suggestionsByFileId[file.id];
      if (!sug) continue;
      if (dismissedNamesByFileId[file.id] === file.originalName) continue;

      const allOptions = [sug, ...(sug.alternates ?? [])];
      const chosenId = selectedAltNodeByFileId[file.id];
      const chosen =
        (chosenId ? allOptions.find((o) => o.nodeId === chosenId) : undefined) ??
        sug;
      out[file.id] = {
        candidate: {
          ...sug,
          ...chosen,
          isParentClass: chosen.isParentClass,
          isFolderOnlyMatch: chosen.isFolderOnlyMatch,
          matchedSourcePath: chosen.matchedSourcePath,
          suggestedOrig: chosen.suggestedOrig,
          suggestedNameReason: chosen.suggestedNameReason,
          cleanedOrig: chosen.nodeId === sug.nodeId ? sug.cleanedOrig : undefined,
          needsIndexFix: chosen.nodeId === sug.nodeId ? sug.needsIndexFix : false,
          detectedPrefix:
            chosen.nodeId === sug.nodeId ? sug.detectedPrefix : undefined,
        },
        allOptions,
      };
    }
    return out;
  }, [
    stagedFiles,
    suggestionsByFileId,
    dismissedNamesByFileId,
    selectedAltNodeByFileId,
  ]);

  const { suggestedClassFilterOptions, unmatchedDeckCount } = useMemo(() => {
    const countsByNodeId: Record<string, number> = {};
    let unmatched = 0;
    for (const file of stagedFiles) {
      const active = activeCandidateByFileId[file.id];
      if (active) {
        countsByNodeId[active.candidate.nodeId] =
          (countsByNodeId[active.candidate.nodeId] ?? 0) + 1;
      } else {
        unmatched += 1;
      }
    }
    const opts = classOptions
      .filter((opt) => (countsByNodeId[opt.nodeId] ?? 0) > 0)
      .map((opt) => ({
        nodeId: opt.nodeId,
        label: `${opt.code} ${opt.name}`,
        count: countsByNodeId[opt.nodeId],
      }));
    return { suggestedClassFilterOptions: opts, unmatchedDeckCount: unmatched };
  }, [stagedFiles, activeCandidateByFileId, classOptions]);

  useEffect(() => {
    if (
      suggestionFilter.startsWith('class:') &&
      !suggestedClassFilterOptions.some(
        (o) => `class:${o.nodeId}` === suggestionFilter
      )
    ) {
      setSuggestionFilter('all');
    }
  }, [suggestionFilter, suggestedClassFilterOptions]);

  const filteredFiles = useMemo(() => {
    const queryFiltered = filterStagedFiles(stagedFiles, searchQuery, optionsById);
    if (suggestionFilter === 'all') return queryFiltered;
    if (suggestionFilter === 'none') {
      return queryFiltered.filter((f) => !activeCandidateByFileId[f.id]);
    }
    if (suggestionFilter.startsWith('class:')) {
      const targetId = suggestionFilter.slice('class:'.length);
      return queryFiltered.filter(
        (f) => activeCandidateByFileId[f.id]?.candidate.nodeId === targetId
      );
    }
    return queryFiltered;
  }, [
    stagedFiles,
    searchQuery,
    optionsById,
    suggestionFilter,
    activeCandidateByFileId,
  ]);

  const deckFiles = useMemo(() => {
    if (sortKey === 'added') return filteredFiles;
    const copy = [...filteredFiles];
    copy.sort((a, b) => {
      if (sortKey === 'name') {
        return `${a.originalName}${a.ext}`.localeCompare(
          `${b.originalName}${b.ext}`,
          undefined,
          { numeric: true, sensitivity: 'base' }
        );
      }
      if (sortKey === 'type') {
        const cmp = a.ext.localeCompare(b.ext, undefined, { sensitivity: 'base' });
        return cmp !== 0
          ? cmp
          : a.originalName.localeCompare(b.originalName, undefined, {
              numeric: true,
              sensitivity: 'base',
            });
      }
      return b.sizeBytes - a.sizeBytes;
    });
    return copy;
  }, [filteredFiles, sortKey]);

  const totalDeckBytes = useMemo(
    () => stagedFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
    [stagedFiles]
  );

  const activeSelectedIds = useMemo(() => {
    const visibleIds = new Set(deckFiles.map((f) => f.id));
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (visibleIds.has(id)) next.add(id);
    }
    return next;
  }, [selectedIds, deckFiles]);

  const allVisibleSelected =
    deckFiles.length > 0 && deckFiles.every((f) => activeSelectedIds.has(f.id));

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const f of deckFiles) next.delete(f.id);
      } else {
        for (const f of deckFiles) next.add(f.id);
      }
      return next;
    });
  };

  const toggleRowSelection = (
    id: string,
    filteredIdx: number,
    shiftKey: boolean,
    additiveWithCtrl = false
  ) => {
    const lastIdx = lastClickedFileId
      ? deckFiles.findIndex((f) => f.id === lastClickedFileId)
      : -1;
    const anchorIdx =
      lastIdx >= 0
        ? lastIdx
        : activePreviewFileId
          ? deckFiles.findIndex((f) => f.id === activePreviewFileId)
          : -1;

    setSelectedIds((prev) => {
      if (shiftKey && anchorIdx >= 0 && anchorIdx < deckFiles.length) {
        const next = new Set(additiveWithCtrl ? prev : []);
        const start = Math.min(anchorIdx, filteredIdx);
        const end = Math.max(anchorIdx, filteredIdx);
        for (let i = start; i <= end; i++) {
          next.add(deckFiles[i].id);
        }
        return next;
      }
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    if (!shiftKey || anchorIdx < 0) {
      setLastClickedFileId(id);
    }
  };

  const handleRowClick = (
    file: StagedFile,
    deckIdx: number,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    deckListRef.current?.focus({ preventScroll: true });
    if (e.shiftKey) {
      e.preventDefault();
      toggleRowSelection(file.id, deckIdx, true, e.ctrlKey || e.metaKey);
      onSelectPreviewFile?.(file);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleRowSelection(file.id, deckIdx, false);
      onSelectPreviewFile?.(file);
      return;
    }
    setLastClickedFileId(file.id);
    onSelectPreviewFile?.(file);
  };

  const assignTargetIds = useMemo(() => {
    if (activeSelectedIds.size > 0) {
      return [...activeSelectedIds];
    }
    if (searchQuery.trim() !== '') {
      return deckFiles.map((f) => f.id);
    }
    return [];
  }, [activeSelectedIds, searchQuery, deckFiles]);

  useEffect(() => {
    setSmartNameEnabledOverrideById((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const aliveIds = new Set(stagedFiles.map((f) => f.id));
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const id of keys) {
        if (aliveIds.has(id)) next[id] = prev[id];
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [stagedFiles]);

  const isSmartEnabledForFile = useCallback(
    (fileId: string): boolean => smartNameEnabledOverrideById[fileId] ?? useSmartNames,
    [smartNameEnabledOverrideById, useSmartNames]
  );

  const resolveEffectiveSmartStem = useCallback(
    (file: StagedFile, cand?: DeckRouteCandidate | null): string | undefined => {
      if (!isSmartEnabledForFile(file.id)) return undefined;
      const baselineOrig = cand?.cleanedOrig ?? file.originalName;
      if (!cand?.suggestedOrig || cand.suggestedOrig === baselineOrig) {
        return undefined;
      }
      return cand.suggestedOrig;
    },
    [isSmartEnabledForFile]
  );

  const routePreviewByFileId = useMemo(() => {
    if (!virtualDraft) return {};
    const targetByFileId: Record<string, string> = {};
    const previewInputs: StagedFile[] = [];
    for (const file of deckFiles) {
      const active = activeCandidateByFileId[file.id];
      if (!active) continue;
      const sug = active.candidate;
      targetByFileId[file.id] = sug.nodeId;
      const smartStem = resolveEffectiveSmartStem(file, sug);
      previewInputs.push(
        smartStem ? { ...file, originalName: smartStem } : file
      );
    }
    return previewStagedRouteTargets(
      virtualDraft,
      workspace,
      previewInputs,
      targetByFileId,
      finalizedNamesByDir ?? {}
    );
  }, [
    virtualDraft,
    workspace,
    deckFiles,
    activeCandidateByFileId,
    finalizedNamesByDir,
    resolveEffectiveSmartStem,
  ]);

  const autoRouteEntries = useMemo(() => {
    const scope =
      activeSelectedIds.size > 0
        ? deckFiles.filter((f) => activeSelectedIds.has(f.id))
        : deckFiles;
    const list: Array<{ file: StagedFile; suggestion: DeckRouteSuggestion }> = [];
    for (const f of scope) {
      const active = activeCandidateByFileId[f.id];
      if (active) {
        list.push({ file: f, suggestion: active.candidate });
      }
    }
    return list;
  }, [activeSelectedIds, deckFiles, activeCandidateByFileId]);

  const hasAnySmartNameSuggestions = useMemo(
    () => autoRouteEntries.some((e) => Boolean(e.suggestion.suggestedOrig)),
    [autoRouteEntries]
  );

  const selectedIdsList = useMemo(
    () => [...activeSelectedIds],
    [activeSelectedIds]
  );
  const isSelectionScoped = selectedIdsList.length > 0;
  const selectionSmartOnCount = useMemo(
    () =>
      isSelectionScoped
        ? selectedIdsList.filter((id) => isSmartEnabledForFile(id)).length
        : 0,
    [isSelectionScoped, selectedIdsList, isSmartEnabledForFile]
  );
  const isToolbarSmartOn = isSelectionScoped
    ? selectionSmartOnCount > 0
    : useSmartNames;

  const baseWorkspaceSmartConfig = useMemo(
    () => normalizeSmartNameConfig(workspace.smartNameConfig),
    [workspace.smartNameConfig]
  );

  const selectedOverrideIds = useMemo(
    () =>
      isSelectionScoped
        ? selectedIdsList.filter((id) => Boolean(smartNameConfigByFileId?.[id]))
        : [],
    [isSelectionScoped, selectedIdsList, smartNameConfigByFileId]
  );

  const totalOverrideIds = useMemo(
    () => Object.keys(smartNameConfigByFileId ?? {}),
    [smartNameConfigByFileId]
  );

  const effectiveSmartConfig = useMemo(() => {
    if (!isSelectionScoped) return baseWorkspaceSmartConfig;
    const firstOverriddenId = selectedOverrideIds[0];
    const override = firstOverriddenId
      ? smartNameConfigByFileId?.[firstOverriddenId]
      : undefined;
    return override
      ? normalizeSmartNameConfig({ ...baseWorkspaceSmartConfig, ...override })
      : baseWorkspaceSmartConfig;
  }, [
    isSelectionScoped,
    selectedOverrideIds,
    smartNameConfigByFileId,
    baseWorkspaceSmartConfig,
  ]);

  const quickOmitCandidates = useMemo(() => {
    const excludedLower = new Set(
      effectiveSmartConfig.excludeWords.map((w) => w.toLowerCase())
    );
    const counts = new Map<string, { label: string; count: number }>();
    for (const entry of autoRouteEntries) {
      const stem = entry.suggestion.suggestedOrig;
      if (!stem) continue;
      const seenInFile = new Set<string>();
      for (const tok of stem.split(/[-_\s]+/)) {
        const clean = tok.trim();
        const low = clean.toLowerCase();
        if (clean.length < 2 || /^\d+$/.test(clean)) continue;
        // Skip date/period suffixes like `May26`, `FY26`, `2026`, `Q4`
        if (
          /^(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2}|(?:fy|ay)\d{2}|q[1-4]|h[12]|(?:19|20)\d{2})$/i.test(
            clean
          )
        ) {
          continue;
        }
        if (excludedLower.has(low) || seenInFile.has(low)) continue;
        seenInFile.add(low);
        const existing = counts.get(low);
        if (existing) existing.count += 1;
        else counts.set(low, { label: clean, count: 1 });
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 6)
      .map((x) => x.label);
  }, [autoRouteEntries, effectiveSmartConfig.excludeWords]);

  const updateSmartConfig = useCallback(
    (patch: Partial<SmartNameConfig>) => {
      const merged: SmartNameConfig = { ...effectiveSmartConfig, ...patch };
      if (isSelectionScoped) {
        onUpdateFileSmartNameConfigs?.(selectedIdsList, merged);
      } else {
        onUpdateSmartNameConfig?.(merged);
      }
    },
    [
      effectiveSmartConfig,
      isSelectionScoped,
      selectedIdsList,
      onUpdateFileSmartNameConfigs,
      onUpdateSmartNameConfig,
    ]
  );

  const addExcludeWords = useCallback(
    (rawInput: string) => {
      const incoming = rawInput
        .split(/[,\n]+/)
        .map((w) => w.trim())
        .filter(Boolean);
      if (incoming.length === 0) return;
      const seen = new Set(
        effectiveSmartConfig.excludeWords.map((w) => w.toLowerCase())
      );
      const merged = [...effectiveSmartConfig.excludeWords];
      for (const w of incoming) {
        const low = w.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          merged.push(w);
        }
      }
      updateSmartConfig({ excludeWords: merged });
      setExcludeWordDraft('');
    },
    [effectiveSmartConfig.excludeWords, updateSmartConfig]
  );

  const requestRouteEntries = (
    entries: Array<{ file: StagedFile; suggestion: DeckRouteSuggestion }>
  ) => {
    if (!onAutoRouteMatches || entries.length === 0) return;
    const hasUncertain = entries.some(
      (e) => e.suggestion.confidence === 'medium' || e.suggestion.confidence === 'low'
    );
    if (!hasUncertain) {
      onAutoRouteMatches(
        entries.map((e) => {
          const nextOrig = resolveEffectiveSmartStem(e.file, e.suggestion);
          return {
            fileId: e.file.id,
            targetNodeId: e.suggestion.nodeId,
            ...(nextOrig ? { nextOriginalName: nextOrig } : {}),
          };
        })
      );
      return;
    }
    const isSingle = entries.length === 1;
    setConfirmModalItems(
      entries.map((e) => {
        const smartStem = resolveEffectiveSmartStem(e.file, e.suggestion);
        const baselineOrig = e.suggestion.cleanedOrig ?? e.file.originalName;
        return {
          file: e.file,
          suggestion: e.suggestion,
          checked: isSingle ? true : e.suggestion.confidence === 'high',
          useSmartName: Boolean(smartStem),
          customStem:
            smartStem ?? e.suggestion.suggestedOrig ?? baselineOrig,
          manualStemEdited: false,
        };
      })
    );
  };

  const hasAnyRouteRules = useMemo(() => {
    const walk = (nodes: ClassNode[]): boolean =>
      nodes.some((n) => hasAutoMatchRule(n.autoMatch) || walk(n.children));
    return walk(workspace.tree);
  }, [workspace.tree]);

  const canManualReorder =
    sortKey === 'added' &&
    searchQuery.trim() === '' &&
    suggestionFilter === 'all' &&
    stagedFiles.length > 1 &&
    Boolean(onReorderFiles || onStepFileOrder);

  const startDeckRename = (file: StagedFile) => {
    if (!onRenameFile) return;
    renameDoneRef.current = false;
    setRenamingFileId(file.id);
    setRenameDraft(`${file.originalName}${file.ext}`);
  };

  const commitDeckRename = (restoreFocus = true) => {
    if (renameDoneRef.current || !renamingFileId || !onRenameFile) return;
    renameDoneRef.current = true;
    const trimmed = renameDraft.trim();
    const targetId = renamingFileId;
    setRenamingFileId(null);
    if (trimmed) {
      onRenameFile(targetId, trimmed);
    }
    if (restoreFocus) {
      deckListRef.current?.focus({ preventScroll: true });
    }
  };

  type DeckKeyEvent = {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
    preventDefault: () => void;
    stopPropagation: () => void;
  };

  const handleDeckKeyDown = (e: DeckKeyEvent): boolean => {
    if (deckFiles.length === 0 || renamingFileId) return false;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;

    if (e.key === 'F2' && onRenameFile) {
      const targetFile =
        deckFiles.find((f) => f.id === activePreviewFileId) ??
        (activeSelectedIds.size === 1
          ? deckFiles.find((f) => activeSelectedIds.has(f.id))
          : undefined);
      if (targetFile) {
        e.preventDefault();
        startDeckRename(targetFile);
        return true;
      }
      return false;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const f of deckFiles) next.add(f.id);
        return next;
      });
      return true;
    }

    if (e.key === ' ' && !(e.ctrlKey || e.metaKey) && !e.altKey) {
      if (tag === 'BUTTON' || tag === 'A') return false;
      e.preventDefault();
      const activeIdx = deckFiles.findIndex((f) => f.id === activePreviewFileId);
      const idx = activeIdx >= 0 ? activeIdx : 0;
      const targetFile = deckFiles[idx];
      if (targetFile) {
        toggleRowSelection(
          targetFile.id,
          idx,
          e.shiftKey,
          e.ctrlKey || e.metaKey
        );
        if (activeIdx < 0) {
          onSelectPreviewFile?.(targetFile);
        }
      }
      return true;
    }

    if (e.key === 'Escape') {
      if (activeSelectedIds.size > 0) {
        e.preventDefault();
        setSelectedIds(new Set());
        return true;
      }
      return false;
    }

    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (canManualReorder && activePreviewFileId && onStepFileOrder) {
        e.preventDefault();
        e.stopPropagation();
        onStepFileOrder(activePreviewFileId, e.key === 'ArrowUp' ? -1 : 1);
        requestAnimationFrame(() => {
          rowRefs.current
            .get(activePreviewFileId)
            ?.scrollIntoView({ block: 'nearest' });
        });
        return true;
      }
      return false;
    }

    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;

    e.preventDefault();
    const currentIdx = deckFiles.findIndex((f) => f.id === activePreviewFileId);
    const nextIdx =
      e.key === 'ArrowDown'
        ? currentIdx < 0
          ? 0
          : Math.min(deckFiles.length - 1, currentIdx + 1)
        : currentIdx < 0
          ? 0
          : Math.max(0, currentIdx - 1);
    const nextFile = deckFiles[nextIdx];
    if (e.shiftKey) {
      toggleRowSelection(
        nextFile.id,
        nextIdx,
        true,
        e.ctrlKey || e.metaKey
      );
    } else {
      setLastClickedFileId(nextFile.id);
    }
    onSelectPreviewFile?.(nextFile);
    requestAnimationFrame(() => {
      rowRefs.current.get(nextFile.id)?.scrollIntoView({ block: 'nearest' });
    });
    return true;
  };

  const deckKeyHandlerRef = useRef(handleDeckKeyDown);
  deckKeyHandlerRef.current = handleDeckKeyDown;

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      deckListRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [workspace.rootPath]);

  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!shouldHandleUnscopedListKey(e)) return;
      if (deckKeyHandlerRef.current(e)) {
        deckListRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, []);

  useEffect(() => {
    if (!openAltMenuFileId) return;
    const onClose = () => setOpenAltMenuFileId(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpenAltMenuFileId(null);
      }
    };
    window.addEventListener('click', onClose);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('click', onClose);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openAltMenuFileId]);

  useEffect(() => {
    if (!isSmartConfigOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        smartConfigPopoverRef.current &&
        !smartConfigPopoverRef.current.contains(e.target as Node | null)
      ) {
        setIsSmartConfigOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsSmartConfigOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isSmartConfigOpen]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950/50">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2">
        <div className="flex items-center gap-2.5">
          <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
            File Deck ({stagedFiles.length})
          </h3>
          {stagedFiles.length > 0 && (
            <span className="rounded bg-slate-800/90 px-2 py-0.5 font-mono text-[10px] text-slate-400">
              {formatBytes(totalDeckBytes)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {stagedFiles.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedIds(new Set());
                setSearchQuery('');
                setSuggestionFilter('all');
                onClearAll();
              }}
              data-keytip="FX"
              data-keytip-label="Clear Deck"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onPickFiles}
            data-keytip="FF"
            data-keytip-label="Add Files"
            className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            Add Files
          </button>
          <button
            type="button"
            onClick={onPickFolders}
            data-keytip="FO"
            data-keytip-label="Add Folder"
            className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Add Folder
          </button>
          {onImportProgress && (
            <button
              type="button"
              onClick={onImportProgress}
              title="Merge an existing Base Folder into the current Base Folder..."
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <FolderInput className="h-3.5 w-3.5 text-indigo-400" />
              Merge Base Folder
            </button>
          )}
        </div>
      </div>

      {/* Search Bar + Sort + Select All + Assign + Delete Selected */}
      {stagedFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/40 px-3 py-2">
          <button
            type="button"
            onClick={toggleSelectAllVisible}
            disabled={deckFiles.length === 0}
            data-keytip="FL"
            data-keytip-label="Select All"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40"
            title={allVisibleSelected ? 'Deselect all visible' : 'Select all visible'}
          >
            {allVisibleSelected ? (
              <CheckSquare className="h-3.5 w-3.5 text-indigo-400" />
            ) : (
              <Square className="h-3.5 w-3.5 text-slate-500" />
            )}
            <span>Select All</span>
          </button>

          <div className="relative min-w-[140px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-keytip="Q"
              data-keytip-action="focus"
              data-keytip-label="Search Deck"
              placeholder="Search deck by name or type..."
              className="w-full rounded-md border border-slate-700 bg-slate-950 py-1 pr-7 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <label className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300">
            <Filter className="h-3 w-3 text-slate-500" />
            <select
              value={suggestionFilter}
              onChange={(e) => setSuggestionFilter(e.target.value)}
              data-keytip="FG"
              data-keytip-label="Filter by Suggested Class"
              aria-label="Filter deck by suggested class"
              className="max-w-[160px] bg-transparent text-xs text-slate-200 focus:outline-none"
            >
              <option value="all" className="bg-slate-900">
                All Classes
              </option>
              <option value="none" className="bg-slate-900">
                No Suggestion ({unmatchedDeckCount})
              </option>
              {suggestedClassFilterOptions.map((opt) => (
                <option
                  key={opt.nodeId}
                  value={`class:${opt.nodeId}`}
                  className="bg-slate-900"
                >
                  {opt.label} ({opt.count})
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300">
            <ArrowUpDown className="h-3 w-3 text-slate-500" />
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as DeckSortKey)}
              data-keytip="FS"
              data-keytip-label="Sort Deck"
              aria-label="Sort file deck"
              className="bg-transparent text-xs text-slate-200 focus:outline-none"
            >
              <option value="added" className="bg-slate-900">Order</option>
              <option value="name" className="bg-slate-900">Name</option>
              <option value="type" className="bg-slate-900">Type</option>
              <option value="size" className="bg-slate-900">Size</option>
            </select>
          </label>

          {onAutoRouteMatches &&
            (hasAnySmartNameSuggestions ||
              onUpdateSmartNameConfig ||
              effectiveSmartConfig.excludeWords.length > 0 ||
              isSelectionScoped) && (
              <div ref={smartConfigPopoverRef} className="relative flex shrink-0 items-center gap-1">
                {hasAnySmartNameSuggestions && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isSelectionScoped) {
                        const targetEnabled = !isToolbarSmartOn;
                        setSmartNameEnabledOverrideById((prev) => {
                          const next = { ...prev };
                          for (const id of selectedIdsList) {
                            next[id] = targetEnabled;
                          }
                          return next;
                        });
                      } else {
                        setUseSmartNames((v) => !v);
                        setSmartNameEnabledOverrideById({});
                      }
                    }}
                    data-keytip="FN"
                    data-keytip-label="Toggle Smart File Names"
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                      isToolbarSmartOn
                        ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                        : 'border-slate-700 bg-slate-900/70 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                    title={
                      isSelectionScoped
                        ? isToolbarSmartOn
                          ? `Smart naming ON for ${selectedIdsList.length} selected file(s) — click to disable for selected files only`
                          : `Smart naming OFF for ${selectedIdsList.length} selected file(s) — click to enable for selected files only`
                        : isToolbarSmartOn
                          ? 'Smart file naming ON for all files — click to keep original filenames instead'
                          : 'Smart file naming OFF for all files — click to enable class + date Smart Names'
                    }
                  >
                    <Sparkles
                      className={`h-3 w-3 ${isToolbarSmartOn ? 'text-indigo-400' : 'text-slate-500'}`}
                    />
                    <span>
                      {isSelectionScoped
                        ? `Smart (${selectedIdsList.length}): ${isToolbarSmartOn ? 'On' : 'Off'}`
                        : `Smart Names: ${isToolbarSmartOn ? 'On' : 'Off'}`}
                    </span>
                  </button>
                )}

                {(onUpdateSmartNameConfig ||
                  (isSelectionScoped && onUpdateFileSmartNameConfigs)) && (
                  <button
                    type="button"
                    onClick={() => setIsSmartConfigOpen((o) => !o)}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                      isSmartConfigOpen ||
                      effectiveSmartConfig.excludeWords.length > 0 ||
                      selectedOverrideIds.length > 0
                        ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                        : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
                    }`}
                    title={
                      isSelectionScoped
                        ? `Customize Smart Name rules for ${selectedIdsList.length} selected file(s) only`
                        : 'Customize Smart Name rules for all files (workspace default)'
                    }
                    aria-expanded={isSmartConfigOpen}
                    aria-label="Customize Smart Name rules"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>
                      Rules
                      {isSelectionScoped
                        ? ` (${selectedIdsList.length})`
                        : effectiveSmartConfig.excludeWords.length > 0
                          ? ` (${effectiveSmartConfig.excludeWords.length})`
                          : ''}
                    </span>
                  </button>
                )}

                {isSmartConfigOpen &&
                  (onUpdateSmartNameConfig || onUpdateFileSmartNameConfigs) && (
                  <div
                    role="menu"
                    data-keytip-modal="true"
                    className="absolute top-full right-0 z-40 mt-1.5 w-80 rounded-xl border border-slate-700/90 bg-slate-950 p-3 shadow-2xl"
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
                      <div>
                        <p className="text-xs font-semibold text-slate-100">
                          Smart Name Controls
                        </p>
                        {isSelectionScoped ? (
                          <p className="mt-0.5 text-[10px] font-medium text-indigo-300">
                            Scope: {selectedIdsList.length} selected{' '}
                            {selectedIdsList.length === 1 ? 'file' : 'files'} only
                          </p>
                        ) : (
                          <p className="mt-0.5 text-[10px] text-slate-400">
                            Scope: All files (workspace default)
                            {totalOverrideIds.length > 0
                              ? ` · ${totalOverrideIds.length} custom`
                              : ''}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={isSelectionScoped && selectedOverrideIds.length === 0}
                        onClick={() => {
                          if (isSelectionScoped) {
                            onUpdateFileSmartNameConfigs?.(selectedIdsList, null);
                          } else {
                            onUpdateSmartNameConfig?.(DEFAULT_SMART_NAME_CONFIG);
                            if (totalOverrideIds.length > 0) {
                              onUpdateFileSmartNameConfigs?.(totalOverrideIds, null);
                            }
                          }
                        }}
                        className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-slate-500 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
                        title={
                          isSelectionScoped
                            ? 'Clear custom rules on selected files and revert to workspace default'
                            : 'Reset workspace rules and clear any per-file overrides'
                        }
                      >
                        {isSelectionScoped ? 'Use Default' : 'Reset'}
                      </button>
                    </div>

                    {/* Length budget */}
                    <div className="mt-2.5">
                      <div className="flex items-center justify-between text-[10px] text-slate-300">
                        <span className="font-medium">Max Name Length</span>
                        <span className="font-mono text-indigo-300">
                          {effectiveSmartConfig.maxLength > 0
                            ? `${effectiveSmartConfig.maxLength} chars`
                            : 'Unlimited'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {[
                          { label: 'Short (22)', val: 22 },
                          { label: 'Balanced (34)', val: 34 },
                          { label: 'Full (48)', val: 48 },
                          { label: 'No cap', val: 0 },
                        ].map((preset) => {
                          const active = effectiveSmartConfig.maxLength === preset.val;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => updateSmartConfig({ maxLength: preset.val })}
                              className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                                active
                                  ? 'border-indigo-500 bg-indigo-500/20 font-medium text-indigo-200'
                                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                        <input
                          type="number"
                          min={0}
                          max={120}
                          value={effectiveSmartConfig.maxLength}
                          onChange={(e) => {
                            const n = Number.parseInt(e.target.value, 10);
                            updateSmartConfig({
                              maxLength: Number.isNaN(n) ? 0 : Math.max(0, Math.min(120, n)),
                            });
                          }}
                          className="w-14 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                          title="Custom character limit (0 = unlimited)"
                        />
                      </div>
                    </div>

                    {/* Part toggles */}
                    <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11px]">
                      <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveSmartConfig.pruneUmbrellaWords}
                          onChange={(e) =>
                            updateSmartConfig({ pruneUmbrellaWords: e.target.checked })
                          }
                          className="h-3 w-3 rounded border-slate-600 bg-slate-900 text-indigo-500"
                        />
                        <span title="Auto-drop redundant category words like Bank, Finance, Tax when concrete details exist">
                          Skip broad labels
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveSmartConfig.includeParent}
                          onChange={(e) =>
                            updateSmartConfig({ includeParent: e.target.checked })
                          }
                          className="h-3 w-3 rounded border-slate-600 bg-slate-900 text-indigo-500"
                        />
                        <span>Parent prefix</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveSmartConfig.includeDetails}
                          onChange={(e) =>
                            updateSmartConfig({ includeDetails: e.target.checked })
                          }
                          className="h-3 w-3 rounded border-slate-600 bg-slate-900 text-indigo-500"
                        />
                        <span>File details</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveSmartConfig.includePeriod}
                          onChange={(e) =>
                            updateSmartConfig({ includePeriod: e.target.checked })
                          }
                          className="h-3 w-3 rounded border-slate-600 bg-slate-900 text-indigo-500"
                        />
                        <span>Date / period</span>
                      </label>
                    </div>

                    {/* Separator & max detail tokens */}
                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-[10px]">
                      <div className="flex items-center gap-1">
                        <span className="text-slate-400">Join:</span>
                        {(
                          [
                            { label: '-', val: '-' },
                            { label: '_', val: '_' },
                            { label: 'Space', val: ' ' },
                          ] as const
                        ).map((sepOpt) => (
                          <button
                            key={sepOpt.label}
                            type="button"
                            onClick={() => updateSmartConfig({ separator: sepOpt.val })}
                            className={`rounded border px-1.5 py-0.5 font-mono transition ${
                              effectiveSmartConfig.separator === sepOpt.val
                                ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                                : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {sepOpt.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-slate-400">Details:</span>
                        {[1, 2, 3, 4].map((cnt) => (
                          <button
                            key={cnt}
                            type="button"
                            onClick={() => updateSmartConfig({ maxDetails: cnt })}
                            className={`rounded border px-1.5 py-0.5 font-mono transition ${
                              effectiveSmartConfig.maxDetails === cnt
                                ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200'
                                : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {cnt}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* User omit strings */}
                    <div className="mt-2.5 border-t border-slate-800/80 pt-2">
                      <p className="text-[10px] font-medium text-slate-300">
                        Always Omit Strings
                      </p>
                      <div className="mt-1 flex gap-1">
                        <input
                          type="text"
                          value={excludeWordDraft}
                          onChange={(e) => setExcludeWordDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addExcludeWords(excludeWordDraft);
                            }
                          }}
                          placeholder="e.g. bank, ltd, india"
                          className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={!excludeWordDraft.trim()}
                          onClick={() => addExcludeWords(excludeWordDraft)}
                          className="rounded bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                        >
                          Add
                        </button>
                      </div>

                      {effectiveSmartConfig.excludeWords.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {effectiveSmartConfig.excludeWords.map((word) => (
                            <button
                              key={word}
                              type="button"
                              onClick={() =>
                                updateSmartConfig({
                                  excludeWords: effectiveSmartConfig.excludeWords.filter(
                                    (w) => w !== word
                                  ),
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] text-rose-200 hover:bg-rose-500/25"
                              title={`Stop omitting "${word}"`}
                            >
                              <span>{word}</span>
                              <X className="h-2.5 w-2.5" />
                            </button>
                          ))}
                        </div>
                      )}

                      {quickOmitCandidates.length > 0 && (
                        <div className="mt-1.5">
                          <p className="text-[9px] text-slate-500">
                            Quick-omit from current queue:
                          </p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {quickOmitCandidates.map((tok) => (
                              <button
                                key={tok}
                                type="button"
                                onClick={() => addExcludeWords(tok)}
                                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 hover:border-indigo-500/50 hover:text-indigo-200"
                                title={`Click to hide "${tok}" from Smart Names`}
                              >
                                &minus; {tok}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

          {onAutoRouteMatches && (
            <button
              type="button"
              disabled={autoRouteEntries.length === 0}
              onClick={() => requestRouteEntries(autoRouteEntries)}
              data-keytip="FR"
              data-keytip-label="Auto-Route Matched Files"
              className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition ${
                autoRouteEntries.length > 0
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  : 'cursor-not-allowed border-slate-700 bg-slate-900/60 text-slate-500 opacity-60'
              }`}
              title={
                autoRouteEntries.length > 0
                  ? `Auto-Route ${autoRouteEntries.length} matched file(s) (medium/low confidence files ask confirmation)`
                  : hasAnyRouteRules
                    ? 'No staged files match class indexes, names, or Auto-Route rules'
                    : 'No staged files match class indexes, names, or Auto-Route rules yet'
              }
            >
              <Sparkles
                className={`h-3.5 w-3.5 ${
                  autoRouteEntries.length > 0 ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              {autoRouteEntries.length > 0
                ? `Auto-Route (${autoRouteEntries.length})`
                : 'Auto-Route'}
            </button>
          )}

          <button
            type="button"
            disabled={assignTargetIds.length === 0 || workspace.tree.length === 0}
            onClick={() => setIsAssignOpen(true)}
            data-keytip="FA"
            data-keytip-label="Assign Files"
            className="shrink-0 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {assignTargetIds.length > 0 ? `Assign (${assignTargetIds.length})` : 'Assign'}
          </button>

          <button
            type="button"
            disabled={activeSelectedIds.size === 0}
            onClick={() => {
              onRemoveItems([...activeSelectedIds]);
              setSelectedIds(new Set());
            }}
            data-keytip="FD"
            data-keytip-label="Delete Selected"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete Selected
          </button>
        </div>
      )}

      {/* Dropzone & File Deck Cards */}
      <div
        ref={deckListRef}
        tabIndex={0}
        onKeyDown={handleDeckKeyDown}
        data-keyboard-region="deck-list"
        data-keytip="D"
        data-keytip-action="focus"
        data-keytip-label="Focus File Deck"
        onDragOver={(e) => {
          if (
            e.dataTransfer.types.includes(STAGED_DRAG_MIME) ||
            !e.dataTransfer.types.includes('Files')
          ) {
            return;
          }
          e.preventDefault();
          setIsDraggingOsFiles(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setIsDraggingOsFiles(false);
        }}
        onDrop={(e) => {
          if (e.dataTransfer.types.includes(STAGED_DRAG_MIME)) return;
          e.preventDefault();
          setIsDraggingOsFiles(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onDropFiles(e.dataTransfer.files);
          }
        }}
        className={`flex min-h-0 flex-1 flex-col overflow-y-auto p-3 transition-colors focus:outline-none ${
          isDraggingOsFiles
            ? 'bg-indigo-500/10 ring-2 ring-inset ring-indigo-500/50'
            : ''
        }`}
      >
        {stagedFiles.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-800 p-6 text-center">
            <Upload className="h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              Drag &amp; drop files or folders into the deck
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Click any deck file to preview it or drag files onto a class in the tree.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={onPickFiles}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Browse Files
              </button>
              <button
                type="button"
                onClick={onPickFolders}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Browse Folder
              </button>
              {onImportProgress && (
                <button
                  type="button"
                  onClick={onImportProgress}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20"
                >
                  <FolderInput className="h-3.5 w-3.5 text-indigo-400" />
                  Merge Base Folder
                </button>
              )}
            </div>
          </div>
        ) : deckFiles.length === 0 ? (
          <div className="mt-10 text-center text-xs text-slate-500">
            {searchQuery
              ? `No files match "${searchQuery}".`
              : 'No files match the selected class filter.'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {deckFiles.map((file, deckIdx) => {
              const isChecked = activeSelectedIds.has(file.id);
              const isPreviewActive = activePreviewFileId === file.id;
              const badge = getTypeBadge(file.ext);
              const parentFolder = getParentFolderName(file.sourcePath);
              const activeSugEntry = activeCandidateByFileId[file.id];
              const suggestion = activeSugEntry?.candidate;
              const alternateCount = activeSugEntry
                ? activeSugEntry.allOptions.length - 1
                : 0;
              const importedMeta = file as StagedFile &
                Partial<
                  Pick<
                    ImportedDeckFile,
                    'importReason' | 'suggestedNodeCode' | 'suggestedNodeName'
                  >
                >;
              const isDropReorderTarget = dragReorderTargetId === file.id;
              const isRowRenaming = renamingFileId === file.id;

              return (
                <div
                  key={file.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(file.id, el);
                    else rowRefs.current.delete(file.id);
                  }}
                  draggable={!isRowRenaming}
                  onClick={(e) => {
                    if (isRowRenaming) return;
                    handleRowClick(file, deckIdx, e);
                  }}
                  onDoubleClick={() => {
                    if (!isRowRenaming) onOpenFile?.(file);
                  }}
                  onDragStart={(e) => {
                    const dragIds =
                      isChecked && activeSelectedIds.size > 1
                        ? [...activeSelectedIds]
                        : [file.id];
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData(STAGED_DRAG_MIME, JSON.stringify(dragIds));
                    if (canManualReorder) {
                      e.dataTransfer.setData(STAGED_REORDER_MIME, file.id);
                    }
                  }}
                  onDragEnd={() => setDragReorderTargetId(null)}
                  onDragOver={(e) => {
                    if (
                      canManualReorder &&
                      e.dataTransfer.types.includes(STAGED_REORDER_MIME)
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (dragReorderTargetId !== file.id) {
                        setDragReorderTargetId(file.id);
                      }
                    }
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    if (dragReorderTargetId === file.id) {
                      setDragReorderTargetId(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (
                      canManualReorder &&
                      e.dataTransfer.types.includes(STAGED_REORDER_MIME)
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      const draggedId = e.dataTransfer.getData(STAGED_REORDER_MIME);
                      setDragReorderTargetId(null);
                      if (draggedId && draggedId !== file.id) {
                        onReorderFiles?.(draggedId, file.id);
                      }
                    }
                  }}
                  title={`${file.sourcePath}${onSelectPreviewFile ? '\nClick to preview · Shift+Click range · Ctrl+Click multi-select · Double-click to open' : ''}${canManualReorder ? '\nDrag row or Alt+Up/Down to reorder' : ''}`}
                  className={`group flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 transition select-none ${
                    isDropReorderTarget
                      ? 'border-t-2 border-indigo-400 bg-indigo-500/20'
                      : isPreviewActive
                        ? 'border-indigo-500 bg-indigo-500/15 ring-1 ring-indigo-500/40'
                        : isChecked
                          ? 'border-indigo-500/50 bg-indigo-500/10'
                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  {canManualReorder && (
                    <GripVertical
                      className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-600 group-hover:text-slate-400 active:cursor-grabbing"
                      aria-hidden="true"
                    />
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleRowSelection(file.id, deckIdx, e.shiftKey);
                    }}
                    className="shrink-0 text-slate-400 hover:text-indigo-300"
                    title="Select file (Shift+Click for range)"
                  >
                    {isChecked ? (
                      <CheckSquare className="h-4 w-4 text-indigo-400" />
                    ) : (
                      <Square className="h-4 w-4 text-slate-600" />
                    )}
                  </button>

                  <span
                    className={`inline-flex w-12 shrink-0 items-center justify-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${badge.className}`}
                  >
                    {badge.label}
                  </span>

                  <div className="min-w-0 flex-1">
                    {isRowRenaming ? (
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
                          commitDeckRename(!movedToOtherInput);
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitDeckRename(true);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            renameDoneRef.current = true;
                            setRenamingFileId(null);
                            deckListRef.current?.focus({ preventScroll: true });
                          }
                        }}
                        className="w-full rounded border border-indigo-500 bg-slate-950 px-2 py-0.5 text-xs text-slate-100 select-text focus:outline-none"
                      />
                    ) : (
                      <div className="flex items-center gap-1.5 truncate text-xs font-medium text-slate-100">
                        <span className="truncate">
                          {file.originalName}
                          <span className="text-slate-400">{file.ext}</span>
                        </span>
                        {isPreviewActive && (
                          <Eye
                            className="h-3 w-3 shrink-0 text-indigo-400"
                            aria-label="Previewing"
                          />
                        )}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(activeSugEntry?.candidate.matchedSourcePath || suggestion?.matchedSourcePath || parentFolder) && (
                        <p
                          className="truncate text-[10px] text-slate-500"
                          title={file.sourcePath}
                        >
                          From {activeSugEntry?.candidate.matchedSourcePath ?? suggestion?.matchedSourcePath ?? parentFolder}
                        </p>
                      )}
                      {suggestion && activeSugEntry && onAutoRouteMatches && (() => {
                        const confMeta = getConfidenceBadgeMeta(suggestion.confidence);
                        const isGuess = Boolean(
                          suggestion.isParentClass ||
                            suggestion.isFolderOnlyMatch ||
                            suggestion.confidence === 'low'
                        );
                        const smartStem = resolveEffectiveSmartStem(file, suggestion);
                        const previewName = routePreviewByFileId[file.id]?.targetFileName;
                        const isIndexFix = Boolean(suggestion.needsIndexFix);
                        const compactLabel = isIndexFix && suggestion.detectedPrefix
                          ? `Fix ${suggestion.detectedPrefix} → ${previewName ?? `${suggestion.code} ${suggestion.nodeName}`}`
                          : isGuess
                            ? `Guess: ${suggestion.code} ${suggestion.nodeName}${previewName ? ` → ${previewName}` : ''}`
                            : previewName
                              ? `→ ${previewName}`
                              : `→ ${suggestion.code} ${suggestion.nodeName}`;
                        const nameReasonLine =
                          smartStem && suggestion.suggestedNameReason
                            ? `\n${suggestion.suggestedNameReason}`
                            : '';
                        const tooltip =
                          suggestion.confidence === 'high'
                            ? `${suggestion.confidenceReason}${previewName ? ` → "${previewName}"` : ''} — click to stage${nameReasonLine}`
                            : `${confMeta.label} confidence — ${suggestion.confidenceReason}${previewName ? ` → "${previewName}"` : ''}. Click to review & route.${nameReasonLine}`;
                        const rawBaselineOrig = suggestion.cleanedOrig ?? file.originalName;
                        const isAltOpen = openAltMenuFileId === file.id;
                        const hasAltSmartOption = Boolean(
                          suggestion.suggestedOrig &&
                            suggestion.suggestedOrig !== rawBaselineOrig &&
                            (useSmartNames ||
                              smartNameEnabledOverrideById[file.id] !== undefined)
                        );
                        return (
                          <div className="relative inline-flex max-w-full flex-wrap items-center gap-1">
                            <div
                              className={`inline-flex max-w-full items-center rounded font-mono text-[10px] ${confMeta.pillClass}`}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenAltMenuFileId(null);
                                  requestRouteEntries([{ file, suggestion }]);
                                }}
                                className="inline-flex min-w-0 items-center gap-1 rounded-l px-1.5 py-0.2 transition"
                                title={tooltip}
                              >
                                <Sparkles className="h-2.5 w-2.5 shrink-0" />
                                <span className="truncate">{compactLabel}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenAltMenuFileId(null);
                                  setDismissedNamesByFileId((prev) => ({
                                    ...prev,
                                    [file.id]: file.originalName,
                                  }));
                                }}
                                className="shrink-0 rounded-r px-1 py-0.5 opacity-60 transition hover:bg-black/20 hover:opacity-100"
                                title="Dismiss suggestion for this file"
                                aria-label="Dismiss suggestion"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>

                            {hasAltSmartOption && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !isSmartEnabledForFile(file.id);
                                  setSmartNameEnabledOverrideById((prev) => ({
                                    ...prev,
                                    [file.id]: nextVal,
                                  }));
                                }}
                                className={`shrink-0 rounded border px-1.5 py-0.2 font-mono text-[9px] transition ${
                                  smartStem
                                    ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                                }`}
                                title={
                                  smartStem
                                    ? `${suggestion.suggestedNameReason ?? 'Smart name enabled'} — click to keep original name "${rawBaselineOrig}"`
                                    : `Keeping original name "${rawBaselineOrig}" — click to use smart name "${suggestion.suggestedOrig}"`
                                }
                              >
                                {smartStem ? 'Smart Name' : 'Raw Name'}
                              </button>
                            )}

                            {alternateCount > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenAltMenuFileId((cur) =>
                                    cur === file.id ? null : file.id
                                  );
                                }}
                                className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1 py-0.2 font-mono text-[9px] text-slate-300 hover:border-indigo-500/50 hover:text-indigo-200"
                                title="Multiple close folder matches — click to switch"
                              >
                                +{alternateCount}
                              </button>
                            )}

                            {isAltOpen && (
                              <div
                                role="menu"
                                onClick={(e) => e.stopPropagation()}
                                className="absolute top-full left-0 z-40 mt-1 w-64 rounded-lg border border-slate-700 bg-slate-900 p-1 text-[11px] text-slate-200 shadow-2xl"
                              >
                                <div className="px-2 py-1 text-[9px] font-semibold tracking-wider text-slate-400 uppercase">
                                  Matching Folders
                                </div>
                                {activeSugEntry.allOptions.map((opt) => {
                                  const isActiveOpt = opt.nodeId === suggestion.nodeId;
                                  return (
                                    <button
                                      key={opt.nodeId}
                                      type="button"
                                      onClick={() => {
                                        setSelectedAltNodeByFileId((prev) => ({
                                          ...prev,
                                          [file.id]: opt.nodeId,
                                        }));
                                        setOpenAltMenuFileId(null);
                                      }}
                                      className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left transition ${
                                        isActiveOpt
                                          ? 'bg-indigo-600/25 text-indigo-100'
                                          : 'hover:bg-slate-800'
                                      }`}
                                    >
                                      <span className="truncate font-mono text-[10px]">
                                        {opt.code} {opt.nodeName}
                                      </span>
                                      <span className="shrink-0 font-mono text-[9px] text-slate-400">
                                        {opt.matchedBy.join(', ')}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      {importedMeta.suggestedNodeCode &&
                        !suggestion &&
                        (() => {
                          const targetOption = file.targetNodeId
                            ? optionsById[file.targetNodeId]
                            : undefined;
                          const label = `${importedMeta.suggestedNodeCode}${
                            importedMeta.suggestedNodeName
                              ? ` ${importedMeta.suggestedNodeName}`
                              : ''
                          }`;
                          return targetOption ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onBulkAssignTarget([file.id], targetOption.nodeId);
                              }}
                              className="inline-flex max-w-full items-center gap-1 truncate rounded bg-indigo-500/15 px-1.5 py-0.2 font-mono text-[10px] text-indigo-300 ring-1 ring-indigo-500/30 transition hover:bg-indigo-500/25"
                              title={`Imported suggestion — click to assign to "${label}"`}
                            >
                              <span className="truncate">Suggested: {label}</span>
                            </button>
                          ) : (
                            <span
                              className="inline-flex max-w-full items-center gap-1 truncate rounded bg-indigo-500/15 px-1.5 py-0.2 font-mono text-[10px] text-indigo-300 ring-1 ring-indigo-500/30"
                              title={`Imported suggestion: ${label}`}
                            >
                              Suggested: {label}
                            </span>
                          );
                        })()}
                    </div>
                  </div>

                  {canManualReorder && onStepFileOrder && (
                    <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        disabled={deckIdx === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onStepFileOrder(file.id, -1);
                        }}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                        title="Move up (Alt+Up)"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={deckIdx === deckFiles.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          onStepFileOrder(file.id, 1);
                        }}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-25"
                        title="Move down (Alt+Down)"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  {suggestion && onAutoRouteMatches && (() => {
                    const confMeta = getConfidenceBadgeMeta(suggestion.confidence);
                    const rightTitle =
                      suggestion.confidence === 'high'
                        ? `High confidence — ${suggestion.confidenceReason}. Click to stage into ${suggestion.code} ${suggestion.nodeName}.`
                        : `${confMeta.label} confidence — ${suggestion.confidenceReason}. Click to review & route.`;
                    return (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenAltMenuFileId(null);
                          requestRouteEntries([{ file, suggestion }]);
                        }}
                        className={`inline-flex max-w-[165px] shrink-0 items-center gap-1.5 truncate rounded-full px-2 py-0.5 font-mono text-[10px] font-medium transition ${confMeta.pillClass}`}
                        title={rightTitle}
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${confMeta.dotClass}`}
                        />
                        <span className="truncate">
                          {suggestion.code} {suggestion.nodeName}
                        </span>
                      </button>
                    );
                  })()}

                  <span className="hidden shrink-0 font-mono text-[11px] text-slate-300 sm:inline">
                    {formatBytes(file.sizeBytes)}
                  </span>

                  <span className="hidden w-24 shrink-0 text-right font-mono text-[10px] text-slate-500 md:inline">
                    {formatDeckDate(file.mtimeMs)}
                  </span>

                  {onRenameFile && !isRowRenaming && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startDeckRename(file);
                      }}
                      className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-indigo-300"
                      title="Rename in deck (F2)"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedIds((prev) => {
                        if (!prev.has(file.id)) return prev;
                        const next = new Set(prev);
                        next.delete(file.id);
                        return next;
                      });
                      onRemoveItems([file.id]);
                    }}
                    className="shrink-0 rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                    title="Remove from deck"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <AssignTreeModal
        isOpen={isAssignOpen}
        tree={workspace.tree}
        separator={workspace.codeSeparator}
        fileCount={assignTargetIds.length}
        onAssign={(nodeId) => {
          onBulkAssignTarget(assignTargetIds, nodeId);
        }}
        onClose={() => setIsAssignOpen(false)}
      />

      {confirmModalItems && (
        <AutoRouteConfirmModal
          workspace={workspace}
          virtualDraft={virtualDraft}
          finalizedNamesByDir={finalizedNamesByDir}
          items={confirmModalItems}
          onToggle={(fileId) =>
            setConfirmModalItems((prev) =>
              prev
                ? prev.map((it) =>
                    it.file.id === fileId ? { ...it, checked: !it.checked } : it
                  )
                : null
            )
          }
          onSelectOption={(fileId, opt) =>
            setConfirmModalItems((prev) =>
              prev
                ? prev.map((it) => {
                    if (it.file.id !== fileId) return it;
                    const optBaselineOrig = opt.cleanedOrig ?? it.file.originalName;
                    const autoStem =
                      !it.manualStemEdited && opt.suggestedOrig
                        ? opt.suggestedOrig
                        : !it.manualStemEdited
                          ? optBaselineOrig
                          : it.customStem;
                    const nextUseSmart = it.manualStemEdited
                      ? it.useSmartName
                      : Boolean(opt.suggestedOrig && opt.suggestedOrig !== optBaselineOrig);
                    return {
                      ...it,
                      checked: true,
                      useSmartName: nextUseSmart,
                      customStem: autoStem,
                      suggestion: {
                        ...it.suggestion,
                        ...opt,
                        cleanedOrig: opt.cleanedOrig,
                        suggestedOrig: opt.suggestedOrig,
                        suggestedNameReason: opt.suggestedNameReason,
                        topOptions: it.suggestion.topOptions,
                        needsIndexFix:
                          opt.matchKind === 'index' || opt.matchKind === 'both'
                            ? it.suggestion.needsIndexFix
                            : false,
                        detectedPrefix:
                          opt.matchKind === 'index' || opt.matchKind === 'both'
                            ? it.suggestion.detectedPrefix
                            : undefined,
                      },
                    };
                  })
                : null
            )
          }
          onToggleSmartName={(fileId) =>
            setConfirmModalItems((prev) =>
              prev
                ? prev.map((it) =>
                    it.file.id === fileId
                      ? { ...it, useSmartName: !it.useSmartName }
                      : it
                  )
                : null
            )
          }
          onChangeCustomStem={(fileId, nextStem) =>
            setConfirmModalItems((prev) =>
              prev
                ? prev.map((it) =>
                    it.file.id === fileId
                      ? {
                          ...it,
                          useSmartName: true,
                          customStem: nextStem,
                          manualStemEdited: true,
                        }
                      : it
                  )
                : null
            )
          }
          onSelectHighOnly={() =>
            setConfirmModalItems((prev) =>
              prev
                ? prev.map((it) => ({
                    ...it,
                    checked: it.suggestion.confidence === 'high',
                  }))
                : null
            )
          }
          onSelectAll={() =>
            setConfirmModalItems((prev) =>
              prev ? prev.map((it) => ({ ...it, checked: true })) : null
            )
          }
          onDeselectAll={() =>
            setConfirmModalItems((prev) =>
              prev ? prev.map((it) => ({ ...it, checked: false })) : null
            )
          }
          onConfirm={() => {
            const approved = confirmModalItems
              .filter((it) => it.checked)
              .map((it) => {
                const chosenOrig =
                  it.useSmartName && it.customStem.trim()
                    ? it.customStem.trim()
                    : undefined;
                return {
                  fileId: it.file.id,
                  targetNodeId: it.suggestion.nodeId,
                  ...(chosenOrig && chosenOrig !== it.file.originalName
                    ? { nextOriginalName: chosenOrig }
                    : {}),
                };
              });
            setConfirmModalItems(null);
            if (approved.length > 0 && onAutoRouteMatches) {
              onAutoRouteMatches(approved);
            }
          }}
          onClose={() => setConfirmModalItems(null)}
        />
      )}
    </div>
  );
}

interface AutoRouteConfirmModalProps {
  workspace: WorkspaceConfig;
  virtualDraft?: VirtualDraftState;
  finalizedNamesByDir?: Record<string, string[]>;
  items: Array<{
    file: StagedFile;
    suggestion: DeckRouteSuggestion;
    checked: boolean;
    useSmartName: boolean;
    customStem: string;
    manualStemEdited?: boolean;
  }>;
  onToggle: (fileId: string) => void;
  onSelectOption: (fileId: string, option: DeckRouteCandidate) => void;
  onToggleSmartName: (fileId: string) => void;
  onChangeCustomStem: (fileId: string, stem: string) => void;
  onSelectHighOnly: () => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onConfirm: () => void;
  onClose: () => void;
}

function AutoRouteConfirmModal({
  workspace,
  virtualDraft,
  finalizedNamesByDir,
  items,
  onToggle,
  onSelectOption,
  onToggleSmartName,
  onChangeCustomStem,
  onSelectHighOnly,
  onSelectAll,
  onDeselectAll,
  onConfirm,
  onClose,
}: AutoRouteConfirmModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const previewByFileId = useMemo(() => {
    const draftBase = virtualDraft ?? { syncedClassDirs: {}, dirs: [], files: [] };
    const targets: Record<string, string> = {};
    const stagedList = items.map((it) => {
      targets[it.file.id] = it.suggestion.nodeId;
      const effOrig =
        it.useSmartName && it.customStem.trim()
          ? it.customStem.trim()
          : it.file.originalName;
      return effOrig !== it.file.originalName
        ? { ...it.file, originalName: effOrig }
        : it.file;
    });
    return previewStagedRouteTargets(
      draftBase,
      workspace,
      stagedList,
      targets,
      finalizedNamesByDir ?? {}
    );
  }, [items, workspace, virtualDraft, finalizedNamesByDir]);

  const checkedCount = items.filter((it) => it.checked).length;
  const highCount = items.filter((it) => it.suggestion.confidence === 'high').length;
  const medCount = items.filter((it) => it.suggestion.confidence === 'medium').length;
  const lowCount = items.filter((it) => it.suggestion.confidence === 'low').length;

  return (
    <div
      data-keytip-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Confirm Auto-Route Suggestions
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Medium and low confidence matches need your review before staging.
                <span className="ml-2 font-mono text-[10px] text-slate-300">
                  {highCount > 0 ? `${highCount} High` : ''}
                  {medCount > 0 ? `${highCount > 0 ? ' · ' : ''}${medCount} Medium` : ''}
                  {lowCount > 0 ? `${highCount + medCount > 0 ? ' · ' : ''}${lowCount} Low` : ''}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {items.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-4 py-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              {highCount > 0 && (
                <button
                  type="button"
                  onClick={onSelectHighOnly}
                  className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-emerald-200 hover:bg-emerald-500/20"
                >
                  High Only ({highCount})
                </button>
              )}
              <button
                type="button"
                onClick={onSelectAll}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200 hover:bg-slate-800"
              >
                Select All ({items.length})
              </button>
              <button
                type="button"
                onClick={onDeselectAll}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                Deselect All
              </button>
            </div>
            <span className="text-slate-400">
              {checkedCount} of {items.length} selected
            </span>
          </div>
        )}

        <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
          {items.map(({ file, suggestion, checked, useSmartName, customStem }) => {
            const confMeta = getConfidenceBadgeMeta(suggestion.confidence);
            const parentDir = getParentFolderName(file.sourcePath);
            const topOptions =
              suggestion.topOptions && suggestion.topOptions.length > 0
                ? suggestion.topOptions.slice(0, 3)
                : [suggestion];
            const previewTarget = previewByFileId[file.id];
            return (
              <div
                key={file.id}
                onClick={() => onToggle(file.id)}
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition ${
                  checked
                    ? 'border-indigo-500/40 bg-indigo-500/10'
                    : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => onToggle(file.id)}
                  className="mt-1 h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-medium text-slate-100">
                      {file.originalName}
                      <span className="text-slate-400">{file.ext}</span>
                    </span>
                    {(suggestion.matchedSourcePath || parentDir) && (
                      <span
                        className="text-[10px] text-slate-500"
                        title={file.sourcePath}
                      >
                        From {suggestion.matchedSourcePath ?? parentDir}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {suggestion.confidenceReason}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {topOptions.map((opt, idx) => {
                      const optMeta = getConfidenceBadgeMeta(opt.confidence);
                      const isChosen = opt.nodeId === suggestion.nodeId;
                      return (
                        <button
                          key={opt.nodeId}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectOption(file.id, opt);
                          }}
                          title={`${optMeta.label} confidence — ${opt.confidenceReason}`}
                          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[10px] transition ${
                            isChosen
                              ? `${optMeta.pillClass} ring-1 ring-white/40`
                              : 'border border-slate-700 bg-slate-900/80 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                          }`}
                        >
                          <span className="text-[9px] opacity-65">#{idx + 1}</span>
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${optMeta.dotClass}`}
                          />
                          <span>
                            {opt.code} {opt.nodeName}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-slate-800/90 bg-slate-950/75 px-2 py-1.5"
                  >
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] font-medium text-indigo-300">
                      <input
                        type="checkbox"
                        checked={useSmartName}
                        onChange={() => onToggleSmartName(file.id)}
                        className="h-3 w-3 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                      />
                      <span>Smart Name</span>
                    </label>
                    <input
                      type="text"
                      value={
                        useSmartName
                          ? customStem
                          : (suggestion.cleanedOrig ?? file.originalName)
                      }
                      disabled={!useSmartName}
                      onChange={(e) => onChangeCustomStem(file.id, e.target.value)}
                      placeholder={suggestion.cleanedOrig ?? file.originalName}
                      className="min-w-[140px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-100 focus:border-indigo-500 focus:outline-none disabled:border-slate-800 disabled:text-slate-500"
                      title={suggestion.suggestedNameReason ?? 'Allocated filename stem'}
                    />
                    {previewTarget && (
                      <span
                        className="max-w-[260px] truncate font-mono text-[10px] text-emerald-300"
                        title={`Allocated file: ${previewTarget.targetRelDir}/${previewTarget.targetFileName}`}
                      >
                        &rarr; {previewTarget.targetFileName}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span
                    className={`rounded px-1.5 py-0.2 font-mono text-[9px] font-semibold ${confMeta.badgeClass}`}
                  >
                    {confMeta.label}
                  </span>
                  <span className="font-mono text-[10px] text-slate-200">
                    {suggestion.code} {suggestion.nodeName}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-900/60 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={checkedCount === 0}
            onClick={onConfirm}
            className="rounded-md bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Route Selected ({checkedCount})
          </button>
        </div>
      </div>
    </div>
  );
}
