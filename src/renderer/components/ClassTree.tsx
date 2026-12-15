import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  Layers,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { findNodePath, type TreeDropPosition } from '../../core/hierarchy';
import { sanitizeWindowsName } from '../../core/pattern';
import { formatAutoMatchSummary, hasAutoMatchRule } from '../../core/routing';
import {
  extractPrimaryNodeName,
  getFolderLevelConfig,
  getLevelFieldBlocks,
  getSchemaForNodePath,
  renderBlocks,
} from '../../core/schema';
import { getVisibleTreeNodeIds } from '../../core/search';
import type {
  ClassAutoMatchRule,
  ClassNode,
  SchemaBlock,
  SchemaTemplate,
  WorkspaceConfig,
} from '../../core/types';
import { AutoMatchEditor } from './AutoMatchEditor';
import { STAGED_DRAG_MIME } from './StagingQueue';

const CLASS_NODE_DRAG_MIME = 'application/x-referencer-class-node';

interface ClassTreeProps {
  workspace: WorkspaceConfig;
  selectedNodeId: string | null;
  stagedCountsByNode: Record<string, number>;
  onSelectNode: (nodeId: string, openExplorer?: boolean) => void;
  onAddNode: (
    parentId: string | null,
    payload: {
      index: number;
      name: string;
      schemaId?: string | null;
      fieldValues: Record<string, string>;
      autoMatch?: ClassAutoMatchRule | null;
    }
  ) => void;
  onUpdateNode: (
    nodeId: string,
    patch: {
      index: number;
      name: string;
      schemaId?: string | null;
      fieldValues: Record<string, string>;
      autoMatch?: ClassAutoMatchRule | null;
    }
  ) => void;
  onMoveNode: (
    sourceNodeId: string,
    targetParentId: string | null,
    position: TreeDropPosition
  ) => void;
  onDeleteNode: (nodeId: string) => void;
  onDropFilesOnNode: (nodeId: string, files: FileList) => void;
  onDropStagedIdsOnNode: (nodeId: string, stagedIds: string[]) => void;
  onOpenSchemaBuilder: (schemaId?: string | null, focusNodeId?: string) => void;
  onImportProgress?: () => void;
  onImportFolderAsClass?: () => void;
  onImportAsBaseFolder?: () => void;
  isBusy?: boolean;
}

