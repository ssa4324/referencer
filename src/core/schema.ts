import {
  formatOriginalFileName,
  MINOR_TITLE_CONNECTORS,
  NON_ACRONYM_CONSONANT_WORDS,
} from './origFormat';
import { formatDateYMD, formatSequence, sanitizeWindowsName } from './pattern';
import { extractPeriodForSchema, MONTH_INDEX_BY_NAME } from './period';
import type {
  ClassNode,
  SchemaBlock,
  SchemaFolderLevel,
  SchemaTemplate,
  StagedFile,
  WorkspaceConfig,
} from './types';

export function slugifyFieldKey(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'field';
}

export function createDefaultSchemas(): SchemaTemplate[] {
  return [
    {
      id: 'schema-default',
      name: 'Default Schema',
      folderLevels: [
        {
          id: 'default-l1',
          levelName: 'Category',
          blocks: [
            { id: 'd1', kind: 'number' },
            { id: 'd2', kind: 'text', value: '. ' },
            { id: 'd3', kind: 'field', key: 'name', label: 'Name' },
          ],
          sampleValues: { name: 'Category' },
        },
        {
          id: 'default-l2',
          levelName: 'Subfolder',
          blocks: [
            { id: 'd4', kind: 'number' },
            { id: 'd5', kind: 'text', value: ' ' },
            { id: 'd6', kind: 'field', key: 'name', label: 'Name' },
          ],
          sampleValues: { name: 'Subfolder' },
        },
      ],
      fileBlocks: [
        { id: 'df1', kind: 'number', padding: 1 },
        { id: 'df2', kind: 'text', value: '_' },
        { id: 'df3', kind: 'orig' },
      ],
      fileSampleValues: {},
    },
  ];
}

export function getSchemaForNodePath(
  workspace: WorkspaceConfig,
  nodePath: ClassNode[]
): SchemaTemplate | null {
  if (!workspace.schemas || workspace.schemas.length === 0) return null;
  let desiredId: string | undefined | null;
  for (let i = nodePath.length - 1; i >= 0; i--) {
    const candidateId = nodePath[i].schemaId;
    if (candidateId && workspace.schemas.some((s) => s.id === candidateId)) {
      desiredId = candidateId;
      break;
    }
  }
  desiredId = desiredId ?? workspace.defaultSchemaId;
  return (
    workspace.schemas.find((s) => s.id === desiredId) ??
    workspace.schemas.find((s) => s.id === workspace.defaultSchemaId) ??
    workspace.schemas[0]
  );
}

/**
 * Resolves the active folder blocks for a node at `depth` in `nodePath`,
 * respecting per-node `customFolderBlocks` before falling back to the branch preset.
 */
export function resolveEffectiveFolderBlocks(
  workspace: WorkspaceConfig,
  nodePath: ClassNode[],
  depth: number
): {
  blocks: SchemaBlock[];
  source: 'custom' | 'preset';
  schema: SchemaTemplate | null;
} {
  const safeDepth = Math.max(0, Math.min(depth, nodePath.length - 1));
  const node = nodePath[safeDepth];
  const schema = getSchemaForNodePath(workspace, nodePath.slice(0, safeDepth + 1));

  if (node?.customFolderBlocks && node.customFolderBlocks.length > 0) {
    return { blocks: node.customFolderBlocks, source: 'custom', schema };
  }
  const level = schema ? getFolderLevelConfig(schema, safeDepth) : undefined;
  return {
    blocks: level?.blocks ?? [],
    source: 'preset',
    schema,
  };
}

/**
 * Resolves file naming blocks for a target node path, walking deepest -> root
 * for `customFileBlocks` before falling back to the attached preset schema.
 */
export function resolveEffectiveFileBlocks(
  workspace: WorkspaceConfig,
  nodePath: ClassNode[]
): {
  blocks: SchemaBlock[];
  source: 'custom' | 'inherited-custom' | 'preset';
  ownerNode: ClassNode | null;
  schema: SchemaTemplate | null;
} {
  const schema = getSchemaForNodePath(workspace, nodePath);
  for (let i = nodePath.length - 1; i >= 0; i--) {
    const candidate = nodePath[i];
    if (candidate.customFileBlocks && candidate.customFileBlocks.length > 0) {
      return {
        blocks: candidate.customFileBlocks,
        source: i === nodePath.length - 1 ? 'custom' : 'inherited-custom',
        ownerNode: candidate,
        schema,
      };
    }
    if (candidate.schemaId && workspace.schemas.some((s) => s.id === candidate.schemaId)) {
      const explicitSchema =
        workspace.schemas.find((s) => s.id === candidate.schemaId) ?? schema;
      return {
        blocks: explicitSchema?.fileBlocks ?? [],
        source: 'preset',
        ownerNode: null,
        schema: explicitSchema,
      };
    }
  }
  return {
    blocks: schema?.fileBlocks ?? [],
    source: 'preset',
    ownerNode: null,
    schema,
  };
}

