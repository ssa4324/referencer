import { useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  GripVertical,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { findNodePath } from '../../core/hierarchy';
import { stripNodeIndexPrefixFromOrig } from '../../core/routing';
import {
  getLevelFieldBlocks,
  renderFileNameFromSchema,
  renderFolderNameFromSchema,
  renderSchemaPreviewTree,
  resolveEffectiveFileBlocks,
  resolveEffectiveFolderBlocks,
  slugifyFieldKey,
} from '../../core/schema';
import type {
  ClassNode,
  OrigFormatMode,
  OrigPeriodStyle,
  OrigSeparatorMode,
  PeriodFormatStyle,
  SchemaBlock,
  SchemaFolderLevel,
  SchemaTemplate,
  WorkspaceConfig,
} from '../../core/types';
import { AutoMatchEditor } from './AutoMatchEditor';

export type SchemaBuilderMode = 'classes' | 'presets';

interface AncestorFieldOption {
  levelIndex: number;
  fieldKey?: string;
  label: string;
}

interface SchemaBuilderProps {
  workspace: WorkspaceConfig;
  selectedNodeId: string | null;
  activeSchemaId: string;
  builderMode: SchemaBuilderMode;
  sampleOrigName?: string;
  onChangeBuilderMode: (mode: SchemaBuilderMode) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectSchema: (schemaId: string) => void;
  onSaveSchemas: (schemas: SchemaTemplate[]) => void;
  onUpdateNodeSchema: (
    nodeId: string,
    patch: Partial<
      Pick<ClassNode, 'schemaId' | 'customFolderBlocks' | 'customFileBlocks' | 'autoMatch'>
    >
  ) => void;
}

function createEmptySchema(index: number): SchemaTemplate {
  return {
    id: crypto.randomUUID(),
    name: `Schema ${index}`,
    folderLevels: [
      {
        id: crypto.randomUUID(),
        levelName: 'Category',
        blocks: [
          { id: crypto.randomUUID(), kind: 'number' },
          { id: crypto.randomUUID(), kind: 'text', value: '. ' },
          { id: crypto.randomUUID(), kind: 'field', key: 'name', label: 'Name' },
        ],
        sampleValues: { name: 'Category' },
      },
      {
        id: crypto.randomUUID(),
        levelName: 'Subfolder',
        blocks: [
          { id: crypto.randomUUID(), kind: 'number' },
          { id: crypto.randomUUID(), kind: 'text', value: ' - ' },
          { id: crypto.randomUUID(), kind: 'field', key: 'sub_name', label: 'Subfolder Name' },
        ],
        sampleValues: { sub_name: 'Item' },
      },
    ],
    fileBlocks: [
      { id: crypto.randomUUID(), kind: 'number', padding: 1 },
      { id: crypto.randomUUID(), kind: 'text', value: ' - ' },
      {
        id: crypto.randomUUID(),
        kind: 'orig',
        format: 'smart',
        separator: 'preserve',
      },
    ],
    fileSampleValues: {},
  };
}

function cloneBlocksWithNewIds(blocks: SchemaBlock[]): SchemaBlock[] {
  return blocks.map((b) => ({ ...b, id: crypto.randomUUID() }));
}

function reorderBlocks(
  blocks: SchemaBlock[],
  fromIdx: number,
  toIdx: number
): SchemaBlock[] {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= blocks.length) {
    return blocks;
  }
  const copy = [...blocks];
  const [item] = copy.splice(fromIdx, 1);
  const boundedTarget = Math.min(toIdx, copy.length);
  copy.splice(boundedTarget, 0, item);
  return copy;
}

const PERIOD_STYLE_OPTIONS: Array<{ value: PeriodFormatStyle; label: string }> = [
  { value: 'dash', label: 'Apr-26 · FY25-26' },
  { value: 'apostrophe', label: "Apr'26 · FY25-26" },
  { value: 'spaced-fy', label: 'Apr-26 · FY 25-26' },
  { value: 'compact', label: 'Apr26 · FY25-26' },
];

