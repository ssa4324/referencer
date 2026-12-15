import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderInput,
  GitMerge,
  Inbox,
  Layers,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildTreeFolderIndex,
  createDefaultWorkspace,
  findNode,
  flattenTree,
  getNextChildIndex,
} from '../../core/hierarchy';
import {
  applyImportMergePlan,
  buildImportMergePlan,
  detectImportProgress,
  parseIndexedFolderName,
  type ApplyImportMergeResult,
  type ClassConflictResolution,
  type DeckFileReason,
  type DetectedClassNode,
  type DetectedReferencedFile,
  type FileConflictResolution,
  type FinalizedEntriesByDir,
  type ImportAppliedSummary,
  type ImportDetectMode,
  type ImportIssue,
  type ImportTreePreviewNode,
  type PreviewNodeStatus,
  type ScannedImportTree,
  type SeparatorMismatchResolution,
} from '../../core/importDetect';
import { sanitizeWindowsName } from '../../core/pattern';
import { renderBlocks } from '../../core/schema';
import type {
  BaseFolderProfileSummary,
  VirtualDraftState,
  WorkspaceConfig,
} from '../../core/types';
import { createEmptyVirtualDraft } from '../../core/virtualDraft';
import { formatBytes } from './FilePreviewPanel';

type ReviewTab = 'structure' | 'deck' | 'conflicts';
type IndexPromptKind = 'none' | 'class-index';

export type ImportModalLaunchMode = 'auto' | 'single-branch' | 'org-root';
export type ImportBaseTargetMode = 'current' | 'new-base';

export interface ImportProgressModalProps {
  isOpen: boolean;
  scanned: ScannedImportTree | null;
  workspace: WorkspaceConfig;
  virtualDraft: VirtualDraftState;
  finalizedEntriesByDir: FinalizedEntriesByDir;
  existingDeckPaths?: string[];
  initialMode?: ImportModalLaunchMode;
  initialBaseTarget?: ImportBaseTargetMode;
  allowNewBaseTarget?: boolean;
  onCancel: () => void;
  onConfirm: (
    result: ApplyImportMergeResult,
    createNewBaseFolderName?: string
  ) => void;
}

const PREVIEW_STATUS_STYLES: Record<
  PreviewNodeStatus,
  { label: string; badgeClass: string }