export function getFolderLevelConfig(
  schema: SchemaTemplate,
  depth: number
): SchemaFolderLevel | undefined {
  if (schema.folderLevels.length === 0) return undefined;
  const safeIdx = Math.max(0, Math.min(depth, schema.folderLevels.length - 1));
  return schema.folderLevels[safeIdx];
}

export function getLevelFieldBlocks(
  blocks: SchemaBlock[]
): Array<Extract<SchemaBlock, { kind: 'field' }>> {
  return blocks.filter(
    (b): b is Extract<SchemaBlock, { kind: 'field' }> => b.kind === 'field'
  );
}

export function extractPrimaryNodeName(
  level: SchemaFolderLevel | undefined,
  fieldValues: Record<string, string>,
  fallback = 'Untitled'
): string {
  if (level) {
    const fields = getLevelFieldBlocks(level.blocks);
    for (const f of fields) {
      const v = (fieldValues[f.key] ?? '').trim();
      if (v) return v;
    }
  }
  const firstVal = Object.values(fieldValues)
    .map((v) => v.trim())
    .find(Boolean);
  return firstVal || fallback;
}

interface RenderContext {
  code: string;
  separator?: string;
  nodePath: Array<{ name: string; fieldValues?: Record<string, string> }>;
  fieldValues: Record<string, string>;
  fallbackName?: string;
  seq?: number;
  orig?: string;
  mtimeMs?: number;
  learnedAcronyms?: ReadonlySet<string>;
}

const IGNORED_LEARNED_ACRONYM_WORDS = new Set([
  'all',
  'any',
  'copy',
  'csv',
  'data',
  'doc',
  'docs',
  'file',
  'files',
  'folder',
  'folders',
  'general',
  'is',
  'misc',
  'na',
  'new',
  'no',
  'old',
  'other',
  'pdf',
  'xlsx',
]);

function collectAcronymsFromNodePath(
  nodePath: Array<{ name: string; fieldValues?: Record<string, string> }>
): Set<string> {
  const acronyms = new Set<string>();
  const scan = (text: string) => {
    const matches = text.match(/\b[A-Z]{2,6}\b/g);
    if (!matches) return;
    for (const m of matches) {
      const low = m.toLowerCase();
      if (
        MONTH_INDEX_BY_NAME[low] ||
        MINOR_TITLE_CONNECTORS.has(low) ||
        NON_ACRONYM_CONSONANT_WORDS.has(low) ||
        IGNORED_LEARNED_ACRONYM_WORDS.has(low)
      ) {
        continue;
      }
      acronyms.add(low);
    }
  };
  for (const node of nodePath) {
    if (node.name) scan(node.name);
    if (node.fieldValues) {
      for (const val of Object.values(node.fieldValues)) {
        if (val) scan(val);
      }
    }
  }
  return acronyms;
}

const SEPARATOR_ONLY_RE = /^[._\-\s]+$/;

function resolveAncestorFieldVal(
  ancestor: { name: string; fieldValues?: Record<string, string> } | undefined,
  fieldKey?: string
): string {
  if (!ancestor) return '';
  if (fieldKey) {
    const val = (ancestor.fieldValues?.[fieldKey] ?? '').trim();
    if (val) return val;
    if (fieldKey === 'name') return ancestor.name.trim();
    return '';
  }
  const firstVal = Object.values(ancestor.fieldValues ?? {})
    .map((v) => v.trim())
    .find(Boolean);
  return firstVal || ancestor.name.trim();
}