export function SchemaBuilder({
  workspace,
  selectedNodeId,
  activeSchemaId,
  builderMode,
  sampleOrigName,
  onChangeBuilderMode,
  onSelectNode,
  onSelectSchema,
  onSaveSchemas,
  onUpdateNodeSchema,
}: SchemaBuilderProps) {
  const { schemas, codeSeparator, tree } = workspace;

  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  const [dragInfo, setDragInfo] = useState<{ stripKey: string; fromIdx: number } | null>(
    null
  );
  const [hoverTarget, setHoverTarget] = useState<{
    stripKey: string;
    toIdx: number;
  } | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [editingFieldDraft, setEditingFieldDraft] = useState('');
  const fieldRenameDoneRef = useRef(false);
  const [previewNowMs] = useState(() => Date.now());

  const activeSchema = schemas.find((s) => s.id === activeSchemaId) ?? schemas[0];
  if (!activeSchema) return null;

  const updateActiveSchema = (updater: (prev: SchemaTemplate) => SchemaTemplate) => {
    const next = schemas.map((s) => (s.id === activeSchema.id ? updater(s) : s));
    onSaveSchemas(next);
  };

  const handleAddSchema = () => {
    const created = createEmptySchema(schemas.length + 1);
    onSaveSchemas([...schemas, created]);
    onSelectSchema(created.id);
    onChangeBuilderMode('presets');
  };

  const handleDuplicateSchema = () => {
    const rawClone = structuredClone(activeSchema);
    const clone: SchemaTemplate = {
      ...rawClone,
      id: crypto.randomUUID(),
      name: `${activeSchema.name} (Copy)`,
      folderLevels: rawClone.folderLevels.map((lvl) => ({
        ...lvl,
        id: crypto.randomUUID(),
        blocks: cloneBlocksWithNewIds(lvl.blocks),
      })),
      fileBlocks: cloneBlocksWithNewIds(rawClone.fileBlocks),
    };
    onSaveSchemas([...schemas, clone]);
    onSelectSchema(clone.id);
  };

  const handleDeleteSchema = () => {
    if (schemas.length <= 1) return;
    const filtered = schemas.filter((s) => s.id !== activeSchema.id);
    onSaveSchemas(filtered);
    onSelectSchema(filtered[0].id);
  };

  const updateFolderLevel = (
    levelId: string,
    updater: (lvl: SchemaFolderLevel) => SchemaFolderLevel
  ) => {
    updateActiveSchema((schema) => ({
      ...schema,
      folderLevels: schema.folderLevels.map((lvl) =>
        lvl.id === levelId ? updater(lvl) : lvl
      ),
    }));
  };

  const addFolderLevel = () => {
    const num = activeSchema.folderLevels.length + 1;
    const key = `level_${num}_name`;
    const newLevel: SchemaFolderLevel = {
      id: crypto.randomUUID(),
      levelName: `Level ${num}`,
      blocks: [
        { id: crypto.randomUUID(), kind: 'number' },
        { id: crypto.randomUUID(), kind: 'text', value: ' ' },
        { id: crypto.randomUUID(), kind: 'field', key, label: `Level ${num} Name` },
      ],
      sampleValues: { [key]: `Item ${num}` },
    };
    updateActiveSchema((schema) => ({
      ...schema,
      folderLevels: [...schema.folderLevels, newLevel],
    }));
  };

  const removeFolderLevel = (levelId: string) => {
    if (activeSchema.folderLevels.length <= 1) return;
    updateActiveSchema((schema) => {
      const removedIdx = schema.folderLevels.findIndex((l) => l.id === levelId);
      if (removedIdx === -1) return schema;
      const remapAncestorRefs = (blocks: SchemaBlock[]): SchemaBlock[] =>
        blocks.flatMap((b): SchemaBlock[] => {
          if (b.kind !== 'ancestor_field') return [b];
          if (b.levelIndex === removedIdx) return [];
          if (b.levelIndex > removedIdx) {
            return [{ ...b, levelIndex: b.levelIndex - 1 }];
          }
          return [b];
        });
      return {
        ...schema,
        folderLevels: schema.folderLevels
          .filter((l) => l.id !== levelId)
          .map((l) => ({ ...l, blocks: remapAncestorRefs(l.blocks) })),
        fileBlocks: remapAncestorRefs(schema.fileBlocks),
      };
    });
  };

  const renamePresetFieldBlock = (
    levelIdx: number | 'file',
    blockId: string,
    fieldKey: string,
    nextLabelRaw: string
  ) => {
    const nextLabel = nextLabelRaw.trim();
    if (!nextLabel) return;

    updateActiveSchema((schema) => {
      const updateBlocks = (blocks: SchemaBlock[], currentIdx: number | 'file') =>
        blocks.map((b) => {
          if (currentIdx === levelIdx && b.id === blockId && b.kind === 'field') {
            return { ...b, label: nextLabel };
          }
          if (
            typeof levelIdx === 'number' &&
            b.kind === 'ancestor_field' &&
            b.levelIndex === levelIdx &&
            b.fieldKey === fieldKey
          ) {
            return { ...b, label: nextLabel };
          }
          return b;
        });

      return {
        ...schema,
        folderLevels: schema.folderLevels.map((lvl, idx) => ({
          ...lvl,
          blocks: updateBlocks(lvl.blocks, idx),
        })),
        fileBlocks: updateBlocks(schema.fileBlocks, 'file'),
      };
    });
  };

  const renderBlockStrip = (opts: {
    stripKey: string;
    blocks: SchemaBlock[];
    onChangeBlocks: (next: SchemaBlock[]) => void;
    isFileLevel: boolean;
    ancestorOptions: AncestorFieldOption[];
    onAppendBlock: (
      block: SchemaBlock,
      defaultSample?: { key: string; value: string }
    ) => void;
    onRenameField: (blockId: string, fieldKey: string, nextLabel: string) => void;
  }) => {
    const {
      stripKey,
      blocks,
      onChangeBlocks,
      isFileLevel,
      ancestorOptions,
      onAppendBlock,
      onRenameField,
    } = opts;
    const isMenuOpen = openMenuKey === stripKey;
    const draftText = customDrafts[stripKey] ?? '';

    const closeMenu = () => setOpenMenuKey(null);

    const appendAndClose = (
      block: SchemaBlock,
      sample?: { key: string; value: string }
    ) => {
      onAppendBlock(block, sample);
      closeMenu();
    };

    const addCustomField = () => {
      const label = draftText.trim();
      if (!label) return;
      const existingKeys = new Set(
        blocks
          .filter((b): b is Extract<SchemaBlock, { kind: 'field' }> => b.kind === 'field')
          .map((b) => b.key)
      );
      const baseKey = slugifyFieldKey(label);
      let uniqueKey = baseKey;
      let suffix = 2;
      while (existingKeys.has(uniqueKey)) {
        uniqueKey = `${baseKey}_${suffix}`;
        suffix += 1;
      }
      appendAndClose(
        { id: crypto.randomUUID(), kind: 'field', key: uniqueKey, label },
        { key: uniqueKey, value: label }
      );
      setCustomDrafts((prev) => ({ ...prev, [stripKey]: '' }));
    };

    const addCustomText = () => {
      if (!draftText) return;
      appendAndClose({ id: crypto.randomUUID(), kind: 'text', value: draftText });
      setCustomDrafts((prev) => ({ ...prev, [stripKey]: '' }));
    };

    return (
      <div className="relative">
        <div
          onDragOver={(e) => {
            if (!dragInfo || dragInfo.stripKey !== stripKey) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onDrop={(e) => {
            if (!dragInfo || dragInfo.stripKey !== stripKey) return;
            e.preventDefault();
            e.stopPropagation();
            const toIdx =
              hoverTarget?.stripKey === stripKey ? hoverTarget.toIdx : blocks.length - 1;
            onChangeBlocks(reorderBlocks(blocks, dragInfo.fromIdx, toIdx));
            setDragInfo(null);
            setHoverTarget(null);
          }}
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 p-2"
        >
          {blocks.length === 0 && (
            <span className="text-[11px] text-slate-500">Empty — click + to add</span>
          )}

          {blocks.map((block, idx) => {
            let pillStyle = 'border-slate-700 bg-slate-900 text-slate-200';
            let pillLabel = '';

            if (block.kind === 'number') {
              pillStyle = 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200';
              const pad = block.padding ?? 1;
              pillLabel =
                isFileLevel && pad > 1
                  ? `Index Number (${String(1).padStart(pad, '0')})`
                  : 'Index Number';
            } else if (block.kind === 'field') {
              pillStyle = 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200';
              pillLabel = `Prompt: ${block.label}`;
            } else if (block.kind === 'ancestor_field') {
              pillStyle = 'border-amber-500/40 bg-amber-500/15 text-amber-200';
              pillLabel = `From L${block.levelIndex + 1}: ${block.label}`;
            } else if (block.kind === 'seq') {
              pillStyle = 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200';
              pillLabel = `Index (${String(1).padStart(block.padding, '0')})`;
            } else if (block.kind === 'orig') {
              pillStyle = 'border-sky-500/40 bg-sky-500/15 text-sky-200';
              pillLabel = 'Original File Name';
            } else if (block.kind === 'period') {
              pillStyle = 'border-teal-500/40 bg-teal-500/15 text-teal-200';
              pillLabel = 'Period';
            } else if (block.kind === 'date') {
              pillStyle = 'border-purple-500/40 bg-purple-500/15 text-purple-200';
              pillLabel = 'File Date';
            }

            const blockEditKey = `${stripKey}::${block.id}`;
            const isDragged =
              dragInfo?.stripKey === stripKey && dragInfo.fromIdx === idx;
            const isDropHere =
              hoverTarget?.stripKey === stripKey &&
              hoverTarget.toIdx === idx &&
              dragInfo?.fromIdx !== idx;

            return (
              <div
                key={block.id}
                draggable={editingTextId !== blockEditKey && editingFieldId !== blockEditKey}
                onDragStart={(e) => {
                  e.stopPropagation();
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', block.id);
                  setDragInfo({ stripKey, fromIdx: idx });
                }}
                onDragOver={(e) => {
                  if (!dragInfo || dragInfo.stripKey !== stripKey) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (hoverTarget?.stripKey !== stripKey || hoverTarget.toIdx !== idx) {
                    setHoverTarget({ stripKey, toIdx: idx });
                  }
                }}
                onDrop={(e) => {
                  if (!dragInfo || dragInfo.stripKey !== stripKey) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onChangeBlocks(reorderBlocks(blocks, dragInfo.fromIdx, idx));
                  setDragInfo(null);
                  setHoverTarget(null);
                }}
                onDragEnd={() => {
                  setDragInfo(null);
                  setHoverTarget(null);
                }}
                className={`group inline-flex cursor-grab items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition active:cursor-grabbing ${pillStyle} ${
                  isDragged ? 'opacity-40' : ''
                } ${isDropHere ? 'ring-2 ring-indigo-400' : ''}`}
                title="Drag to reorder"
              >
                <GripVertical className="h-3 w-3 shrink-0 opacity-45 group-hover:opacity-90" />

                {block.kind === 'text' ? (
                  <input
                    type="text"
                    value={block.value}
                    onFocus={() => setEditingTextId(blockEditKey)}
                    onBlur={() => setEditingTextId(null)}
                    onChange={(e) => {
                      const next = blocks.map((b) =>
                        b.id === block.id ? { ...b, value: e.target.value } : b
                      );
                      onChangeBlocks(next);
                    }}
                    style={{ width: `${Math.max(2.6, block.value.length + 1.2)}ch` }}
                    className="rounded border-b border-dashed border-slate-500/60 bg-transparent px-1 font-mono text-[11px] text-slate-100 hover:bg-black/25 focus:border-indigo-400 focus:bg-slate-950 focus:outline-none"
                    title="Click to edit fixed text / separator"
                  />
                ) : block.kind === 'field' ? (
                  editingFieldId === blockEditKey ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingFieldDraft}
                      onChange={(e) => setEditingFieldDraft(e.target.value)}
                      onBlur={() => {
                        if (fieldRenameDoneRef.current) return;
                        fieldRenameDoneRef.current = true;
                        onRenameField(block.id, block.key, editingFieldDraft);
                        setEditingFieldId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (fieldRenameDoneRef.current) return;
                          fieldRenameDoneRef.current = true;
                          onRenameField(block.id, block.key, editingFieldDraft);
                          setEditingFieldId(null);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          fieldRenameDoneRef.current = true;
                          setEditingFieldId(null);
                        }
                      }}
                      style={{
                        width: `${Math.max(8, editingFieldDraft.length + 2)}ch`,
                      }}
                      className="rounded bg-slate-950 px-1.5 py-0.5 text-[11px] text-emerald-100 ring-1 ring-emerald-400 focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        fieldRenameDoneRef.current = false;
                        setEditingFieldId(blockEditKey);
                        setEditingFieldDraft(block.label);
                      }}
                      className="inline-flex items-center gap-1 hover:underline"
                      title="Click to rename prompt field"
                    >
                      <span>{pillLabel}</span>
                      <Pencil className="h-2.5 w-2.5 opacity-60" />
                    </button>
                  )
                ) : (
                  <span>{pillLabel}</span>
                )}

                {(block.kind === 'seq' || (block.kind === 'number' && isFileLevel)) && (
                  <select
                    value={block.padding ?? 1}
                    onChange={(e) => {
                      const pad = Number(e.target.value);
                      onChangeBlocks(
                        blocks.map((b) =>
                          b.id === block.id ? { ...b, padding: pad } : b
                        )
                      );
                    }}
                    className="ml-0.5 rounded bg-black/30 px-1 py-0.5 text-[10px] focus:outline-none"
                    title="Number padding"
                  >
                    <option value={1}>1</option>
                    <option value={2}>01</option>
                    <option value={3}>001</option>
                    <option value={4}>0001</option>
                  </select>
                )}

                {block.kind === 'orig' && (
                  <>
                    <select
                      value={block.format ?? 'raw'}
                      onChange={(e) => {
                        const nextFormat = e.target.value as OrigFormatMode;
                        onChangeBlocks(
                          blocks.map((b) =>
                            b.id === block.id && b.kind === 'orig'
                              ? {
                                  ...b,
                                  format: nextFormat,
                                  separator: b.separator ?? 'preserve',
                                }
                              : b
                          )
                        );
                      }}
                      className="ml-0.5 rounded bg-black/30 px-1 py-0.5 text-[10px] text-sky-100 focus:outline-none"
                      title="Auto-format original filename"
                    >
                      <option value="raw">Exact</option>
                      <option value="smart">Smart Clean</option>
                      <option value="title">Title Case</option>
                      <option value="sentence">Sentence</option>
                      <option value="lower">lowercase</option>
                      <option value="upper">UPPERCASE</option>
                    </select>

                    {((block.format ?? 'raw') !== 'raw' ||
                      (block.separator ?? 'preserve') !== 'preserve') && (
                      <select
                        value={block.separator ?? 'preserve'}
                        onChange={(e) => {
                          const nextSep = e.target.value as OrigSeparatorMode;
                          onChangeBlocks(
                            blocks.map((b) =>
                              b.id === block.id && b.kind === 'orig'
                                ? { ...b, separator: nextSep }
                                : b
                            )
                          );
                        }}
                        className="rounded bg-black/30 px-1 py-0.5 text-[10px] text-sky-100 focus:outline-none"
                        title="Original filename word separator"
                      >
                        <option value="preserve">Keep Sep</option>
                        <option value="space">Space</option>
                        <option value="dash">Dash (-)</option>
                        <option value="underscore">Under (_)</option>
                      </select>
                    )}

                    {(block.format ?? 'raw') !== 'raw' &&
                      !blocks.some((b) => b.kind === 'period') && (
                        <select
                          value={block.periodStyle ?? 'preserve'}
                          onChange={(e) => {
                            const nextStyle = e.target.value as OrigPeriodStyle;
                            onChangeBlocks(
                              blocks.map((b) =>
                                b.id === block.id && b.kind === 'orig'
                                  ? { ...b, periodStyle: nextStyle }
                                  : b
                              )
                            );
                          }}
                          className="rounded bg-black/30 px-1 py-0.5 text-[10px] text-teal-200 focus:outline-none"
                          title="Style for inline FY / Month period tokens kept inside Original File Name"
                        >
                          <option value="preserve">Keep Period</option>
                          {PERIOD_STYLE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      )}
                  </>
                )}

                {block.kind === 'period' && (
                  <select
                    value={block.style ?? 'dash'}
                    onChange={(e) => {
                      const nextStyle = e.target.value as PeriodFormatStyle;
                      onChangeBlocks(
                        blocks.map((b) =>
                          b.id === block.id && b.kind === 'period'
                            ? { ...b, style: nextStyle }
                            : b
                        )
                      );
                    }}
                    className="ml-0.5 rounded bg-black/30 px-1 py-0.5 text-[10px] text-teal-100 focus:outline-none"
                    title="Format style for extracted period (FY, Month-Year, Quarter)"
                  >
                    {PERIOD_STYLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() =>
                    onChangeBlocks(blocks.filter((b) => b.id !== block.id))
                  }
                  className="ml-0.5 rounded p-0.5 opacity-50 hover:bg-rose-500/20 hover:text-rose-200 hover:opacity-100"
                  title="Remove block"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => setOpenMenuKey(isMenuOpen ? null : stripKey)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md border text-xs transition ${
              isMenuOpen
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-dashed border-slate-700 bg-slate-900/70 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-200'
            }`}
            title="Add block"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {isMenuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={closeMenu} />
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape') closeMenu();
              }}
              className="relative z-20 mt-2 space-y-2.5 rounded-xl border border-slate-700 bg-slate-900 p-3 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                  Add Block
                </span>
                <button
                  type="button"
                  onClick={closeMenu}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    appendAndClose(
                      isFileLevel
                        ? { id: crypto.randomUUID(), kind: 'number', padding: 1 }
                        : { id: crypto.randomUUID(), kind: 'number' }
                    )
                  }
                  className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                >
                  Index Number
                </button>

                {isFileLevel && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        appendAndClose({
                          id: crypto.randomUUID(),
                          kind: 'orig',
                          format: 'smart',
                          separator: 'preserve',
                        })
                      }
                      className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
                    >
                      Original File Name
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        appendAndClose({
                          id: crypto.randomUUID(),
                          kind: 'period',
                          style: 'dash',
                        })
                      }
                      title="Extract FY 25-26, Apr-26, Apr'26, or Q1-Q4 from the original filename into its own block"
                      className="rounded-md border border-teal-500/40 bg-teal-500/15 px-2.5 py-1 text-[11px] font-medium text-teal-200 hover:bg-teal-500/25"
                    >
                      Period
                    </button>
                  </>
                )}

                {ancestorOptions.map((opt, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() =>
                      appendAndClose({
                        id: crypto.randomUUID(),
                        kind: 'ancestor_field',
                        levelIndex: opt.levelIndex,
                        fieldKey: opt.fieldKey,
                        label: opt.label,
                      })
                    }
                    className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
                  >
                    From L{opt.levelIndex + 1}: {opt.label}
                  </button>
                ))}
              </div>

              <div className="border-t border-slate-800 pt-2">
                <div className="mb-1.5 text-[10px] font-medium text-slate-400">
                  Custom Block
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    value={draftText}
                    onChange={(e) =>
                      setCustomDrafts((prev) => ({
                        ...prev,
                        [stripKey]: e.target.value,
                      }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addCustomField();
                    }}
                    placeholder="Type label or separator (e.g. Year, Client, - )..."
                    className="min-w-[180px] flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!draftText.trim()}
                    onClick={addCustomField}
                    className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    Prompt Field
                  </button>
                  <button
                    type="button"
                    disabled={!draftText}
                    onClick={addCustomText}
                    className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                  >
                    Fixed Text
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-slate-500">Quick separators:</span>
                  {[
                    { label: 'Space', value: ' ' },
                    { label: '-', value: '-' },
                    { label: ' - ', value: ' - ' },
                    { label: '_', value: '_' },
                    { label: '.', value: '.' },
                    { label: '(', value: '(' },
                    { label: ')', value: ')' },
                  ].map((sep) => (
                    <button
                      key={sep.label}
                      type="button"
                      onClick={() =>
                        appendAndClose({
                          id: crypto.randomUUID(),
                          kind: 'text',
                          value: sep.value,
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-slate-500"
                    >
                      {sep.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    );
  };

  const toggleTreeNode = (key: string) =>
    setCollapsedNodes((prev) => ({ ...prev, [key]: prev[key] !== true }));
  const isNodeOpen = (key: string) => collapsedNodes[key] !== true;

  const collectClassIds = (nodes: ClassNode[]): string[] => {
    const ids: string[] = [];
    for (const n of nodes) {
      ids.push(n.id, ...collectClassIds(n.children));
    }
    return ids;
  };

  const preview =
    builderMode === 'presets'
      ? renderSchemaPreviewTree(activeSchema, codeSeparator)
      : null;
  const fileNodeKey = `file-${activeSchema.id}`;
  const collapsibleKeys =
    builderMode === 'classes'
      ? collectClassIds(tree)
      : [...activeSchema.folderLevels.map((l) => l.id), fileNodeKey];
  const anyCollapsed = collapsibleKeys.some((k) => collapsedNodes[k] === true);

  const toggleAllNodes = () => {
    const nextCollapsed = !anyCollapsed;
    const next: Record<string, boolean> = {};
    for (const k of collapsibleKeys) {
      next[k] = nextCollapsed;
    }
    setCollapsedNodes(next);
  };

  const getAncestorOptionsFromNodePath = (
    ancestors: ClassNode[]
  ): AncestorFieldOption[] => {
    const out: AncestorFieldOption[] = [];
    for (let li = 0; li < ancestors.length; li++) {
      const anc = ancestors[li];
      const info = resolveEffectiveFolderBlocks(workspace, ancestors, li);
      const fields = getLevelFieldBlocks(info.blocks);
      if (fields.length === 0) {
        out.push({ levelIndex: li, label: anc.name });
      } else {
        for (const f of fields) {
          out.push({ levelIndex: li, fieldKey: f.key, label: `${anc.name} (${f.label})` });
        }
      }
    }
    return out;
  };

  const renderWorkspaceClassBranch = (
    node: ClassNode,
    ancestorPath: ClassNode[],
    depth: number
  ): React.ReactNode => {
    const currentPath = [...ancestorPath, node];
    const code = currentPath.map((n) => String(n.index)).join(codeSeparator);
    const folderInfo = resolveEffectiveFolderBlocks(workspace, currentPath, depth);
    const fileInfo = resolveEffectiveFileBlocks(workspace, currentPath);

    const sampleFolderName = renderFolderNameFromSchema(
      folderInfo.schema ?? undefined,
      currentPath,
      depth,
      codeSeparator
    );
    const effectiveSampleOrig = sampleOrigName?.trim() || 'naMti-reTurn';
    const sampleFileName = renderFileNameFromSchema(
      fileInfo.schema ?? undefined,
      currentPath,
      1,
      {
        originalName: stripNodeIndexPrefixFromOrig(
          effectiveSampleOrig,
          currentPath.map((n) => n.index)
        ),
        ext: '.txt',
        mtimeMs: previewNowMs,
        fieldValues: fileInfo.schema?.fileSampleValues,
      },
      codeSeparator
    );

    const isSelected = selectedNodeId === node.id;
    const open = isNodeOpen(node.id);
    const hasCustomAny = folderInfo.source === 'custom' || fileInfo.source === 'custom';
    const ancestorOptions = getAncestorOptionsFromNodePath(ancestorPath);
    const fileAncestorOptions = getAncestorOptionsFromNodePath(currentPath);

    const saveNodeAsNewPreset = () => {
      const created: SchemaTemplate = {
        ...structuredClone(folderInfo.schema ?? activeSchema),
        id: crypto.randomUUID(),
        name: `${node.name} Schema`,
        fileBlocks: cloneBlocksWithNewIds(fileInfo.blocks),
      };
      while (created.folderLevels.length <= depth) {
        const idx = created.folderLevels.length;
        const template = created.folderLevels[created.folderLevels.length - 1];
        created.folderLevels.push({
          id: crypto.randomUUID(),
          levelName: `Level ${idx + 1}`,
          blocks: cloneBlocksWithNewIds(template ? template.blocks : folderInfo.blocks),
          sampleValues: template ? { ...template.sampleValues } : {},
        });
      }
      created.folderLevels[depth] = {
        ...created.folderLevels[depth],
        blocks: cloneBlocksWithNewIds(folderInfo.blocks),
      };
      onSaveSchemas([...schemas, created]);
      onUpdateNodeSchema(node.id, {
        schemaId: created.id,
        customFolderBlocks: null,
        customFileBlocks: null,
      });
    };

    return (
      <div key={node.id} className="space-y-2">
        <div
          className={`rounded-xl border transition-colors ${
            isSelected
              ? 'border-indigo-500/70 bg-slate-900/80 ring-1 ring-indigo-500/30'
              : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
          }`}
        >
          {/* Class Tree Node Header */}
          <div
            onClick={() => {
              onSelectNode(node.id);
              toggleTreeNode(node.id);
            }}
            className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTreeNode(node.id);
                }}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                {code}
              </span>
              <span className="truncate text-xs font-semibold text-slate-100">
                {node.name}
              </span>
              <span
                className="min-w-0 truncate rounded bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] text-amber-200/90 ring-1 ring-slate-800"
                title={`Folder output: ${sampleFolderName}`}
              >
                {sampleFolderName}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {hasCustomAny ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-300 ring-1 ring-amber-500/30">
                  Custom
                </span>
              ) : fileInfo.source === 'inherited-custom' ? (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-medium text-sky-300">
                  Inherits {fileInfo.ownerNode?.name}
                </span>
              ) : (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                  {folderInfo.schema?.name ?? 'Preset'}
                </span>
              )}
            </div>
          </div>

          {open && (
            <div className="space-y-3 border-t border-slate-800/80 px-3 pt-2.5 pb-3">
              {/* Preset Inheritance Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">Base Preset:</span>
                  <select
                    value={
                      node.schemaId && schemas.some((s) => s.id === node.schemaId)
                        ? node.schemaId
                        : ''
                    }
                    onChange={(e) => {
                      onSelectNode(node.id);
                      const val = e.target.value;
                      onUpdateNodeSchema(node.id, {
                        schemaId: val || null,
                      });
                    }}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                  >
                    {depth > 0 ? (
                      <option value="">Inherit from parent branch</option>
                    ) : (
                      <option value="">Workspace Default</option>
                    )}
                    {schemas.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                {hasCustomAny && (
                  <button
                    type="button"
                    onClick={saveNodeAsNewPreset}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                    title="Save this class's customized rules as a reusable Preset"
                  >
                    <Copy className="h-3 w-3" />
                    Save as Preset
                  </button>
                )}
              </div>

              {/* Class Folder Format Strip */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-indigo-300">Folder Format</span>
                    <span className="text-[10px] text-slate-500">
                      {folderInfo.source === 'custom'
                        ? '(Custom for this class only)'
                        : `(From ${folderInfo.schema?.name ?? 'Preset'})`}
                    </span>
                  </div>
                  {folderInfo.source === 'custom' && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateNodeSchema(node.id, { customFolderBlocks: null })
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      Reset to Preset
                    </button>
                  )}
                </div>

                {renderBlockStrip({
                  stripKey: `cls-folder-${node.id}`,
                  blocks: folderInfo.blocks,
                  onChangeBlocks: (nextBlocks) => {
                    onSelectNode(node.id);
                    const hasCustom =
                      Boolean(node.customFolderBlocks && node.customFolderBlocks.length > 0);
                    onUpdateNodeSchema(node.id, {
                      customFolderBlocks:
                        nextBlocks.length > 0
                          ? hasCustom
                            ? nextBlocks
                            : cloneBlocksWithNewIds(nextBlocks)
                          : null,
                    });
                  },
                  isFileLevel: false,
                  ancestorOptions,
                  onAppendBlock: (block) => {
                    onSelectNode(node.id);
                    const base =
                      node.customFolderBlocks && node.customFolderBlocks.length > 0
                        ? node.customFolderBlocks
                        : cloneBlocksWithNewIds(folderInfo.blocks);
                    onUpdateNodeSchema(node.id, {
                      customFolderBlocks: [...base, block],
                    });
                  },
                  onRenameField: (blockId, _fieldKey, nextLabel) => {
                    const clean = nextLabel.trim();
                    if (!clean) return;
                    const hasCustom =
                      Boolean(node.customFolderBlocks && node.customFolderBlocks.length > 0);
                    const updated = (hasCustom ? node.customFolderBlocks! : folderInfo.blocks).map(
                      (b) => (b.id === blockId && b.kind === 'field' ? { ...b, label: clean } : b)
                    );
                    onUpdateNodeSchema(node.id, {
                      customFolderBlocks: hasCustom ? updated : cloneBlocksWithNewIds(updated),
                    });
                  },
                })}
              </div>

              {/* Class File Format Strip */}
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-emerald-300">File Format</span>
                    <span className="text-[10px] text-slate-500">
                      {fileInfo.source === 'custom'
                        ? '(Custom for this class & subclasses)'
                        : fileInfo.source === 'inherited-custom'
                          ? `(Inherited from ${fileInfo.ownerNode?.name})`
                          : `(From ${fileInfo.schema?.name ?? 'Preset'})`}
                    </span>
                    <span className="truncate rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      {sampleFileName}
                    </span>
                  </div>
                  {fileInfo.source === 'custom' && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateNodeSchema(node.id, { customFileBlocks: null })
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      Reset to Inherited
                    </button>
                  )}
                </div>

                {renderBlockStrip({
                  stripKey: `cls-file-${node.id}`,
                  blocks: fileInfo.blocks,
                  onChangeBlocks: (nextBlocks) => {
                    onSelectNode(node.id);
                    const hasCustom =
                      Boolean(node.customFileBlocks && node.customFileBlocks.length > 0);
                    onUpdateNodeSchema(node.id, {
                      customFileBlocks:
                        nextBlocks.length > 0
                          ? hasCustom
                            ? nextBlocks
                            : cloneBlocksWithNewIds(nextBlocks)
                          : null,
                    });
                  },
                  isFileLevel: true,
                  ancestorOptions: fileAncestorOptions,
                  onAppendBlock: (block) => {
                    onSelectNode(node.id);
                    const base =
                      node.customFileBlocks && node.customFileBlocks.length > 0
                        ? node.customFileBlocks
                        : cloneBlocksWithNewIds(fileInfo.blocks);
                    onUpdateNodeSchema(node.id, {
                      customFileBlocks: [...base, block],
                    });
                  },
                  onRenameField: (blockId, _fieldKey, nextLabel) => {
                    const clean = nextLabel.trim();
                    if (!clean) return;
                    const hasCustom =
                      Boolean(node.customFileBlocks && node.customFileBlocks.length > 0);
                    const updated = (hasCustom ? node.customFileBlocks! : fileInfo.blocks).map(
                      (b) => (b.id === blockId && b.kind === 'field' ? { ...b, label: clean } : b)
                    );
                    onUpdateNodeSchema(node.id, {
                      customFileBlocks: hasCustom ? updated : cloneBlocksWithNewIds(updated),
                    });
                  },
                })}
              </div>

              <AutoMatchEditor
                rule={node.autoMatch}
                onChange={(nextRule) => {
                  onSelectNode(node.id);
                  onUpdateNodeSchema(node.id, { autoMatch: nextRule });
                }}
              />
            </div>
          )}
        </div>

        {node.children.length > 0 && open && (
          <div className="ml-3.5 space-y-2 border-l-2 border-slate-800 pl-3.5">
            {node.children.map((child) =>
              renderWorkspaceClassBranch(child, currentPath, depth + 1)
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPresetTreeBranch = (idx: number): React.ReactNode => {
    const level = activeSchema.folderLevels[idx];
    if (!level) return null;
    const open = isNodeOpen(level.id);
    const hasChildLevel = idx + 1 < activeSchema.folderLevels.length;
    const sampleFolderName = preview?.folders[idx]?.folderName ?? `Level ${idx + 1}`;

    const presetAncestors: AncestorFieldOption[] = [];
    for (let li = 0; li < idx; li++) {
      const anc = activeSchema.folderLevels[li];
      const fields = getLevelFieldBlocks(anc.blocks);
      if (fields.length === 0) {
        presetAncestors.push({ levelIndex: li, label: anc.levelName });
      } else {
        for (const f of fields) {
          presetAncestors.push({ levelIndex: li, fieldKey: f.key, label: f.label });
        }
      }
    }

    return (
      <div key={level.id} className="relative">
        <div className="rounded-xl border border-slate-800 bg-slate-900/55 transition-colors hover:border-slate-700/90">
          <div
            onClick={() => toggleTreeNode(level.id)}
            className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTreeNode(level.id);
                }}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                L{idx + 1}
              </span>
              <input
                type="text"
                value={level.levelName}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) =>
                  updateFolderLevel(level.id, (l) => ({
                    ...l,
                    levelName: e.target.value,
                  }))
                }
                placeholder={`Level ${idx + 1} role`}
                className="w-32 min-w-[90px] rounded border border-slate-700/80 bg-slate-950 px-2 py-0.5 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <span
                className="min-w-0 truncate rounded bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] text-amber-200/90 ring-1 ring-slate-800"
                title={`Example output: ${sampleFolderName}`}
              >
                {sampleFolderName}
              </span>
            </div>

            {activeSchema.folderLevels.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeFolderLevel(level.id);
                }}
                className="rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                title={`Remove Level ${idx + 1}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {open && (
            <div className="border-t border-slate-800/80 px-3 pt-2 pb-2.5">
              {renderBlockStrip({
                stripKey: level.id,
                blocks: level.blocks,
                onChangeBlocks: (nextBlocks) =>
                  updateFolderLevel(level.id, (l) => ({ ...l, blocks: nextBlocks })),
                isFileLevel: false,
                ancestorOptions: presetAncestors,
                onAppendBlock: (block, sample) =>
                  updateFolderLevel(level.id, (l) => ({
                    ...l,
                    blocks: [...l.blocks, block],
                    sampleValues: sample
                      ? { ...l.sampleValues, [sample.key]: sample.value }
                      : l.sampleValues,
                  })),
                onRenameField: (blockId, fieldKey, nextLabel) =>
                  renamePresetFieldBlock(idx, blockId, fieldKey, nextLabel),
              })}
            </div>
          )}
        </div>

        <div className="mt-2 ml-3.5 border-l-2 border-slate-800 pl-3.5">
          {hasChildLevel ? (
            renderPresetTreeBranch(idx + 1)
          ) : (
            <button
              type="button"
              onClick={addFolderLevel}
              className="flex items-center gap-1.5 rounded-lg border border-dashed border-slate-700 bg-slate-900/30 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-indigo-500/50 hover:bg-indigo-500/5 hover:text-indigo-200"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Subfolder Level (L{activeSchema.folderLevels.length + 1})
            </button>
          )}
        </div>
      </div>
    );
  };

  const presetFileAncestors: AncestorFieldOption[] = activeSchema.folderLevels.flatMap(
    (lvl, li) => {
      const fields = getLevelFieldBlocks(lvl.blocks);
      return fields.length === 0
        ? [{ levelIndex: li, label: lvl.levelName }]
        : fields.map((f) => ({ levelIndex: li, fieldKey: f.key, label: f.label }));
    }
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-slate-950/50 p-4">
      {/* Header Bar */}
      <div className="mb-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onChangeBuilderMode('classes')}
              data-keytip="BC"
              data-keytip-label="Class Rules"
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                builderMode === 'classes'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Folder className="h-3.5 w-3.5" />
              Class Rules (Tree)
            </button>
            <button
              type="button"
              onClick={() => onChangeBuilderMode('presets')}
              data-keytip="BP"
              data-keytip-label="Presets"
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                builderMode === 'presets'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Presets ({schemas.length})
            </button>
          </div>

          <button
            type="button"
            onClick={toggleAllNodes}
            data-keytip="BE"
            data-keytip-label={anyCollapsed ? 'Expand All' : 'Collapse All'}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            {anyCollapsed ? 'Expand All' : 'Collapse All'}
          </button>
        </div>

        {builderMode === 'presets' && (
          <div className="mt-3 space-y-2.5 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={activeSchema.id}
                onChange={(e) => onSelectSchema(e.target.value)}
                className="min-w-[160px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                {schemas.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleAddSchema}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
              <button
                type="button"
                onClick={handleDuplicateSchema}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                title="Duplicate preset"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              {schemas.length > 1 && (
                <button
                  type="button"
                  onClick={handleDeleteSchema}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                  title="Delete preset"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-medium text-slate-400 uppercase">
                Preset Name
              </label>
              <input
                type="text"
                value={activeSchema.name}
                onChange={(e) =>
                  updateActiveSchema((s) => ({ ...s, name: e.target.value }))
                }
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* Tree Content */}
      {builderMode === 'classes' ? (
        tree.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-6 text-center text-xs text-slate-400">
            <p className="font-medium text-slate-300">No classes in Tree View yet</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Add a class in the left Tree View to configure its rules here, or switch to{' '}
              <button
                type="button"
                onClick={() => onChangeBuilderMode('presets')}
                className="text-indigo-400 hover:underline"
              >
                Presets
              </button>{' '}
              to customize the default template first.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {tree.map((rootNode) => renderWorkspaceClassBranch(rootNode, [], 0))}
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 px-1 text-xs font-semibold text-slate-300">
            <Layers className="h-3.5 w-3.5 text-indigo-400" />
            <span>{activeSchema.name || 'Preset Tree'}</span>
            <span className="font-mono text-[10px] text-slate-500">
              ({activeSchema.folderLevels.length} folder{' '}
              {activeSchema.folderLevels.length === 1 ? 'level' : 'levels'})
            </span>
          </div>

          <div className="ml-2 space-y-3 border-l-2 border-slate-800 pl-3.5">
            {renderPresetTreeBranch(0)}

            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5">
              <div
                onClick={() => toggleTreeNode(fileNodeKey)}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTreeNode(fileNodeKey);
                    }}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  >
                    {isNodeOpen(fileNodeKey) ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    Files
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Applies at any level unless overridden
                  </span>
                  <span
                    className="min-w-0 truncate rounded bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] text-emerald-300 ring-1 ring-emerald-500/20"
                    title={`Example file output: ${preview?.sampleFileName ?? ''}`}
                  >
                    {preview?.sampleFileName ?? ''}
                  </span>
                </div>
              </div>

              {isNodeOpen(fileNodeKey) && (
                <div className="border-t border-emerald-500/20 px-3 pt-2 pb-2.5">
                  {renderBlockStrip({
                    stripKey: fileNodeKey,
                    blocks: activeSchema.fileBlocks,
                    onChangeBlocks: (nextBlocks) =>
                      updateActiveSchema((s) => ({ ...s, fileBlocks: nextBlocks })),
                    isFileLevel: true,
                    ancestorOptions: presetFileAncestors,
                    onAppendBlock: (block, sample) =>
                      updateActiveSchema((s) => ({
                        ...s,
                        fileBlocks: [...s.fileBlocks, block],
                        fileSampleValues: sample
                          ? { ...s.fileSampleValues, [sample.key]: sample.value }
                          : s.fileSampleValues,
                      })),
                    onRenameField: (blockId, fieldKey, nextLabel) =>
                      renamePresetFieldBlock('file', blockId, fieldKey, nextLabel),
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface SchemaPreviewPaneProps {
  workspace: WorkspaceConfig;
  selectedNodeId: string | null;
  activeSchemaId: string;
  builderMode: SchemaBuilderMode;
  sampleOrigName?: string;
  onChangeSampleOrigName?: (next: string) => void;
  onSelectNode: (nodeId: string) => void;
  onSaveSchemas: (schemas: SchemaTemplate[]) => void;
}

export function SchemaPreviewPane({
  workspace,
  selectedNodeId,
  activeSchemaId,
  builderMode,
  sampleOrigName: controlledSampleOrig,
  onChangeSampleOrigName,
  onSelectNode,
  onSaveSchemas,
}: SchemaPreviewPaneProps) {
  const [previewNowMs] = useState(() => Date.now());
  const [localSampleOrigName, setLocalSampleOrigName] = useState('naMti-reTurn');
  const sampleOrigName = controlledSampleOrig ?? localSampleOrigName;
  const setSampleOrigName = onChangeSampleOrigName ?? setLocalSampleOrigName;
  const { schemas, codeSeparator, tree } = workspace;
  const activeSchema = schemas.find((s) => s.id === activeSchemaId) ?? schemas[0];
  if (!activeSchema) return null;

  const effectiveSampleOrig = sampleOrigName.trim() || 'example_file';
  const showPresetPreview = builderMode !== 'classes' || tree.length === 0;
  const presetPreview = showPresetPreview
    ? renderSchemaPreviewTree(activeSchema, codeSeparator, effectiveSampleOrig)
    : null;

  const selectedPath =
    builderMode === 'classes' && selectedNodeId
      ? findNodePath(tree, selectedNodeId)
      : null;
  const selectedFileInfo = selectedPath
    ? resolveEffectiveFileBlocks(workspace, selectedPath)
    : null;
  const testTargetSchema =
    (builderMode === 'classes' ? selectedFileInfo?.schema : undefined) ?? activeSchema;

  const updateTestTargetSchema = (updater: (prev: SchemaTemplate) => SchemaTemplate) => {
    onSaveSchemas(
      schemas.map((s) => (s.id === testTargetSchema.id ? updater(s) : s))
    );
  };

  const renderWorkspacePreviewNode = (
    node: ClassNode,
    ancestorPath: ClassNode[],
    depth: number
  ): React.ReactNode => {
    const currentPath = [...ancestorPath, node];
    const folderInfo = resolveEffectiveFolderBlocks(workspace, currentPath, depth);
    const fileInfo = resolveEffectiveFileBlocks(workspace, currentPath);
    const folderName = renderFolderNameFromSchema(
      folderInfo.schema ?? undefined,
      currentPath,
      depth,
      codeSeparator
    );
    const sampleFileName = renderFileNameFromSchema(
      fileInfo.schema ?? undefined,
      currentPath,
      1,
      {
        originalName: stripNodeIndexPrefixFromOrig(
          effectiveSampleOrig,
          currentPath.map((n) => n.index)
        ),
        ext: '.txt',
        mtimeMs: previewNowMs,
        fieldValues: fileInfo.schema?.fileSampleValues,
      },
      codeSeparator
    );
    const isSelected = selectedNodeId === node.id;

    return (
      <div key={node.id}>
        <div
          onClick={() => onSelectNode(node.id)}
          className={`flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 transition ${
            isSelected
              ? 'bg-indigo-500/20 text-indigo-100'
              : 'text-slate-200 hover:bg-slate-900'
          }`}
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
        >
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="min-w-0 flex-1 truncate">{folderName}</span>
          {(folderInfo.source === 'custom' || fileInfo.source === 'custom') && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.2 text-[9px] text-amber-300">
              Custom
            </span>
          )}
        </div>

        {(isSelected || node.children.length === 0) && (
          <div
            className="flex items-center gap-1.5 py-0.5 text-emerald-300/90"
            style={{ paddingLeft: `${(depth + 1) * 14 + 6}px` }}
          >
            <FileText className="h-3 w-3 shrink-0 text-emerald-400" />
            <span className="truncate text-[11px]">{sampleFileName}</span>
          </div>
        )}

        {node.children.map((child) =>
          renderWorkspacePreviewNode(child, currentPath, depth + 1)
        )}
      </div>
    );
  };

  return (
    <aside className="flex h-full flex-col border-l border-slate-800 bg-slate-900/60">
      <div className="border-b border-slate-800 px-3 py-2.5">
        <h2 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
          {builderMode === 'classes' ? 'Live Workspace Preview' : 'Live Preset Preview'}
        </h2>
        <p className="text-[11px] text-slate-500">
          Updates immediately as you edit rules
        </p>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {builderMode === 'classes' && tree.length > 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-2.5 font-mono text-xs">
            {tree.map((node) => renderWorkspacePreviewNode(node, [], 0))}
          </div>
        ) : presetPreview ? (
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs">
            {presetPreview.folders.map((folder) => (
              <div
                key={folder.depth}
                className="flex items-center gap-1.5 py-1 text-slate-200"
                style={{ paddingLeft: `${folder.depth * 14}px` }}
              >
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">{folder.folderName}</span>
              </div>
            ))}
            <div
              className="flex items-center gap-1.5 py-1 text-emerald-300"
              style={{ paddingLeft: `${presetPreview.folders.length * 14}px` }}
            >
              <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="truncate">{presetPreview.sampleFileName}</span>
            </div>
          </div>
        ) : null}

        <div className="space-y-2.5">
          <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Test With Sample Values
          </div>

          <div className="space-y-1.5 rounded-lg border border-slate-800/70 bg-slate-950/40 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-[10px] font-medium text-slate-400">
                Sample Original File Name
              </label>
              <button
                type="button"
                onClick={() => setSampleOrigName('naMti-reTurn')}
                className="text-[10px] text-sky-300 hover:underline"
              >
                Reset sample
              </button>
            </div>
            <input
              type="text"
              value={sampleOrigName}
              onChange={(e) => setSampleOrigName(e.target.value)}
              placeholder="e.g. GSTR1-Return-Apr'26"
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex flex-wrap gap-1 pt-0.5">
              {['naMti-reTurn', 'naMti-reTurn-fy 25-26', "GSTR1-Return-Apr'26"].map(
                (preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSampleOrigName(preset)}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                      sampleOrigName === preset
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                        : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {preset}
                  </button>
                )
              )}
            </div>
          </div>

          {showPresetPreview &&
            testTargetSchema.folderLevels.map((lvl, i) => {
              const fields = getLevelFieldBlocks(lvl.blocks);
              if (fields.length === 0) return null;
              return (
                <div
                  key={lvl.id}
                  className="space-y-1.5 rounded-lg border border-slate-800/70 bg-slate-950/40 p-2.5"
                >
                  <div className="text-[10px] font-medium text-slate-400">
                    Level {i + 1} ({lvl.levelName})
                  </div>
                  {fields.map((f) => (
                    <div key={f.id}>
                      <label className="block text-[10px] text-slate-500">{f.label}</label>
                      <input
                        type="text"
                        value={lvl.sampleValues[f.key] ?? ''}
                        onChange={(e) =>
                          updateTestTargetSchema((s) => ({
                            ...s,
                            folderLevels: s.folderLevels.map((l) =>
                              l.id === lvl.id
                                ? {
                                    ...l,
                                    sampleValues: {
                                      ...l.sampleValues,
                                      [f.key]: e.target.value,
                                    },
                                  }
                                : l
                            ),
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              );
            })}

          {getLevelFieldBlocks(
            builderMode === 'classes' && selectedFileInfo
              ? selectedFileInfo.blocks
              : testTargetSchema.fileBlocks
          ).length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-slate-800/70 bg-slate-950/40 p-2.5">
              <div className="text-[10px] font-medium text-slate-400">
                File Level Fields
              </div>
              {getLevelFieldBlocks(
                builderMode === 'classes' && selectedFileInfo
                  ? selectedFileInfo.blocks
                  : testTargetSchema.fileBlocks
              ).map((f) => (
                <div key={f.id}>
                  <label className="block text-[10px] text-slate-500">{f.label}</label>
                  <input
                    type="text"
                    value={testTargetSchema.fileSampleValues?.[f.key] ?? ''}
                    onChange={(e) =>
                      updateTestTargetSchema((s) => ({
                        ...s,
                        fileSampleValues: {
                          ...s.fileSampleValues,
                          [f.key]: e.target.value,
                        },
                      }))
                    }
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