> = {
  existing: {
    label: 'Existing',
    badgeClass: 'border-slate-700 bg-slate-800/80 text-slate-400',
  },
  new: {
    label: 'New',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  merge: {
    label: 'Merge',
    badgeClass: 'border-indigo-500/35 bg-indigo-500/15 text-indigo-300',
  },
  conflict: {
    label: 'Conflict',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
};

const DECK_REASON_STYLES: Record<
  DeckFileReason,
  { label: string; badgeClass: string }
> = {
  'non-leaf-folder': {
    label: 'Non-leaf folder',
    badgeClass: 'border-slate-700 bg-slate-800 text-slate-300',
  },
  'untrusted-subfolder': {
    label: 'Untrusted subtree',
    badgeClass: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
  },
  'mixed-separator': {
    label: 'Mixed separator',
    badgeClass: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
  },
  'date-like-prefix': {
    label: 'Date-like prefix',
    badgeClass: 'border-cyan-500/35 bg-cyan-500/15 text-cyan-300',
  },
  'unindexed-name': {
    label: 'Unindexed name',
    badgeClass: 'border-slate-700 bg-slate-800/90 text-slate-300',
  },
  misplaced: {
    label: 'Misplaced',
    badgeClass: 'border-indigo-500/35 bg-indigo-500/15 text-indigo-300',
  },
  'demoted-by-user': {
    label: 'Demoted',
    badgeClass: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
  },
};

function countPreviewStatuses(nodes: ImportTreePreviewNode[]): {
  newCount: number;
  mergeCount: number;
  conflictCount: number;
} {
  let newCount = 0;
  let mergeCount = 0;
  let conflictCount = 0;
  const walk = (list: ImportTreePreviewNode[]) => {
    for (const node of list) {
      if (node.status === 'new') newCount += 1;
      else if (node.status === 'merge') mergeCount += 1;
      else if (node.status === 'conflict') conflictCount += 1;
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return { newCount, mergeCount, conflictCount };
}

function findFirstLeafCode(
  nodes: DetectedClassNode[],
  fallbackSep: string
): string {
  const walk = (list: DetectedClassNode[], parts: string[]): string | null => {
    for (const n of list) {
      const next = [...parts, String(n.index)];
      if (n.children.length === 0) return next.join(fallbackSep);
      const deeper = walk(n.children, next);
      if (deeper) return deeper;
    }
    return null;
  };
  return walk(nodes, []) ?? `4${fallbackSep}1${fallbackSep}1`;
}

function makeUniqueImportSchemaId(workspace: WorkspaceConfig): string {
  const used = new Set(workspace.schemas.map((s) => s.id));
  if (!used.has('schema-imported')) return 'schema-imported';
  let idx = 2;
  while (used.has(`schema-imported-${idx}`)) idx += 1;
  return `schema-imported-${idx}`;
}

function buildUniqueBaseProfileName(
  desiredRaw: string,
  profiles?: BaseFolderProfileSummary[]
): string {
  let base = sanitizeWindowsName(desiredRaw, 'Imported_Vault');
  if (base.toLowerCase() === '.referencer') {
    base = '.referencer_Vault';
  }
  const taken = new Set(
    (profiles ?? [])
      .map((p) => p.baseFolderName?.trim().toLowerCase() ?? '')
      .filter(Boolean)
  );
  if (!taken.has(base.toLowerCase())) return base;
  let suffix = 2;
  while (taken.has(`${base} (${suffix})`.toLowerCase())) {
    suffix += 1;
  }
  return `${base} (${suffix})`;
}

function validateNewBaseProfileName(
  raw: string,
  profiles?: BaseFolderProfileSummary[]
): { safeName: string | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { safeName: null, error: 'Please enter a Base Folder name.' };
  }
  if (trimmed.toLowerCase() === '.referencer') {
    return { safeName: null, error: '".referencer" is reserved for Referencer metadata.' };
  }
  const sentinel = '__REF_INVALID_BASE__';
  const safeName =
    trimmed === sentinel ? sentinel : sanitizeWindowsName(trimmed, sentinel);
  if (!safeName || (safeName === sentinel && trimmed !== sentinel)) {
    return { safeName: null, error: 'Please enter a valid Base Folder name.' };
  }
  if (safeName.toLowerCase() === '.referencer') {
    return { safeName: null, error: '".referencer" is reserved for Referencer metadata.' };
  }
  const collision = (profiles ?? []).some(
    (p) => (p.baseFolderName?.trim().toLowerCase() ?? '') === safeName.toLowerCase()
  );
  if (collision) {
    return {
      safeName,
      error: `Base folder "${safeName}" already exists in this workspace.`,
    };
  }
  return { safeName, error: null };
}

export function ImportProgressModal({
  isOpen,
  scanned,
  workspace,
  virtualDraft,
  finalizedEntriesByDir,
  existingDeckPaths = [],
  initialMode = 'org-root',
  initialBaseTarget = 'current',
  allowNewBaseTarget = true,
  onCancel,
  onConfirm,
}: ImportProgressModalProps) {
  const rootSupportsSingleBranch = Boolean(
    scanned && parseIndexedFolderName(scanned.root.name)
  );

  const [activeTab, setActiveTab] = useState<ReviewTab>('structure');
  const [modeOverride, setModeOverride] = useState<ImportDetectMode | undefined>(() =>
    initialMode === 'single-branch' || initialMode === 'org-root'
      ? initialMode
      : undefined
  );
  const [baseTargetMode, setBaseTargetMode] = useState<ImportBaseTargetMode>(() =>
    initialBaseTarget === 'new-base' && initialMode !== 'single-branch' && allowNewBaseTarget
      ? 'new-base'
      : 'current'
  );
  const [newBaseNameDraft, setNewBaseNameDraft] = useState(() =>
    buildUniqueBaseProfileName(
      scanned?.root.name ?? 'Imported_Vault',
      workspace.baseProfiles
    )
  );
  const [rootIndexOverrideStr, setRootIndexOverrideStr] = useState('');
  const [targetParentId, setTargetParentId] = useState<string | null>(null);
  const [classIndexPromptStr, setClassIndexPromptStr] = useState(() =>
    String(getNextChildIndex(workspace.tree))
  );
  const [classIndexUserEdited, setClassIndexUserEdited] = useState(false);
  const [promptKind, setPromptKind] = useState<IndexPromptKind>(() => {
    if (!scanned) return 'none';
    const effectiveInitMode: ImportDetectMode =
      initialMode === 'single-branch' || initialMode === 'org-root'
        ? initialMode
        : parseIndexedFolderName(scanned.root.name)
          ? 'single-branch'
          : 'org-root';
    if (effectiveInitMode === 'single-branch') {
      return parseIndexedFolderName(scanned.root.name) ? 'none' : 'class-index';
    }
    return 'none';
  });
  const [attachInferredSchema, setAttachInferredSchema] = useState(true);
  const [demotedNodeIds, setDemotedNodeIds] = useState<Set<string>>(() => new Set());
  const [demotedFileIds, setDemotedFileIds] = useState<Set<string>>(() => new Set());
  const [promotedFileIds, setPromotedFileIds] = useState<Set<string>>(() => new Set());
  const [classResolutions, setClassResolutions] = useState<
    Record<string, ClassConflictResolution>
  >({});
  const [fileResolutions, setFileResolutions] = useState<
    Record<string, FileConflictResolution>
  >({});
  const [separatorResolution, setSeparatorResolution] =
    useState<SeparatorMismatchResolution>('convert');
  const [collapsedPreviewIds, setCollapsedPreviewIds] = useState<Set<string>>(
    () => new Set()
  );
  const [expandedFileNodes, setExpandedFileNodes] = useState<Set<string>>(
    () => new Set()
  );
  const [visibleDeckLimit, setVisibleDeckLimit] = useState(100);

  const effectiveTargetBaseMode: ImportBaseTargetMode =
    allowNewBaseTarget &&
    baseTargetMode === 'new-base' &&
    (modeOverride ?? (rootSupportsSingleBranch ? 'single-branch' : 'org-root')) ===
      'org-root'
      ? 'new-base'
      : 'current';

  const planTargetWorkspace = useMemo<WorkspaceConfig>(() => {
    if (effectiveTargetBaseMode === 'new-base') {
      const baseDefaults = createDefaultWorkspace(workspace.rootPath);
      return {
        ...baseDefaults,
        baseFolderName:
          newBaseNameDraft.trim() || scanned?.root.name || 'Imported_Vault',
      };
    }
    return workspace;
  }, [effectiveTargetBaseMode, workspace, newBaseNameDraft, scanned?.root.name]);

  const planTargetDraft = useMemo<VirtualDraftState>(
    () =>
      effectiveTargetBaseMode === 'new-base'
        ? createEmptyVirtualDraft()
        : virtualDraft,
    [effectiveTargetBaseMode, virtualDraft]
  );

  const planFinalizedEntries = useMemo<FinalizedEntriesByDir>(
    () => (effectiveTargetBaseMode === 'new-base' ? {} : finalizedEntriesByDir),
    [effectiveTargetBaseMode, finalizedEntriesByDir]
  );

  const planExistingDeckPaths = useMemo(
    () => (effectiveTargetBaseMode === 'new-base' ? [] : existingDeckPaths),
    [effectiveTargetBaseMode, existingDeckPaths]
  );

  const importSchemaId = useMemo(
    () => makeUniqueImportSchemaId(planTargetWorkspace),
    [planTargetWorkspace]
  );

  const effectiveTargetParentId =
    effectiveTargetBaseMode === 'new-base' ? null : targetParentId;

  const destinationSiblingIndices = useMemo(() => {
    const siblings =
      effectiveTargetParentId === null
        ? planTargetWorkspace.tree
        : findNode(planTargetWorkspace.tree, effectiveTargetParentId)?.children ?? [];
    return siblings.map((n) => n.index);
  }, [planTargetWorkspace.tree, effectiveTargetParentId]);

  const suggestedNextClassIndex = useMemo(() => {
    if (destinationSiblingIndices.length === 0) return 1;
    return Math.max(...destinationSiblingIndices) + 1;
  }, [destinationSiblingIndices]);

  useEffect(() => {
    if (!classIndexUserEdited && promptKind === 'class-index') {
      setClassIndexPromptStr(String(suggestedNextClassIndex));
    }
  }, [classIndexUserEdited, promptKind, suggestedNextClassIndex]);

  useEffect(() => {
    setClassResolutions({});
    setFileResolutions({});
  }, [
    effectiveTargetParentId,
    modeOverride,
    rootIndexOverrideStr,
    effectiveTargetBaseMode,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onCancel]);

  const activeModeGuess: ImportDetectMode =
    modeOverride ?? (rootSupportsSingleBranch ? 'single-branch' : 'org-root');

  const parsedRootOverride = useMemo(() => {
    if (activeModeGuess !== 'single-branch') return undefined;
    const trimmed = rootIndexOverrideStr.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }, [activeModeGuess, rootIndexOverrideStr]);

  const baselineDetection = useMemo(() => {
    if (!scanned) return null;
    return detectImportProgress(scanned, {
      modeOverride,
      rootIndexOverride: parsedRootOverride,
      schemaId: importSchemaId,
    });
  }, [
    scanned,
    modeOverride,
    parsedRootOverride,
    importSchemaId,
  ]);

  const baselineNodeById = useMemo(() => {
    const map = new Map<string, DetectedClassNode>();
    if (!baselineDetection) return map;
    for (const n of baselineDetection.flatNodes) map.set(n.id, n);
    return map;
  }, [baselineDetection]);

  const detection = useMemo(() => {
    if (!scanned) return null;
    if (
      effectiveTargetParentId === null &&
      demotedNodeIds.size === 0 &&
      demotedFileIds.size === 0 &&
      promotedFileIds.size === 0
    ) {
      return baselineDetection;
    }
    return detectImportProgress(scanned, {
      rootIndexOverride: parsedRootOverride,
      targetParentId: effectiveTargetParentId,
      demotedNodeIds,
      demotedFileIds,
      promotedFileIds,
      schemaId: importSchemaId,
      modeOverride,
    });
  }, [
    scanned,
    baselineDetection,
    parsedRootOverride,
    effectiveTargetParentId,
    demotedNodeIds,
    demotedFileIds,
    promotedFileIds,
    importSchemaId,
    modeOverride,
  ]);

  const plan = useMemo(() => {
    if (!detection) return null;
    return buildImportMergePlan(
      detection,
      planTargetWorkspace,
      planTargetDraft,
      planFinalizedEntries,
      {
        targetParentId: effectiveTargetParentId,
        attachInferredSchema,
        separatorResolution,
        resolutions: {
          classResolutions,
          fileResolutions,
          separatorResolution,
        },
      }
    );
  }, [
    detection,
    planTargetWorkspace,
    planTargetDraft,
    planFinalizedEntries,
    effectiveTargetParentId,
    attachInferredSchema,
    separatorResolution,
    classResolutions,
    fileResolutions,
  ]);

  const parentOptions = useMemo(
    () => flattenTree(planTargetWorkspace.tree, planTargetWorkspace.codeSeparator),
    [planTargetWorkspace.tree, planTargetWorkspace.codeSeparator]
  );

  const folderEntryByNodeId = useMemo(
    () => new Map(buildTreeFolderIndex(planTargetWorkspace).map((e) => [e.node.id, e])),
    [planTargetWorkspace]
  );

  const referencedByNodeId = useMemo(() => {
    const map = new Map<string, DetectedReferencedFile[]>();
    if (!detection) return map;
    for (const rf of detection.referencedFiles) {
      const bucket = map.get(rf.nodeId);
      if (bucket) bucket.push(rf);
      else map.set(rf.nodeId, [rf]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.seq - b.seq || a.name.localeCompare(b.name));
    }
    return map;
  }, [detection]);

  const previewCounts = useMemo(
    () => (plan ? countPreviewStatuses(plan.treePreview) : { newCount: 0, mergeCount: 0, conflictCount: 0 }),
    [plan]
  );

  const newBaseNameCheck = useMemo(
    () =>
      effectiveTargetBaseMode === 'new-base'
        ? validateNewBaseProfileName(newBaseNameDraft, workspace.baseProfiles)
        : { safeName: null, error: null },
    [effectiveTargetBaseMode, newBaseNameDraft, workspace.baseProfiles]
  );

  if (!isOpen || !scanned || !detection || !plan) return null;

  const effectiveSep =
    plan.separatorMismatch?.resolution === 'switch-workspace'
      ? plan.separatorMismatch.importedSeparator
      : planTargetWorkspace.codeSeparator;

  const sampleCode = findFirstLeafCode(detection.rootNodes, effectiveSep);
  const sampleFileStem = renderBlocks(detection.inferredSchema.fileBlocks, {
    code: sampleCode,
    separator: effectiveSep,
    nodePath: [],
    fieldValues: {},
    seq: 1,
    orig: 'example',
  });
  const sampleFileFormat = `${sampleFileStem || `${sampleCode}${effectiveSep}1_example`}.pdf`;

  const totalConflicts = plan.classConflicts.length + plan.fileConflicts.length;
  const isEmptyImport =
    detection.stats.classCount === 0 && detection.stats.deckFileCount === 0;
  const hasNewBaseNameError =
    effectiveTargetBaseMode === 'new-base' &&
    (!newBaseNameCheck.safeName || Boolean(newBaseNameCheck.error));
  const hasInvalidRootOverrideInput =
    detection.mode === 'single-branch' &&
    rootIndexOverrideStr.trim() !== '' &&
    parsedRootOverride === undefined;
  const needsClassIndexAssignment =
    detection.mode === 'single-branch' &&
    !rootSupportsSingleBranch &&
    parsedRootOverride === undefined;
  const orphanMultiSegmentSubtree = detection.untrustedSubtrees.find(
    (u) => u.reason === 'orphan-multi-segment-root'
  );
  const looksLikeNonRootInOrgMode =
    promptKind === 'none' &&
    detection.mode === 'org-root' &&
    (rootSupportsSingleBranch || Boolean(orphanMultiSegmentSubtree));
  const canConfirm =
    promptKind === 'none' &&
    !hasInvalidRootOverrideInput &&
    !needsClassIndexAssignment &&
    !hasNewBaseNameError &&
    plan.unresolvedConflictCount === 0 &&
    !isEmptyImport;

  const toggleCollapsePreview = (previewId: string) => {
    setCollapsedPreviewIds((prev) => {
      const next = new Set(prev);
      if (next.has(previewId)) next.delete(previewId);
      else next.add(previewId);
      return next;
    });
  };

  const toggleExpandNodeFiles = (previewId: string) => {
    setExpandedFileNodes((prev) => {
      const next = new Set(prev);
      if (next.has(previewId)) next.delete(previewId);
      else next.add(previewId);
      return next;
    });
  };

  const toggleDemoteNode = (nodeId: string) => {
    setDemotedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleDemoteReferencedFile = (file: DetectedReferencedFile) => {
    if (file.promotedByUser) {
      setPromotedFileIds((prev) => {
        const next = new Set(prev);
        next.delete(file.id);
        return next;
      });
    } else {
      setDemotedFileIds((prev) => {
        const next = new Set(prev);
        next.add(file.id);
        return next;
      });
    }
  };

  const handlePromoteDeckFile = (fileId: string) => {
    setPromotedFileIds((prev) => {
      const next = new Set(prev);
      next.add(fileId);
      return next;
    });
  };

  const handleRestoreDemotedFile = (fileId: string) => {
    setDemotedFileIds((prev) => {
      const next = new Set(prev);
      next.delete(fileId);
      return next;
    });
  };

  const handleAutoResolveDefaults = () => {
    setClassResolutions((prev) => {
      const next = { ...prev };
      for (const c of plan.classConflicts) {
        if (!next[c.conflictId]) next[c.conflictId] = c.defaultResolution;
      }
      return next;
    });
    setFileResolutions((prev) => {
      const next = { ...prev };
      for (const f of plan.fileConflicts) {
        if (!next[f.conflictId]) next[f.conflictId] = f.defaultResolution;
      }
      return next;
    });
  };

  const handleConfirmClick = () => {
    if (!canConfirm) return;
    const result = applyImportMergePlan(
      plan,
      {
        classResolutions,
        fileResolutions,
        separatorResolution,
      },
      planTargetWorkspace,
      planTargetDraft,
      planFinalizedEntries,
      planExistingDeckPaths
    );
    const createdBaseName =
      effectiveTargetBaseMode === 'new-base' ? newBaseNameCheck.safeName ?? undefined : undefined;
    onConfirm(result, createdBaseName);
  };

  const handleModeSelectChange = (nextVal: string) => {
    const nextMode = nextVal ? (nextVal as ImportDetectMode) : undefined;
    setModeOverride(nextMode);
    const resolvedNext: ImportDetectMode =
      nextMode ?? (rootSupportsSingleBranch ? 'single-branch' : 'org-root');
    if (resolvedNext === 'single-branch') {
      setBaseTargetMode('current');
      if (!rootSupportsSingleBranch && !rootIndexOverrideStr.trim()) {
        setClassIndexUserEdited(false);
        setClassIndexPromptStr(String(suggestedNextClassIndex));
        setPromptKind('class-index');
      } else {
        setPromptKind('none');
      }
    } else {
      setRootIndexOverrideStr('');
      setPromptKind('none');
    }
  };

  const parsedClassPromptInt =
    /^\d+$/.test(classIndexPromptStr.trim())
      ? Number.parseInt(classIndexPromptStr.trim(), 10)
      : NaN;
  const isClassPromptIndexValid =
    Number.isFinite(parsedClassPromptInt) && parsedClassPromptInt >= 0;
  const classPromptCollides =
    isClassPromptIndexValid && destinationSiblingIndices.includes(parsedClassPromptInt);

  const handleApplyClassIndexPrompt = () => {
    if (!isClassPromptIndexValid) return;
    setModeOverride('single-branch');
    setBaseTargetMode('current');
    setRootIndexOverrideStr(String(parsedClassPromptInt));
    setPromptKind('none');
  };

  const renderPreviewNodes = (
    nodes: ImportTreePreviewNode[],
    depth: number
  ): React.ReactNode =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = !collapsedPreviewIds.has(node.previewId);
      const statusMeta = PREVIEW_STATUS_STYLES[node.status];
      const leafFiles = node.importedNode
        ? referencedByNodeId.get(node.importedNode.id) ?? []
        : [];
      const maxSeq = leafFiles.reduce((acc, f) => Math.max(acc, f.seq), 0);

      return (
        <div key={node.previewId}>
          <div
            className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
              node.status === 'conflict'
                ? 'border-amber-500/35 bg-amber-500/5'
                : node.status === 'new'
                  ? 'border-emerald-500/25 bg-emerald-500/5'
                  : node.status === 'merge'
                    ? 'border-indigo-500/25 bg-indigo-500/5'
                    : 'border-slate-800/80 bg-slate-900/40'
            }`}
            style={{ marginLeft: `${depth * 16}px` }}
          >
            <button
              type="button"
              onClick={() => toggleCollapsePreview(node.previewId)}
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-800 ${
                hasChildren || leafFiles.length > 0
                  ? 'text-slate-400'
                  : 'invisible'
              }`}
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>

            <Folder
              className={`h-3.5 w-3.5 shrink-0 ${
                node.status === 'existing' ? 'text-slate-500' : 'text-amber-400'
              }`}
            />

            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
              {node.code}
            </span>

            <span className="min-w-0 flex-1 truncate font-medium text-slate-100">
              {node.name}
            </span>

            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusMeta.badgeClass}`}
            >
              {statusMeta.label}
            </span>

            {node.importedNode?.isBorderline && (
              <span
                className="shrink-0 rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300"
                title={node.importedNode.borderlineReason}
              >
                Borderline
              </span>
            )}

            {leafFiles.length > 0 && (
              <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                {leafFiles.length} ref · Next seq: {maxSeq + 1}
              </span>
            )}

            {node.importedNode && (
              <button
                type="button"
                onClick={() => toggleDemoteNode(node.importedNode!.id)}
                className="shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
                title="Send this imported branch and all its files to the File Deck instead of importing it as a class"
              >
                Demote Branch to Deck
              </button>
            )}
          </div>

          {isExpanded && leafFiles.length > 0 && (() => {
            const collapseLargeLeafLists = detection.stats.referencedFileCount > 150;
            const showLeafRows =
              !collapseLargeLeafLists || expandedFileNodes.has(node.previewId);

            return (
              <div
                className="my-1 space-y-1 border-l border-slate-800 pl-3"
                style={{ marginLeft: `${depth * 16 + 18}px` }}
              >
                {collapseLargeLeafLists && (
                  <button
                    type="button"
                    onClick={() => toggleExpandNodeFiles(node.previewId)}
                    className="rounded border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:border-indigo-500/40 hover:bg-slate-900"
                  >
                    {showLeafRows
                      ? `Hide ${leafFiles.length} referenced file${leafFiles.length === 1 ? '' : 's'}`
                      : `Show ${leafFiles.length} referenced file${leafFiles.length === 1 ? '' : 's'}`}
                  </button>
                )}
                {showLeafRows &&
                  leafFiles.map((rf) => (
                    <div
                      key={rf.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800/90 bg-slate-900/70 px-2.5 py-1 text-[11px]"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="shrink-0 rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        Referenced
                      </span>
                      <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                        seq {rf.seq}
                      </span>
                      {rf.wasZeroPadded && (
                        <span
                          className="shrink-0 rounded border border-indigo-500/35 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-200"
                          title="Leading zeros stripped while keeping numeric index value"
                        >
                          0→trimmed
                        </span>
                      )}
                      {(rf.isBorderline || rf.promotedByUser) && (
                        <span
                          className="shrink-0 rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300"
                          title={rf.borderlineReason}
                        >
                          {rf.promotedByUser ? 'Promoted' : 'Borderline'}
                        </span>
                      )}
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-slate-200"
                        title={rf.relPath}
                      >
                        {rf.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {formatBytes(rf.sizeBytes)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDemoteReferencedFile(rf)}
                        className="shrink-0 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
                      >
                        Demote to Deck
                      </button>
                    </div>
                  ))}
              </div>
            );
          })()}

          {isExpanded && hasChildren && (
            <div className="mt-1 space-y-1">
              {renderPreviewNodes(node.children, depth + 1)}
            </div>
          )}
        </div>
      );
    });

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderInput className="h-4 w-4 shrink-0 text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                {effectiveTargetBaseMode === 'new-base'
                  ? 'Import Folder as New Base Folder'
                  : detection.mode === 'single-branch'
                    ? 'Import Folder as Class'
                    : 'Merge into Base Folder'}
              </h2>
              <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                {detection.mode === 'single-branch'
                  ? 'Class Folder'
                  : 'Base Folder (Org Root)'}
              </span>
            </div>
            <p
              className="mt-0.5 truncate font-mono text-[11px] text-slate-400"
              title={scanned.root.absPath}
            >
              Source: {scanned.root.absPath}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            data-keytip="C"
            data-keytip-label="Cancel Import"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Top Summary Strip */}
        <div className="grid grid-cols-2 gap-2 border-b border-slate-800 bg-slate-900/50 px-5 py-2.5 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
            <p className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
              New / Merged Classes
            </p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-indigo-300">
              {detection.stats.classCount}
              <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                ({previewCounts.newCount} new · {previewCounts.mergeCount} merge)
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
            <p className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
              Already-Referenced Files
            </p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-emerald-300">
              {detection.stats.referencedFileCount}
              {plan.alreadyFinalizedSkipCount > 0 && (
                <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                  ({plan.alreadyFinalizedSkipCount} finalized)
                </span>
              )}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
            <p className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
              Unindexed &rarr; File Deck
            </p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
              {detection.stats.deckFileCount}
              {detection.stats.untrustedFolderCount > 0 && (
                <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                  ({detection.stats.untrustedFolderCount} swept folder
                  {detection.stats.untrustedFolderCount === 1 ? '' : 's'})
                </span>
              )}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
            <p className="text-[10px] font-medium tracking-wider text-slate-400 uppercase">
              Conflicts / Warnings
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span
                className={`font-mono text-sm font-semibold ${
                  plan.unresolvedConflictCount > 0
                    ? 'text-amber-300'
                    : totalConflicts > 0
                      ? 'text-emerald-300'
                      : 'text-slate-300'
                }`}
              >
                {totalConflicts}
              </span>
              {plan.unresolvedConflictCount > 0 && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  {plan.unresolvedConflictCount} unresolved
                </span>
              )}
              {detection.stats.borderlineCount > 0 && (
                <span className="text-[10px] text-amber-300/90">
                  {detection.stats.borderlineCount} borderline
                </span>
              )}
              {scanned.scanIssues.length > 0 && (
                <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                  {scanned.scanIssues.length} scan issue
                  {scanned.scanIssues.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Options Bar */}
        <div className="space-y-2 border-b border-slate-800 bg-slate-900/30 px-5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-300">
                Mode:
              </span>
              <select
                value={modeOverride ?? ''}
                onChange={(e) => handleModeSelectChange(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                {modeOverride === undefined && (
                  <option value="">
                    Auto ({rootSupportsSingleBranch ? 'Class Folder' : 'Base Folder'})
                  </option>
                )}
                <option value="single-branch">Import Folder as Class</option>
                <option value="org-root">
                  {effectiveTargetBaseMode === 'new-base'
                    ? 'Import as Base Folder'
                    : 'Merge Base Folder'}
                </option>
              </select>
            </label>

            {detection.mode === 'single-branch' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-300">
                    Class Index:
                  </span>
                  <input
                    type="number"
                    min={0}
                    value={rootIndexOverrideStr}
                    onChange={(e) => setRootIndexOverrideStr(e.target.value)}
                    placeholder={String(detection.rootNodes[0]?.index ?? suggestedNextClassIndex)}
                    className={`w-16 rounded border bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none ${
                      hasInvalidRootOverrideInput
                        ? 'border-rose-500/70 focus:border-rose-400'
                        : 'border-slate-700 focus:border-indigo-500'
                    }`}
                  />
                </label>
                {hasInvalidRootOverrideInput && (
                  <span className="text-[10px] text-rose-300">
                    Enter integer &ge; 0
                  </span>
                )}
                {!rootSupportsSingleBranch && promptKind === 'none' && (
                  <button
                    type="button"
                    onClick={() => {
                      setClassIndexPromptStr(
                        rootIndexOverrideStr.trim() || String(suggestedNextClassIndex)
                      );
                      setPromptKind('class-index');
                    }}
                    className="rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                  >
                    Prompt Index...
                  </button>
                )}
              </div>
            )}

            {detection.mode === 'org-root' && allowNewBaseTarget && (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-1">
                <span className="text-[11px] font-medium text-slate-300">
                  Target:
                </span>
                <div className="flex rounded border border-slate-700 bg-slate-900 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setBaseTargetMode('current')}
                    className={`rounded px-2 py-0.5 transition ${
                      effectiveTargetBaseMode === 'current'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Current Base ({workspace.baseFolderName || 'Vault'})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBaseTargetMode('new-base')}
                    className={`rounded px-2 py-0.5 transition ${
                      effectiveTargetBaseMode === 'new-base'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    New Base Profile
                  </button>
                </div>
                {effectiveTargetBaseMode === 'new-base' && (
                  <input
                    type="text"
                    value={newBaseNameDraft}
                    onChange={(e) => setNewBaseNameDraft(e.target.value)}
                    placeholder="New Base Folder name"
                    className={`w-44 rounded border bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-100 focus:outline-none ${
                      hasNewBaseNameError
                        ? 'border-rose-500/70 focus:border-rose-400'
                        : 'border-slate-700 focus:border-indigo-500'
                    }`}
                  />
                )}
              </div>
            )}

            <label className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-300">
                Target Parent:
              </span>
              <select
                disabled={effectiveTargetBaseMode === 'new-base'}
                value={effectiveTargetParentId ?? ''}
                onChange={(e) => setTargetParentId(e.target.value || null)}
                className="max-w-xs rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none disabled:opacity-45"
              >
                <option value="">Top-level (Root)</option>
                {parentOptions.map((item) => (
                  <option key={item.node.id} value={item.node.id}>
                    {'\u00A0\u00A0'.repeat(item.depth)}
                    {item.code} {item.node.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-1">
              <input
                type="checkbox"
                checked={attachInferredSchema}
                onChange={(e) => setAttachInferredSchema(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-[11px] text-slate-200">
                Create &amp; attach inferred Schema preset to imported branch
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                sep: &ldquo;{detection.inferredCodeSeparator}&rdquo;
              </span>
              <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 sm:inline">
                {sampleFileFormat}
              </span>
            </label>
          </div>

          {looksLikeNonRootInOrgMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              <span className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  {rootSupportsSingleBranch ? (
                    <>
                      <strong className="font-mono text-amber-100">
                        {scanned.root.name}
                      </strong>{' '}
                      looks like an indexed Class Folder rather than a Base Folder root. In Base Folder mode, Referencer looks inside the folder for top-level classes (<code className="rounded bg-black/30 px-1 font-mono">1. Name</code>), so{' '}
                      <span className="font-mono">{scanned.root.name}</span> itself isn&apos;t added as a class and multi-segment subfolders are swept to the File Deck.
                    </>
                  ) : (
                    <>
                      <strong className="font-mono text-amber-100">
                        {scanned.root.name}
                      </strong>{' '}
                      contains multi-segment subfolders (e.g.{' '}
                      <code className="rounded bg-black/30 px-1 font-mono">
                        {orphanMultiSegmentSubtree?.name}
                      </code>
                      ) instead of top-level class folders (<code className="rounded bg-black/30 px-1 font-mono">1. Name</code>). It looks like a nested subfolder rather than a Base Folder root.
                    </>
                  )}
                </span>
              </span>
              <button
                type="button"
                onClick={() => handleModeSelectChange('single-branch')}
                className="shrink-0 rounded border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30"
              >
                {effectiveTargetBaseMode === 'new-base'
                  ? 'Switch to Import Folder as Class (Current Base)'
                  : 'Switch to Import Folder as Class'}
              </button>
            </div>
          )}

          {hasNewBaseNameError && newBaseNameCheck.error && (
            <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200">
              {newBaseNameCheck.error}
            </div>
          )}

          {plan.separatorMismatch && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              <span className="flex items-center gap-1.5">
                <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                Workspace uses{' '}
                <code className="rounded bg-black/30 px-1 font-mono">
                  {plan.separatorMismatch.workspaceSeparator}
                </code>{' '}
                separator while imported branch uses{' '}
                <code className="rounded bg-black/30 px-1 font-mono">
                  {plan.separatorMismatch.importedSeparator}
                </code>
                :
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSeparatorResolution('convert')}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                    plan.separatorMismatch.resolution === 'convert'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Convert imported to &ldquo;{plan.separatorMismatch.workspaceSeparator}&rdquo;
                </button>
                <button
                  type="button"
                  onClick={() => setSeparatorResolution('switch-workspace')}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                    plan.separatorMismatch.resolution === 'switch-workspace'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Switch workspace to &ldquo;{plan.separatorMismatch.importedSeparator}&rdquo;
                </button>
              </div>
            </div>
          )}
        </div>

        {promptKind === 'class-index' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-900/30 p-5">
            <div className="mx-auto max-w-xl rounded-xl border border-indigo-500/35 bg-slate-950/90 p-5 shadow-xl">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-600/20 text-indigo-300">
                  <Folder className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Assign Index Number for Class Folder
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">
                    <span className="font-mono text-slate-200">{scanned.root.name}</span> does not have a leading index number yet. Enter an index number to add this folder to the Class Tree. Subfolders and files inside it still follow the standard rules.
                  </p>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    Index Number
                  </label>
                  <input
                    type="number"
                    min={0}
                    autoFocus
                    value={classIndexPromptStr}
                    onChange={(e) => {
                      setClassIndexUserEdited(true);
                      setClassIndexPromptStr(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isClassPromptIndexValid) {
                        e.preventDefault();
                        handleApplyClassIndexPrompt();
                      }
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    Target Parent in Tree
                  </label>
                  <select
                    value={targetParentId ?? ''}
                    onChange={(e) => setTargetParentId(e.target.value || null)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Top-level (Root)</option>
                    {parentOptions.map((item) => (
                      <option key={item.node.id} value={item.node.id}>
                        {'\u00A0\u00A0'.repeat(item.depth)}
                        {item.code} {item.node.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 font-mono text-xs text-slate-300">
                <span className="text-slate-500">Class preview: </span>
                <span className="text-indigo-300">
                  {isClassPromptIndexValid
                    ? `${parsedClassPromptInt}. ${scanned.root.name}`
                    : 'Enter a valid number (0 or higher)'}
                </span>
              </div>

              {classPromptCollides && (
                <p className="mt-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                  Index {parsedClassPromptInt} already exists at this tree level — you can resolve or merge it in the preview step.
                </p>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-slate-800 bg-slate-950 px-5 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab('structure')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'structure'
                ? 'border-slate-700 bg-slate-900 text-indigo-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Structure &amp; Referenced ({detection.stats.classCount} /{' '}
            {detection.stats.referencedFileCount})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('deck')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'deck'
                ? 'border-slate-700 bg-slate-900 text-indigo-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            Unindexed &rarr; File Deck ({detection.stats.deckFileCount})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('conflicts')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'conflicts'
                ? 'border-slate-700 bg-slate-900 text-indigo-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitMerge className="h-3.5 w-3.5" />
            Conflicts &amp; Issues ({totalConflicts + scanned.scanIssues.length})
            {plan.unresolvedConflictCount > 0 && (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-amber-300">
                {plan.unresolvedConflictCount}
              </span>
            )}
          </button>
        </div>

        {/* Tab Body */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-900/30 p-5">
          {activeTab === 'structure' && (
            <div className="space-y-3">
              {demotedNodeIds.size > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs">
                  <span className="text-slate-300">
                    {demotedNodeIds.size} branch
                    {demotedNodeIds.size === 1 ? '' : 'es'} demoted to File Deck:
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[...demotedNodeIds].map((nodeId) => {
                      const orig = baselineNodeById.get(nodeId);
                      return (
                        <button
                          key={nodeId}
                          type="button"
                          onClick={() => toggleDemoteNode(nodeId)}
                          className="inline-flex items-center gap-1 rounded border border-indigo-500/35 bg-indigo-500/15 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-500/25"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restore {orig ? `${orig.code} ${orig.name}` : nodeId}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {plan.treePreview.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  {detection.mode === 'org-root' ? (
                    <>
                      No indexed top-level class folders (e.g. <code className="rounded bg-slate-900 px-1 font-mono">1. Name</code>) detected inside <span className="font-mono text-slate-200">{scanned.root.name}</span>. Unindexed subfolders and files will be swept to the File Deck.
                    </>
                  ) : (
                    'No indexed classes detected in this folder. All valid files will be sent to the File Deck.'
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {renderPreviewNodes(plan.treePreview, 0)}
                </div>
              )}
            </div>
          )}

          {activeTab === 'deck' && (
            <div className="space-y-4">
              {detection.untrustedSubtrees.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                  <p className="text-[11px] font-semibold tracking-wider text-amber-300 uppercase">
                    Swept Subtrees ({detection.untrustedSubtrees.length})
                  </p>
                  <div className="mt-2 space-y-1 text-xs">
                    {detection.untrustedSubtrees.map((sub) => (
                      <div
                        key={sub.relPath || sub.name}
                        className="flex items-center justify-between gap-2 rounded bg-slate-950/60 px-2.5 py-1.5"
                      >
                        <span className="truncate font-mono text-slate-200">
                          {sub.relPath || sub.name}/ — {sub.fileCount} file
                          {sub.fileCount === 1 ? '' : 's'} swept to Deck
                        </span>
                        <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                          {sub.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detection.deckFiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  No unindexed files will be added to the File Deck.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {detection.deckFiles.slice(0, visibleDeckLimit).map((df) => {
                    const reasonMeta = DECK_REASON_STYLES[df.reason];
                    const isUserDemotedFile =
                      df.reason === 'demoted-by-user' && demotedFileIds.has(df.id);

                    return (
                      <div
                        key={df.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate font-mono text-slate-100"
                            title={df.relPath}
                          >
                            {df.name}
                          </p>
                          <p className="truncate text-[10px] text-slate-500">
                            {df.folderRelDir ? `${df.folderRelDir}/` : '(root)'} ·{' '}
                            {formatBytes(df.sizeBytes)}
                          </p>
                        </div>

                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${reasonMeta.badgeClass}`}
                        >
                          {reasonMeta.label}
                        </span>

                        {df.reason === 'misplaced' && df.suggestedNodeCode && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                            <Sparkles className="h-2.5 w-2.5" />
                            Suggests {df.suggestedNodeCode}
                            {df.suggestedNodeName ? ` ${df.suggestedNodeName}` : ''}
                          </span>
                        )}

                        {df.promotable && (
                          <button
                            type="button"
                            onClick={() => handlePromoteDeckFile(df.id)}
                            className="shrink-0 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                          >
                            Keep as Referenced
                          </button>
                        )}

                        {isUserDemotedFile && (
                          <button
                            type="button"
                            onClick={() => handleRestoreDemotedFile(df.id)}
                            className="shrink-0 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                          >
                            Restore as Referenced
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {detection.deckFiles.length > visibleDeckLimit && (
                    <button
                      type="button"
                      onClick={() => setVisibleDeckLimit((prev) => prev + 100)}
                      className="w-full rounded-lg border border-slate-800 bg-slate-900/60 py-2 text-xs font-medium text-indigo-300 hover:border-indigo-500/40 hover:bg-slate-900"
                    >
                      Show more ({detection.deckFiles.length - visibleDeckLimit} remaining)
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'conflicts' && (
            <div className="space-y-5">
              {totalConflicts > 0 && plan.unresolvedConflictCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    Choose a resolution for all {plan.unresolvedConflictCount} unresolved
                    conflict{plan.unresolvedConflictCount === 1 ? '' : 's'} before confirming.
                  </span>
                  <button
                    type="button"
                    onClick={handleAutoResolveDefaults}
                    className="rounded border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                  >
                    Use Recommended Defaults
                  </button>
                </div>
              )}

              {plan.classConflicts.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
                    Class Collisions ({plan.classConflicts.length})
                  </h3>
                  {plan.classConflicts.map((cc) => {
                    const currentRes = cc.resolution;
                    const existingEntry = folderEntryByNodeId.get(cc.existingNode.id);
                    return (
                      <div
                        key={cc.conflictId}
                        className={`rounded-xl border p-3 ${
                          currentRes === null
                            ? 'border-amber-500/50 bg-amber-500/5'
                            : 'border-slate-800 bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-100">
                            Index Collision at #{cc.existingNode.index}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              currentRes === null
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {currentRes === null ? 'Unresolved' : `Resolved: ${currentRes}`}
                          </span>
                        </div>

                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                            <p className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                              {existingEntry ? 'Existing Class' : 'Earlier Imported Branch'}
                            </p>
                            <p className="mt-1 font-medium text-slate-100">
                              <span className="mr-1.5 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-indigo-300">
                                {existingEntry?.code ?? cc.existingNode.index}
                              </span>
                              {cc.existingNode.name}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {cc.existingNode.children.length} subclass
                              {cc.existingNode.children.length === 1 ? '' : 'es'}
                            </p>
                          </div>

                          <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-2.5 text-xs">
                            <p className="text-[10px] font-semibold tracking-wider text-indigo-300 uppercase">
                              Imported Branch
                            </p>
                            <p className="mt-1 font-medium text-slate-100">
                              <span className="mr-1.5 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                                {cc.importedNode.code}
                              </span>
                              {cc.importedNode.name}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {cc.importedNode.children.length} subclass
                              {cc.importedNode.children.length === 1 ? '' : 'es'} · Disk:{' '}
                              <span className="font-mono">{cc.importedNode.relDir || cc.importedNode.name}</span>
                            </p>
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {(
                            [
                              { id: 'merge', label: 'Merge into Existing' },
                              { id: 'replace', label: 'Replace' },
                              { id: 'reindex', label: `Re-index (→ ${cc.suggestedReindex})` },
                              { id: 'to-deck', label: 'Send Files to Deck' },
                            ] as Array<{ id: ClassConflictResolution; label: string }>
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                setClassResolutions((prev) => ({
                                  ...prev,
                                  [cc.conflictId]: opt.id,
                                }))
                              }
                              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                                currentRes === opt.id
                                  ? 'border-indigo-500 bg-indigo-600 text-white'
                                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {plan.fileConflicts.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
                    File Collisions ({plan.fileConflicts.length})
                  </h3>
                  {plan.fileConflicts.map((fc) => {
                    const currentRes = fc.resolution;
                    return (
                      <div
                        key={fc.conflictId}
                        className={`rounded-xl border p-3 ${
                          currentRes === null
                            ? 'border-amber-500/50 bg-amber-500/5'
                            : 'border-slate-800 bg-slate-900/70'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-mono text-xs font-medium text-slate-100">
                              {fc.targetRelPath}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {fc.reason === 'both'
                                ? `Collides with existing file "${fc.existingCollidingName}" and sequence #${fc.existingSeq}`
                                : fc.reason === 'relpath-collision'
                                  ? `Target filename already exists: "${fc.existingCollidingName}"`
                                  : `Sequence #${fc.existingSeq} already in use in "${fc.targetRelDir}"`}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              currentRes === null
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {currentRes === null ? 'Unresolved' : `Resolved: ${currentRes}`}
                          </span>
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {(
                            [
                              { id: 'resequence', label: 'Auto Re-sequence (N+1)' },
                              { id: 'to-deck', label: 'Send to Deck' },
                              { id: 'skip', label: 'Skip' },
                            ] as Array<{ id: FileConflictResolution; label: string }>
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                setFileResolutions((prev) => ({
                                  ...prev,
                                  [fc.conflictId]: opt.id,
                                }))
                              }
                              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                                currentRes === opt.id
                                  ? 'border-indigo-500 bg-indigo-600 text-white'
                                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {scanned.scanIssues.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-[11px] font-semibold tracking-wider text-rose-300 uppercase">
                    Scan Issues ({scanned.scanIssues.length})
                  </h3>
                  <div className="space-y-1.5">
                    {scanned.scanIssues.map((issue, idx) => (
                      <div
                        key={`${issue.path}-${idx}`}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-xs"
                      >
                        <p className="truncate font-mono text-slate-200">{issue.path}</p>
                        <p className="mt-0.5 text-[11px] text-rose-300">{issue.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {totalConflicts === 0 && scanned.scanIssues.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 p-8 text-center">
                  <CheckCircle2 className="h-7 w-7 text-emerald-400" />
                  <p className="mt-2 text-xs font-medium text-slate-200">
                    No conflicts or scan issues detected
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Ready to merge into your workspace cleanly.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
          </>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-slate-950 px-5 py-3">
          <div className="text-[11px] text-slate-400">
            {promptKind === 'class-index' ? (
              <span>Assign an index number to add this folder to the Class Tree.</span>
            ) : hasNewBaseNameError && newBaseNameCheck.error ? (
              <span className="font-medium text-rose-300">{newBaseNameCheck.error}</span>
            ) : needsClassIndexAssignment ? (
              <span className="font-medium text-amber-300">
                Assign a Class Index for &ldquo;{scanned.root.name}&rdquo; to continue.
              </span>
            ) : plan.unresolvedConflictCount > 0 ? (
              <span className="font-medium text-amber-300">
                Resolve {plan.unresolvedConflictCount} conflict
                {plan.unresolvedConflictCount === 1 ? '' : 's'} in the Conflicts tab to continue.
              </span>
            ) : isEmptyImport ? (
              <span className="text-slate-400">
                Nothing to import — no classes or files found in selected folder.
              </span>
            ) : (
              <span>
                Imports as non-destructive virtual preview
                {plan.alreadyFinalizedSkipCount > 0
                  ? ` · ${plan.alreadyFinalizedSkipCount} already finalized file(s) skipped`
                  : ''}
                .
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            {promptKind === 'class-index' ? (
              <button
                type="button"
                disabled={!isClassPromptIndexValid}
                onClick={handleApplyClassIndexPrompt}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Apply Index &amp; Preview
              </button>
            ) : (
              <button
                type="button"
                disabled={!canConfirm}
                onClick={handleConfirmClick}
                data-keytip="I"
                data-keytip-label="Confirm Import"
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Confirm Import
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface PostImportReportModalProps {
  isOpen: boolean;
  summary: ImportAppliedSummary | null;
  scanIssues: ImportIssue[];
  postIssues: ImportIssue[];
  onClose: () => void;
}

function formatIssueReason(reason: string): string {
  switch (reason) {
    case 'duplicate-in-deck':
      return 'Already present in File Deck (skipped duplicate)';
    case 'skipped-conflict':
      return 'Skipped due to collision resolution';
    default:
      return reason;
  }
}

export function PostImportReportModal({
  isOpen,
  summary,
  scanIssues,
  postIssues,
  onClose,
}: PostImportReportModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen || !summary) return null;

  const allIssues = [
    ...scanIssues.map((i) => ({ ...i, phase: 'Scan' as const })),
    ...postIssues.map((i) => ({ ...i, phase: 'Import' as const })),
  ];

  return (
    <div
      data-keytip-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-xl border border-amber-500/40 bg-slate-950 p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Import Summary &amp; Issues ({allIssues.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-keytip="C"
            data-keytip-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
            <p className="text-[10px] text-slate-400 uppercase">Classes</p>
            <p className="mt-0.5 font-mono font-semibold text-indigo-300">
              +{summary.addedClassCount} new · {summary.mergedClassCount} merged
              {summary.reindexedClassCount > 0
                ? ` · ${summary.reindexedClassCount} re-indexed`
                : ''}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
            <p className="text-[10px] text-slate-400 uppercase">Referenced Staged</p>
            <p className="mt-0.5 font-mono font-semibold text-emerald-300">
              {summary.stagedFileCount} staged
              {summary.resequencedFileCount > 0
                ? ` (${summary.resequencedFileCount} re-seq)`
                : ''}
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
            <p className="text-[10px] text-slate-400 uppercase">File Deck</p>
            <p className="mt-0.5 font-mono font-semibold text-slate-100">
              +{summary.addedDeckFileCount} added
              {summary.duplicateDeckFileCount > 0
                ? ` (${summary.duplicateDeckFileCount} dup)`
                : ''}
            </p>
          </div>
        </div>

        {allIssues.length > 0 && (
          <>
            <p className="mt-3 text-xs text-slate-400">
              The following items were skipped or encountered issues during scanning or import:
            </p>
            <div className="mt-2 max-h-60 space-y-2 overflow-y-auto pr-1 text-xs">
              {allIssues.map((item, idx) => (
                <div
                  key={`${item.phase}-${item.path}-${idx}`}
                  className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate font-mono text-slate-200">{item.path}</p>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                      {item.phase}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-rose-300">
                    {formatIssueReason(item.reason)}
                  </p>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            data-keytip="D"
            data-keytip-label="Close Report"
            className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