export function renderBlocks(blocks: SchemaBlock[], ctx: RenderContext): string {
  type Token =
    | { kind: 'val'; text: string }
    | { kind: 'sep'; text: string }
    | { kind: 'omitted' };

  const tokens: Token[] = [];
  let sawFirstField = false;
  const hasExplicitSeq = blocks.some((b) => b.kind === 'seq');
  const hasPeriodBlock = blocks.some((b) => b.kind === 'period');
  const sep = ctx.separator ?? '.';

  for (const block of blocks) {
    switch (block.kind) {
      case 'number': {
        if (ctx.seq !== undefined && !hasExplicitSeq) {
          const seqStr = formatSequence(ctx.seq, block.padding ?? 1);
          tokens.push({
            kind: 'val',
            text: ctx.code ? `${ctx.code}${sep}${seqStr}` : seqStr,
          });
        } else if (ctx.code) {
          tokens.push({ kind: 'val', text: ctx.code });
        }
        break;
      }
      case 'seq':
        tokens.push({ kind: 'val', text: formatSequence(ctx.seq ?? 1, block.padding) });
        break;
      case 'orig':
        if (ctx.orig) {
          const formattedOrig = formatOriginalFileName(ctx.orig, {
            format: block.format,
            separator: block.separator,
            periodStyle: block.periodStyle,
            stripPeriod: hasPeriodBlock,
            learnedAcronyms: ctx.learnedAcronyms,
          });
          if (formattedOrig) tokens.push({ kind: 'val', text: formattedOrig });
          else tokens.push({ kind: 'omitted' });
        } else {
          tokens.push({ kind: 'omitted' });
        }
        break;
      case 'period': {
        if (ctx.orig) {
          const extracted = extractPeriodForSchema(
            ctx.orig,
            block.style ?? 'dash'
          );
          if (extracted?.period) {
            tokens.push({ kind: 'val', text: extracted.period });
          } else {
            tokens.push({ kind: 'omitted' });
          }
        } else {
          tokens.push({ kind: 'omitted' });
        }
        break;
      }
      case 'date':
        tokens.push({ kind: 'val', text: formatDateYMD(ctx.mtimeMs ?? Date.now()) });
        break;
      case 'text':
        if (!block.value) {
          tokens.push({ kind: 'omitted' });
        } else if (SEPARATOR_ONLY_RE.test(block.value)) {
          tokens.push({ kind: 'sep', text: block.value });
        } else {
          tokens.push({ kind: 'val', text: block.value });
        }
        break;
      case 'field': {
        const val = resolveFieldValue(block, ctx, !sawFirstField);
        sawFirstField = true;
        if (val) tokens.push({ kind: 'val', text: val });
        else tokens.push({ kind: 'omitted' });
        break;
      }
      case 'ancestor_field': {
        const ancestor = ctx.nodePath[block.levelIndex];
        const val = resolveAncestorFieldVal(ancestor, block.fieldKey);
        if (val) tokens.push({ kind: 'val', text: val });
        else tokens.push({ kind: 'omitted' });
        break;
      }
    }
  }

  // Reconstruct output while dropping leading/trailing separators and collapsing duplicate
  // separators across omitted optional blocks (preserving explicit consecutive literal separators).
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.kind === 'val') {
      out.push(tok.text);
      i += 1;
      continue;
    }
    if (tok.kind === 'omitted') {
      i += 1;
      continue;
    }

    // Group contiguous run of `sep` and `omitted` tokens
    const runStart = i;
    const seps: string[] = [];
    let sawOmitted = false;
    while (i < tokens.length && tokens[i].kind !== 'val') {
      if (tokens[i].kind === 'sep') seps.push((tokens[i] as { kind: 'sep'; text: string }).text);
      if (tokens[i].kind === 'omitted') sawOmitted = true;
      i += 1;
    }
    const hasLeftVal = out.length > 0;
    const hasRightVal = i < tokens.length;
    if (!hasLeftVal || !hasRightVal) continue;
    if (sawOmitted && seps.length > 0 && runStart >= 0) {
      out.push(seps[seps.length - 1]);
    } else {
      out.push(...seps);
    }
  }

  return out.join('');
}

function resolveFieldValue(
  block: Extract<SchemaBlock, { kind: 'field' }>,
  ctx: RenderContext,
  isFirstField: boolean
): string {
  const direct = (ctx.fieldValues[block.key] ?? '').trim();
  if (direct) return direct;
  if (isFirstField && ctx.fallbackName) return ctx.fallbackName.trim();
  return '';
}