export function ClassTree({
  workspace,
  selectedNodeId,
  stagedCountsByNode,
  onSelectNode,
  onAddNode,
  onUpdateNode,
  onMoveNode,
  onDeleteNode,
  onDropFilesOnNode,
  onDropStagedIdsOnNode,
  onOpenSchemaBuilder,
  onImportProgress,
  onImportFolderAsClass,
  onImportAsBaseFolder,
  isBusy = false,
}: ClassTreeProps) {
  const { tree, schemas, defaultSchemaId, codeSeparator } = workspace;

  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const hasMultipleImportActions = Boolean(
    onImportFolderAsClass || onImportAsBaseFolder
  );

  useEffect(() => {
    if (!isImportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setIsImportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsImportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isImportMenuOpen]);

  const [treeSearch, setTreeSearch] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingParentId, setAddingParentId] = useState<string | null | 'ROOT'>(null);
  const [newIndex, setNewIndex] = useState('1');
  const [newSchemaId, setNewSchemaId] = useState(defaultSchemaId);
  const [newFieldValues, setNewFieldValues] = useState<Record<string, string>>({});
  const [newAutoMatch, setNewAutoMatch] = useState<ClassAutoMatchRule | null>(null);

  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editIndex, setEditIndex] = useState('1');
  const [editSchemaId, setEditSchemaId] = useState<string>(defaultSchemaId);
  const [editFieldValues, setEditFieldValues] = useState<Record<string, string>>({});
  const [editAutoMatch, setEditAutoMatch] = useState<ClassAutoMatchRule | null>(null);

  const [dragOverNodeId, setDragOverNodeId] = useState<string | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [nodeDropHint, setNodeDropHint] = useState<{
    targetId: string;
    zone: 'before' | 'inside' | 'after';
  } | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);

  const visibleNodeIds = useMemo(
    () => getVisibleTreeNodeIds(tree, treeSearch, codeSeparator),
    [tree, treeSearch, codeSeparator]
  );

  const isExpanded = (id: string) =>
    visibleNodeIds !== null ? true : expanded[id] !== false;

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !isExpanded(id) }));
  };

  const visibleFlatNodes = useMemo(() => {
    const list: Array<{
      node: ClassNode;
      parentId: string | null;
      hasChildren: boolean;
      open: boolean;
    }> = [];
    const walk = (nodes: ClassNode[], parentId: string | null) => {
      for (const node of nodes) {
        if (visibleNodeIds !== null && !visibleNodeIds.has(node.id)) continue;
        const hasChildren = node.children.length > 0;
        const open = visibleNodeIds !== null ? true : expanded[node.id] !== false;
        list.push({ node, parentId, hasChildren, open });
        if (hasChildren && open) {
          walk(node.children, node.id);
        }
      }
    };
    walk(tree, null);
    return list;
  }, [tree, visibleNodeIds, expanded]);

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (visibleFlatNodes.length === 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const currentIdx = visibleFlatNodes.findIndex((item) => item.node.id === selectedNodeId);
    const selectAndScroll = (id: string) => {
      onSelectNode(id, false);
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(`[data-tree-node-id="${id}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      });
    };

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next =
        currentIdx < 0
          ? visibleFlatNodes[0]
          : visibleFlatNodes[Math.min(visibleFlatNodes.length - 1, currentIdx + 1)];
      selectAndScroll(next.node.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev =
        currentIdx < 0
          ? visibleFlatNodes[visibleFlatNodes.length - 1]
          : visibleFlatNodes[Math.max(0, currentIdx - 1)];
      selectAndScroll(prev.node.id);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectAndScroll(visibleFlatNodes[0].node.id);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectAndScroll(visibleFlatNodes[visibleFlatNodes.length - 1].node.id);
    } else if (e.key === 'ArrowRight' && currentIdx >= 0) {
      const curr = visibleFlatNodes[currentIdx];
      if (!curr.hasChildren) return;
      e.preventDefault();
      if (!curr.open) {
        setExpanded((prev) => ({ ...prev, [curr.node.id]: true }));
      } else if (curr.node.children[0]) {
        selectAndScroll(curr.node.children[0].id);
      }
    } else if (e.key === 'ArrowLeft' && currentIdx >= 0) {
      const curr = visibleFlatNodes[currentIdx];
      e.preventDefault();
      if (curr.hasChildren && curr.open) {
        setExpanded((prev) => ({ ...prev, [curr.node.id]: false }));
      } else if (curr.parentId) {
        selectAndScroll(curr.parentId);
      }
    }
  };

  const getSchemaForParent = (
    parentId: string | null,
    overrideSchemaId?: string
  ): { schema: SchemaTemplate | null; depth: number; ancestorPath: ClassNode[] } => {
    if (parentId === null) {
      const s =
        schemas.find((sc) => sc.id === (overrideSchemaId || defaultSchemaId)) ??
        schemas[0] ??
        null;
      return { schema: s, depth: 0, ancestorPath: [] };
    }
    const ancestorPath = findNodePath(tree, parentId) ?? [];
    const schema = getSchemaForNodePath(workspace, ancestorPath);
    return { schema, depth: ancestorPath.length, ancestorPath };
  };

  const startAdd = (parentId: string | null, siblings: ClassNode[]) => {
    const nextIdx =
      siblings.length === 0 ? 1 : Math.max(...siblings.map((n) => n.index)) + 1;
    setEditingNodeId(null);
    setAddingParentId(parentId === null ? 'ROOT' : parentId);
    setNewIndex(String(nextIdx));
    setNewSchemaId(defaultSchemaId);
    setNewFieldValues({});
    setNewAutoMatch(null);
    if (parentId) {
      setExpanded((prev) => ({ ...prev, [parentId]: true }));
    }
  };

  const commitAdd = (parentId: string | null) => {
    const parsedIndex = Number.parseInt(newIndex, 10);
    if (!Number.isFinite(parsedIndex) || parsedIndex < 0) return;

    const { schema, depth } = getSchemaForParent(parentId, newSchemaId);
    const level = schema ? getFolderLevelConfig(schema, depth) : undefined;
    const primaryName = extractPrimaryNodeName(level, newFieldValues, '');
    if (!primaryName) return;

    onAddNode(parentId, {
      index: parsedIndex,
      name: primaryName,
      schemaId: parentId === null ? newSchemaId : undefined,
      fieldValues: newFieldValues,
      autoMatch: newAutoMatch,
    });
    setAddingParentId(null);
    setNewFieldValues({});
    setNewAutoMatch(null);
  };

  const startEdit = (node: ClassNode) => {
    const path = findNodePath(tree, node.id) ?? [node];
    const schema = getSchemaForNodePath(workspace, path);
    const level = schema ? getFolderLevelConfig(schema, path.length - 1) : undefined;
    const effectiveBlocks = node.customFolderBlocks ?? level?.blocks ?? [];
    const fields = getLevelFieldBlocks(effectiveBlocks);

    const initialValues: Record<string, string> = { ...(node.fieldValues ?? {}) };
    if (fields.length > 0 && !initialValues[fields[0].key]) {
      initialValues[fields[0].key] = node.name;
    } else if (fields.length === 0) {
      initialValues.name = node.name;
    }

    setAddingParentId(null);
    setEditingNodeId(node.id);
    setEditIndex(String(node.index));
    setEditSchemaId(node.schemaId ?? defaultSchemaId);
    setEditFieldValues(initialValues);
    setEditAutoMatch(node.autoMatch ?? null);
  };

  const commitEdit = (node: ClassNode) => {
    const parsedIndex = Number.parseInt(editIndex, 10);
    if (!Number.isFinite(parsedIndex) || parsedIndex < 0) return;

    const path = findNodePath(tree, node.id) ?? [node];
    const schema =
      node.parentId === null
        ? schemas.find((s) => s.id === editSchemaId) ?? schemas[0]
        : getSchemaForNodePath(workspace, path);
    const level = schema ? getFolderLevelConfig(schema, path.length - 1) : undefined;
    const effectiveLevel =
      node.customFolderBlocks && level
        ? { ...level, blocks: node.customFolderBlocks }
        : node.customFolderBlocks
          ? {
              id: node.id,
              levelName: node.name,
              blocks: node.customFolderBlocks,
              sampleValues: {},
            }
          : level;
    const primaryName = extractPrimaryNodeName(
      effectiveLevel,
      editFieldValues,
      node.name
    );
    if (!primaryName) return;

    onUpdateNode(node.id, {
      index: parsedIndex,
      name: primaryName,
      schemaId: node.parentId === null ? editSchemaId : node.schemaId,
      fieldValues: editFieldValues,
      autoMatch: editAutoMatch,
    });
    setEditingNodeId(null);
  };

  const renderGuidedForm = (opts: {
    mode: 'add' | 'edit';
    parentId: string | null;
    depth: number;
    indexVal: string;
    onChangeIndex: (v: string) => void;
    schemaIdVal: string;
    onChangeSchemaId: (v: string) => void;
    fieldValues: Record<string, string>;
    onChangeField: (key: string, val: string) => void;
    autoMatchVal: ClassAutoMatchRule | null;
    onChangeAutoMatch: (nextRule: ClassAutoMatchRule | null) => void;
    ancestorPath: ClassNode[];
    editingNode?: ClassNode;
    customFolderBlocks?: SchemaBlock[] | null;
    onCommit: () => void;
    onCancel: () => void;
  }) => {
    const schema =
      opts.parentId === null
        ? schemas.find((s) => s.id === opts.schemaIdVal) ?? schemas[0]
        : getSchemaForNodePath(
            workspace,
            opts.editingNode ? [...opts.ancestorPath, opts.editingNode] : opts.ancestorPath
          );
    const level = schema ? getFolderLevelConfig(schema, opts.depth) : undefined;
    const effectiveBlocks = opts.customFolderBlocks ?? level?.blocks ?? [];
    const effectiveLevel = level
      ? { ...level, blocks: effectiveBlocks }
      : opts.customFolderBlocks
        ? { id: 'custom', levelName: 'Class', blocks: effectiveBlocks, sampleValues: {} }
        : undefined;
    const fields = getLevelFieldBlocks(effectiveBlocks);
    const promptFields =
      fields.length > 0 ? fields : [{ id: 'fallback', kind: 'field' as const, key: 'name', label: 'Name' }];

    const previewCode = [
      ...opts.ancestorPath.map((n) => String(n.index)),
      opts.indexVal || '1',
    ].join(codeSeparator);

    const previewName = effectiveLevel
      ? sanitizeWindowsName(
          renderBlocks(effectiveBlocks, {
            code: previewCode,
            separator: codeSeparator,
            nodePath: [
              ...opts.ancestorPath,
              {
                name: extractPrimaryNodeName(effectiveLevel, opts.fieldValues, ''),
                fieldValues: opts.fieldValues,
              },
            ],
            fieldValues: opts.fieldValues,
            fallbackName: opts.fieldValues.name ?? '',
          }),
          previewCode
        )
      : `${previewCode} ${opts.fieldValues.name ?? ''}`;

    return (
      <div
        className="my-1.5 space-y-2 rounded-lg border border-indigo-500/40 bg-slate-900/95 p-2.5"
        style={{ marginLeft: `${opts.depth * 12}px` }}
      >
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold tracking-wider text-indigo-300 uppercase">
            {opts.mode === 'add' ? 'Add' : 'Edit'} {level?.levelName ?? 'Class'}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={opts.onCommit}
              className="rounded bg-emerald-600/20 p-1 text-emerald-300 hover:bg-emerald-600/30"
              title="Save"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={opts.onCancel}
              className="rounded p-1 text-slate-400 hover:bg-slate-800"
              title="Cancel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-12 gap-1.5">
          <div className="col-span-3">
            <label className="mb-0.5 block text-[10px] text-slate-400">No.</label>
            <input
              type="number"
              min={0}
              value={opts.indexVal}
              onChange={(e) => opts.onChangeIndex(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  opts.onCommit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  opts.onCancel();
                }
              }}
              className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="col-span-9 space-y-1.5">
            {promptFields.map((field, idx) => (
              <div key={field.key}>
                <label className="mb-0.5 block text-[10px] text-slate-400">
                  {field.label}
                </label>
                <input
                  type="text"
                  autoFocus={idx === 0}
                  placeholder={`Enter ${field.label}...`}
                  value={opts.fieldValues[field.key] ?? ''}
                  onChange={(e) => opts.onChangeField(field.key, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      opts.onCommit();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      opts.onCancel();
                    }
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            ))}
          </div>
        </div>

        {opts.parentId === null && (
          <div>
            <label className="mb-0.5 block text-[10px] text-slate-400">
              Folder Schema
            </label>
            <select
              value={opts.schemaIdVal}
              onChange={(e) => opts.onChangeSchemaId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  opts.onCancel();
                }
              }}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {schemas.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <AutoMatchEditor
          compact
          rule={opts.autoMatchVal}
          onChange={opts.onChangeAutoMatch}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              opts.onCommit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              opts.onCancel();
            }
          }}
        />

        <div className="truncate rounded bg-slate-950/80 px-2 py-1 font-mono text-[10px] text-emerald-300">
          Folder: {previewName}
        </div>
      </div>
    );
  };

  const renderNodes = (
    nodes: ClassNode[],
    prefix: string[],
    ancestorPath: ClassNode[],
    depth: number
  ) =>
    nodes
      .filter((node) => !visibleNodeIds || visibleNodeIds.has(node.id))
      .map((node) => {
      const codeParts = [...prefix, String(node.index)];
      const code = codeParts.join(codeSeparator);
      const currentPath = [...ancestorPath, node];
      const hasChildren = node.children.length > 0;
      const open = isExpanded(node.id);
      const isSelected = selectedNodeId === node.id;
      const stagedCount = stagedCountsByNode[node.id] ?? 0;
      const isDragOver = dragOverNodeId === node.id;
      const isEditing = editingNodeId === node.id;
      const dropZone =
        nodeDropHint?.targetId === node.id ? nodeDropHint.zone : null;

      const branchSchema = getSchemaForNodePath(workspace, currentPath);
      const childLevel = branchSchema
        ? getFolderLevelConfig(branchSchema, depth + 1)
        : undefined;

      return (
        <div key={node.id}>
          {isEditing ? (
            renderGuidedForm({
              mode: 'edit',
              parentId: node.parentId,
              depth,
              indexVal: editIndex,
              onChangeIndex: setEditIndex,
              schemaIdVal: editSchemaId,
              onChangeSchemaId: setEditSchemaId,
              fieldValues: editFieldValues,
              onChangeField: (k, v) =>
                setEditFieldValues((prev) => ({ ...prev, [k]: v })),
              autoMatchVal: editAutoMatch,
              onChangeAutoMatch: setEditAutoMatch,
              ancestorPath,
              editingNode: node,
              customFolderBlocks: node.customFolderBlocks,
              onCommit: () => commitEdit(node),
              onCancel: () => setEditingNodeId(null),
            })
          ) : (
            <div
              draggable={!isEditing}
              onDragStart={(e) => {
                e.stopPropagation();
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(CLASS_NODE_DRAG_MIME, node.id);
                setDraggingNodeId(node.id);
              }}
              onDragEnd={() => {
                setDraggingNodeId(null);
                setNodeDropHint(null);
                setRootDropActive(false);
              }}
              onClick={() => onSelectNode(node.id, true)}
              data-tree-node-id={node.id}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(CLASS_NODE_DRAG_MIME)) {
                  if (draggingNodeId === node.id) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
                  const zone: 'before' | 'inside' | 'after' =
                    ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
                  setRootDropActive(false);
                  if (
                    nodeDropHint?.targetId !== node.id ||
                    nodeDropHint.zone !== zone
                  ) {
                    setNodeDropHint({ targetId: node.id, zone });
                  }
                  return;
                }

                const acceptsStaged = e.dataTransfer.types.includes(STAGED_DRAG_MIME);
                const acceptsOsFiles = e.dataTransfer.types.includes('Files');
                if (!acceptsStaged && !acceptsOsFiles) return;
                e.preventDefault();
                e.stopPropagation();
                if (dragOverNodeId !== node.id) {
                  setDragOverNodeId(node.id);
                }
              }}
              onDragLeave={(e) => {
                e.stopPropagation();
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (dragOverNodeId === node.id) {
                  setDragOverNodeId(null);
                }
                if (nodeDropHint?.targetId === node.id) {
                  setNodeDropHint(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const activeZone =
                  nodeDropHint?.targetId === node.id ? nodeDropHint.zone : 'inside';
                setDragOverNodeId(null);
                setNodeDropHint(null);
                setRootDropActive(false);

                const draggedNodeId = e.dataTransfer.getData(CLASS_NODE_DRAG_MIME);
                if (draggedNodeId && draggedNodeId !== node.id) {
                  if (activeZone === 'inside') {
                    setExpanded((prev) => ({ ...prev, [node.id]: true }));
                    onMoveNode(draggedNodeId, node.id, { placement: 'inside' });
                  } else {
                    onMoveNode(draggedNodeId, node.parentId, {
                      placement: activeZone,
                      targetSiblingId: node.id,
                    });
                  }
                  return;
                }

                const stagedPayload = e.dataTransfer.getData(STAGED_DRAG_MIME);
                if (stagedPayload) {
                  try {
                    const ids = JSON.parse(stagedPayload) as string[];
                    if (Array.isArray(ids) && ids.length > 0) {
                      onSelectNode(node.id);
                      onDropStagedIdsOnNode(node.id, ids);
                      return;
                    }
                  } catch {
                    // Ignore malformed internal drag payload
                  }
                }

                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  onSelectNode(node.id);
                  onDropFilesOnNode(node.id, e.dataTransfer.files);
                }
              }}
              className={`group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors ${
                draggingNodeId === node.id ? 'opacity-45' : ''
              } ${
                dropZone === 'inside' || isDragOver
                  ? 'border border-dashed border-emerald-400 bg-emerald-500/15 text-emerald-200'
                  : dropZone === 'before'
                    ? 'border-t-2 border-indigo-400 bg-indigo-500/10'
                    : dropZone === 'after'
                      ? 'border-b-2 border-indigo-400 bg-indigo-500/10'
                      : isSelected
                        ? 'bg-indigo-500/20 text-indigo-100 ring-1 ring-indigo-500/40'
                        : 'text-slate-300 hover:bg-slate-800/70'
              }`}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node.id);
                }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-700/60 ${
                  hasChildren ? 'text-slate-400' : 'invisible'
                }`}
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>

              <Folder
                className={`h-3.5 w-3.5 shrink-0 ${
                  isSelected ? 'text-indigo-400' : 'text-amber-400/80'
                }`}
              />

              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
                {code}
              </span>

              <span className="min-w-0 flex-1 truncate font-medium">{node.name}</span>

              {hasAutoMatchRule(node.autoMatch) && (
                <span
                  className="inline-flex shrink-0 items-center rounded bg-indigo-500/15 px-1 py-0.5 text-indigo-300 ring-1 ring-indigo-500/30"
                  title={`Auto-Route: ${formatAutoMatchSummary(node.autoMatch)}`}
                >
                  <Sparkles className="h-2.5 w-2.5" />
                </span>
              )}

              {(depth === 0 || node.customFolderBlocks || node.customFileBlocks || node.schemaId) &&
                branchSchema && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSchemaBuilder(branchSchema.id, node.id);
                    }}
                    className={`hidden shrink-0 rounded px-1.5 py-0.5 text-[9px] group-hover:inline-block ${
                      node.customFolderBlocks || node.customFileBlocks
                        ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                        : 'bg-slate-800/90 text-slate-400 hover:text-indigo-300'
                    }`}
                    title="Open class schema rules in Schema Builder"
                  >
                    {node.customFolderBlocks || node.customFileBlocks
                      ? 'Custom Schema'
                      : branchSchema.name}
                  </button>
                )}

              {stagedCount > 0 && (
                <span className="shrink-0 rounded-full bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  {stagedCount}
                </span>
              )}

              <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startAdd(node.id, node.children);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                  title={`Add ${childLevel?.levelName ?? 'subclass'}`}
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startEdit(node);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                  title="Edit"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteNode(node.id);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                  title="Delete class"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {addingParentId === node.id &&
            renderGuidedForm({
              mode: 'add',
              parentId: node.id,
              depth: depth + 1,
              indexVal: newIndex,
              onChangeIndex: setNewIndex,
              schemaIdVal: newSchemaId,
              onChangeSchemaId: setNewSchemaId,
              fieldValues: newFieldValues,
              onChangeField: (k, v) =>
                setNewFieldValues((prev) => ({ ...prev, [k]: v })),
              autoMatchVal: newAutoMatch,
              onChangeAutoMatch: setNewAutoMatch,
              ancestorPath: currentPath,
              onCommit: () => commitAdd(node.id),
              onCancel: () => setAddingParentId(null),
            })}

          {hasChildren && open && renderNodes(node.children, codeParts, currentPath, depth + 1)}
        </div>
      );
    });

  return (
    <aside className="flex h-full flex-col border-r border-slate-800 bg-slate-900/60">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2.5">
        <div>
          <h2 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
            Tree View
          </h2>
          <p className="text-[11px] text-slate-500">Drop files or queued items here</p>
        </div>
        <div className="flex items-center gap-1.5">
          {(onImportProgress || onImportFolderAsClass || onImportAsBaseFolder) && (
            <div ref={importMenuRef} className="relative">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  if (isBusy) return;
                  if (hasMultipleImportActions) {
                    setIsImportMenuOpen((v) => !v);
                  } else {
                    onImportProgress?.();
                  }
                }}
                data-keytip="I"
                data-keytip-label="Import / Merge"
                title="Import folder as class, new base folder, or merge into current base folder..."
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <FolderInput className="h-3.5 w-3.5 text-indigo-400" />
                <span>Import</span>
                {hasMultipleImportActions && (
                  <ChevronDown className="h-3 w-3 text-slate-400" />
                )}
              </button>

              {isImportMenuOpen && (
                <div
                  role="menu"
                  className="absolute top-full right-0 z-40 mt-1 w-60 rounded-lg border border-slate-700 bg-slate-900 py-1 text-xs text-slate-200 shadow-2xl"
                >
                  {onImportFolderAsClass && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsImportMenuOpen(false);
                        onImportFolderAsClass();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-indigo-600/25 hover:text-white"
                    >
                      <FolderPlus className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <div>
                        <div className="font-medium">Import Folder as Class...</div>
                        <div className="text-[10px] text-slate-400">
                          Add selected folder into tree
                        </div>
                      </div>
                    </button>
                  )}
                  {onImportAsBaseFolder && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsImportMenuOpen(false);
                        onImportAsBaseFolder();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-indigo-600/25 hover:text-white"
                    >
                      <Layers className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <div>
                        <div className="font-medium">Import as Base Folder...</div>
                        <div className="text-[10px] text-slate-400">
                          Create new Base Folder from root
                        </div>
                      </div>
                    </button>
                  )}
                  {onImportProgress && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsImportMenuOpen(false);
                        onImportProgress();
                      }}
                      className="flex w-full items-center gap-2 border-t border-slate-800 px-3 py-1.5 text-left hover:bg-indigo-600/25 hover:text-white"
                    >
                      <FolderInput className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                      <div>
                        <div className="font-medium">Merge Base Folder...</div>
                        <div className="text-[10px] text-slate-400">
                          Merge indexed classes into current base
                        </div>
                      </div>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => startAdd(null, tree)}
            data-keytip="A"
            data-keytip-label="Add Root Class"
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Class
          </button>
        </div>
      </div>

      {tree.length > 0 && (
        <div className="border-b border-slate-800/80 px-2.5 py-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={treeSearch}
              onChange={(e) => setTreeSearch(e.target.value)}
              data-keytip="T"
              data-keytip-action="focus"
              data-keytip-label="Search Classes"
              placeholder="Search classes..."
              className="w-full rounded border border-slate-800 bg-slate-950 py-1 pr-6 pl-7 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            {treeSearch && (
              <button
                type="button"
                onClick={() => setTreeSearch('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <div
        tabIndex={0}
        onKeyDown={handleTreeKeyDown}
        data-keyboard-region="class-tree"
        data-keytip="N"
        data-keytip-action="focus"
        data-keytip-label="Navigate Tree"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(CLASS_NODE_DRAG_MIME)) return;
          e.preventDefault();
          setNodeDropHint(null);
          setRootDropActive(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setRootDropActive(false);
          }
        }}
        onDrop={(e) => {
          const draggedNodeId = e.dataTransfer.getData(CLASS_NODE_DRAG_MIME);
          setRootDropActive(false);
          setNodeDropHint(null);
          if (!draggedNodeId) return;
          e.preventDefault();
          onMoveNode(draggedNodeId, null, { placement: 'inside' });
        }}
        className={`flex-1 overflow-y-auto p-2 focus:outline-none ${
          rootDropActive ? 'bg-indigo-500/5 ring-1 ring-inset ring-indigo-500/40' : ''
        }`}
      >
        {addingParentId === 'ROOT' &&
          renderGuidedForm({
            mode: 'add',
            parentId: null,
            depth: 0,
            indexVal: newIndex,
            onChangeIndex: setNewIndex,
            schemaIdVal: newSchemaId,
            onChangeSchemaId: setNewSchemaId,
            fieldValues: newFieldValues,
            onChangeField: (k, v) =>
              setNewFieldValues((prev) => ({ ...prev, [k]: v })),
            autoMatchVal: newAutoMatch,
            onChangeAutoMatch: setNewAutoMatch,
            ancestorPath: [],
            onCommit: () => commitAdd(null),
            onCancel: () => setAddingParentId(null),
          })}

        {tree.length === 0 && addingParentId === null ? (
          <div className="mt-6 rounded-lg border border-dashed border-slate-700 bg-slate-950/50 p-4 text-center">
            <p className="text-xs font-medium text-slate-300">No classes defined yet</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Create your first top-level class or customize your folder &amp; file layout
              in Schema Builder.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => startAdd(null, tree)}
                className="inline-flex items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <Plus className="h-3.5 w-3.5" />
                Create First Class
              </button>
              <button
                type="button"
                onClick={() => onOpenSchemaBuilder()}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Open Schema Builder
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">{renderNodes(tree, [], [], 0)}</div>
        )}
      </div>
    </aside>
  );
}