export function renderFolderNameFromSchema(
  schema: SchemaTemplate | undefined,
  nodePath: ClassNode[],
  depth: number,
  separator = '.'
): string {
  if (nodePath.length === 0) return 'class';
  const safeDepth = Math.max(0, Math.min(depth, nodePath.length - 1));
  const targetNode = nodePath[safeDepth];
  const level = schema ? getFolderLevelConfig(schema, safeDepth) : undefined;
  const blocks =
    targetNode.customFolderBlocks && targetNode.customFolderBlocks.length > 0
      ? targetNode.customFolderBlocks
      : level?.blocks ?? [];
  const code = nodePath
    .slice(0, safeDepth + 1)
    .map((n) => String(n.index))
    .join(separator);

  const rendered = renderBlocks(blocks, {
    code,
    separator,
    nodePath,
    fieldValues: targetNode.fieldValues ?? {},
    fallbackName: targetNode.name,
  });

  return sanitizeWindowsName(rendered, sanitizeWindowsName(code || targetNode.name, 'class'));
}

export function renderFileNameFromSchema(
  schema: SchemaTemplate | undefined,
  nodePath: ClassNode[],
  seq: number,
  staged: Pick<StagedFile, 'originalName' | 'ext' | 'mtimeMs' | 'customTag' | 'fieldValues'>,
  separator = '.'
): string {
  const code = nodePath.map((n) => String(n.index)).join(separator);
  const fieldValues: Record<string, string> = {
    ...(staged.fieldValues ?? {}),
  };
  if (staged.customTag && !fieldValues.tag) {
    fieldValues.tag = staged.customTag;
  }

  let effectiveFileBlocks: SchemaBlock[] | undefined;
  for (let i = nodePath.length - 1; i >= 0; i--) {
    const custom = nodePath[i].customFileBlocks;
    if (custom && custom.length > 0) {
      effectiveFileBlocks = custom;
      break;
    }
    if (schema && nodePath[i].schemaId === schema.id) {
      break;
    }
  }
  const blocks = effectiveFileBlocks ?? schema?.fileBlocks ?? [];

  const learnedAcronyms = collectAcronymsFromNodePath(nodePath);
  const stem = renderBlocks(blocks, {
    code,
    separator,
    nodePath,
    fieldValues,
    seq,
    orig: staged.originalName,
    mtimeMs: staged.mtimeMs,
    learnedAcronyms,
  });

  const cleanStem = stem.replace(/^[._\-\s]+|[._\-\s]+$/g, '');
  const fallbackName = `${code}${separator}${seq}${staged.ext}`;
  if (!cleanStem) {
    return sanitizeWindowsName(fallbackName, `file_${seq}${staged.ext}`);
  }
  return sanitizeWindowsName(`${cleanStem}${staged.ext}`, fallbackName);
}

export interface SchemaPreviewItem {
  depth: number;
  levelName: string;
  code: string;
  folderName: string;
}

export function renderSchemaPreviewTree(
  schema: SchemaTemplate,
  separator = '.',
  sampleOrig = 'example_file'
): { folders: SchemaPreviewItem[]; sampleFileName: string } {
  const folders: SchemaPreviewItem[] = [];
  const fakePath: Array<{ name: string; fieldValues: Record<string, string> }> = [];
  const codeParts: string[] = [];

  for (let i = 0; i < schema.folderLevels.length; i++) {
    const level = schema.folderLevels[i];
    codeParts.push('1');
    const code = codeParts.join(separator);

    const primaryName = extractPrimaryNodeName(
      level,
      level.sampleValues,
      level.levelName
    );
    fakePath.push({
      name: primaryName,
      fieldValues: level.sampleValues,
    });

    const folderName = sanitizeWindowsName(
      renderBlocks(level.blocks, {
        code,
        separator,
        nodePath: fakePath,
        fieldValues: level.sampleValues,
        fallbackName: primaryName,
      }),
      code
    );

    folders.push({
      depth: i,
      levelName: level.levelName,
      code,
      folderName,
    });
  }

  const fileCode = codeParts.join(separator) || '1';
  const learnedAcronyms = collectAcronymsFromNodePath(fakePath);
  const fileStem = renderBlocks(schema.fileBlocks, {
    code: fileCode,
    separator,
    nodePath: fakePath,
    fieldValues: schema.fileSampleValues ?? {},
    seq: 1,
    orig: sampleOrig,
    mtimeMs: Date.now(),
    learnedAcronyms,
  });

  const cleanSampleStem = fileStem.replace(/^[._\-\s]+|[._\-\s]+$/g, '');
  const sampleFallback = `${fileCode}${separator}1.txt`;
  const sampleFileName = cleanSampleStem
    ? sanitizeWindowsName(`${cleanSampleStem}.txt`, sampleFallback)
    : sanitizeWindowsName(sampleFallback, '1.txt');

  return { folders, sampleFileName };
}
