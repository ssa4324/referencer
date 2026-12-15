import {
  buildTreeFolderIndex,
  findNode,
  sortTreeByIndex,
} from './hierarchy';
import {
  extractExistingMaxSeq,
  formatFileName,
  sanitizeWindowsName,
} from './pattern';
import {
  getSchemaForNodePath,
  renderFileNameFromSchema,
  resolveEffectiveFileBlocks,
} from './schema';
import type {
  ClassNode,
  ExplorerEntry,
  SchemaBlock,
  SchemaFolderLevel,
  SchemaTemplate,
  StagedFile,
  VirtualDraftFile,
  VirtualDraftState,
  WorkspaceConfig,
} from './types';
import {
  baseNameOf,
  normalizeRel,
  parentRelOf,
  syncVirtualDraftWithTree,
} from './virtualDraft';

// ---------------------------------------------------------------------------
// Input Types (populated by Electron scanner or synthetic tests)
// ---------------------------------------------------------------------------

export interface ScannedImportFile {
  name: string;
  stem: string;
  ext: string;
  relPath: string;
  sourcePath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ScannedImportDir {
  name: string;
  relPath: string;
  absPath: string;
  files: ScannedImportFile[];
  subdirs: ScannedImportDir[];
}

export interface ImportIssue {
  path: string;
  reason: string;
}

export interface ScannedImportTree {
  root: ScannedImportDir;
  scanIssues: ImportIssue[];
}

// ---------------------------------------------------------------------------
// Detection Types
// ---------------------------------------------------------------------------

export type CodeSeparator = '.' | '-' | '_';
export type ImportDetectMode = 'single-branch' | 'org-root';

export interface ParsedFolderPrefix {
  segments: number[];
  segmentPaddings: number[];
  code: string;
  codeSeparator: CodeSeparator | null;
  delimiterAfterCode: string;
  name: string;
}

export interface DetectedClassNode {
  id: string;
  parentId: string | null;
  index: number;
  diskSegments: number[];
  diskCode: string;
  code: string;
  codeSeparator: CodeSeparator;
  delimiterAfterCode: string;
  padding: number;
  wasZeroPadded?: boolean;
  name: string;
  relDir: string;
  absPath: string;
  depth: number;
  isLeaf: boolean;
  isBorderline: boolean;
  borderlineReason?: string;
  children: DetectedClassNode[];
}

export interface DetectedReferencedFile {
  id: string;
  nodeId: string;
  nodeCode: string;
  diskNodeCode: string;
  name: string;
  stem: string;
  ext: string;
  relPath: string;
  sourcePath: string;
  sizeBytes: number;
  mtimeMs: number;
  seq: number;
  seqPadding: number;
  delimiterAfterSeq: string;
  origStem: string;
  codeSeparator: CodeSeparator;
  wasZeroPadded?: boolean;
  hasMixedSeparator?: boolean;
  isBorderline: boolean;
  borderlineReason?: string;
  promotedByUser: boolean;
}

export type DeckFileReason =
  | 'untrusted-subfolder'
  | 'non-leaf-folder'
  | 'mixed-separator'
  | 'date-like-prefix'
  | 'unindexed-name'
  | 'misplaced'
  | 'demoted-by-user';

export interface DetectedDeckFile {
  id: string;
  name: string;
  stem: string;
  ext: string;
  relPath: string;
  sourcePath: string;
  sizeBytes: number;
  mtimeMs: number;
  reason: DeckFileReason;
  folderRelDir: string;
  isBorderline: boolean;
  promotable: boolean;
  suggestedNodeId?: string;
  suggestedNodeCode?: string;
  suggestedNodeName?: string;
}

export interface UntrustedSubtreeInfo {
  relPath: string;
  name: string;
  reason: string;
  fileCount: number;
}

export interface ImportDetectOptions {
  modeOverride?: ImportDetectMode;
  rootIndexOverride?: number;
  /** Optional explicit index overrides keyed by normalized `relPath` (lowercase) for class-level folders in Base Folder (`org-root`) mode. */
  folderIndexOverrides?: Record<string, number>;
  targetParentId?: string | null;
  demotedNodeIds?: Iterable<string>;
  demotedFileIds?: Iterable<string>;
  promotedFileIds?: Iterable<string>;
  schemaId?: string;
  schemaName?: string;
}

export interface BaseFolderClassCandidate {
  relPath: string;
  name: string;
  absPath: string;
  alreadyIndexed: boolean;
  parsedIndex: number | null;
  containsIndexedBranches: boolean;
  fileCount: number;
}

export interface ImportDetectionStats {
  totalScannedFiles: number;
  classCount: number;
  leafClassCount: number;
  referencedFileCount: number;
  deckFileCount: number;
  untrustedFolderCount: number;
  borderlineCount: number;
}

export interface ImportDetectionResult {
  mode: ImportDetectMode;
  targetParentId: string | null;
  rootNodes: DetectedClassNode[];
  flatNodes: DetectedClassNode[];
  referencedFiles: DetectedReferencedFile[];
  deckFiles: DetectedDeckFile[];
  untrustedSubtrees: UntrustedSubtreeInfo[];
  inferredCodeSeparator: CodeSeparator;
  hasExplicitSeparator: boolean;
  inferredSchema: SchemaTemplate;
  scanIssues: ImportIssue[];
  stats: ImportDetectionStats;
}

// ---------------------------------------------------------------------------
// Merge & Conflict Planner Types
// ---------------------------------------------------------------------------

export type FinalizedDirEntryInput =
  | string
  | Pick<ExplorerEntry, 'name' | 'absPath'> & { isDir?: boolean };

export type FinalizedEntriesByDir = Record<string, ReadonlyArray<FinalizedDirEntryInput>>;

export type ClassConflictResolution = 'merge' | 'replace' | 'reindex' | 'to-deck';
export type FileConflictResolution = 'resequence' | 'to-deck' | 'skip';
export type SeparatorMismatchResolution = 'convert' | 'switch-workspace';

export type PreviewNodeStatus = 'existing' | 'new' | 'merge' | 'conflict';

export interface ImportTreePreviewNode {
  previewId: string;
  status: PreviewNodeStatus;
  nodeId: string;
  parentId: string | null;
  index: number;
  name: string;
  code: string;
  existingNode?: ClassNode;
  importedNode?: DetectedClassNode;
  conflictId?: string;
  children: ImportTreePreviewNode[];
}

export interface ImportClassConflict {
  conflictId: string;
  parentId: string | null;
  existingNode: ClassNode;
  importedNode: DetectedClassNode;
  suggestedReindex: number;
  defaultResolution: ClassConflictResolution;
  resolution: ClassConflictResolution | null;
}

export interface ImportFileConflict {
  conflictId: string;
  file: DetectedReferencedFile;
  targetNodeId: string;
  targetRelDir: string;
  targetRelPath: string;
  reason: 'relpath-collision' | 'seq-collision' | 'both';
  existingCollidingName?: string;
  existingSeq?: number;
  defaultResolution: FileConflictResolution;
  resolution: FileConflictResolution | null;
}

export interface ImportSeparatorMismatch {
  workspaceSeparator: string;
  importedSeparator: CodeSeparator;
  resolution: SeparatorMismatchResolution;
}

export interface ImportMergeResolutions {
  classResolutions?: Record<string, ClassConflictResolution>;
  fileResolutions?: Record<string, FileConflictResolution>;
  separatorResolution?: SeparatorMismatchResolution;
}

export interface ImportMergeOptions {
  targetParentId?: string | null;
  attachInferredSchema?: boolean;
  defaultClassResolution?: ClassConflictResolution;
  defaultFileResolution?: FileConflictResolution;
  separatorResolution?: SeparatorMismatchResolution;
  resolutions?: ImportMergeResolutions;
}

export interface ImportMergePlan {
  detection: ImportDetectionResult;
  targetParentId: string | null;
  attachInferredSchema: boolean;
  treePreview: ImportTreePreviewNode[];
  classConflicts: ImportClassConflict[];
  fileConflicts: ImportFileConflict[];
  separatorMismatch: ImportSeparatorMismatch | null;
  unresolvedConflictCount: number;
  alreadyFinalizedSkipCount: number;
}

export interface ImportedDeckFile extends StagedFile {
  importReason: DeckFileReason;
  suggestedNodeCode?: string;
  suggestedNodeName?: string;
}

export interface ImportAppliedSummary {
  addedClassCount: number;
  mergedClassCount: number;
  reindexedClassCount: number;
  demotedClassCount: number;
  stagedFileCount: number;
  resequencedFileCount: number;
  skippedAlreadyFinalizedCount: number;
  skippedConflictFileCount: number;
  addedDeckFileCount: number;
  duplicateDeckFileCount: number;
  attachedSchemaId: string | null;
  effectiveCodeSeparator: string;
}

export interface ApplyImportMergeResult {
  nextWorkspace: WorkspaceConfig;
  nextDraft: VirtualDraftState;
  addedDeckFiles: ImportedDeckFile[];
  appliedSummary: ImportAppliedSummary;
  postIssues: ImportIssue[];
}

// ---------------------------------------------------------------------------
// Pure Helpers: Path & Prefix Parsing
// ---------------------------------------------------------------------------

const SEPARATOR_PRIORITY: readonly CodeSeparator[] = ['.', '-', '_'];
const NAME_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function compareNames(a: string, b: string): number {
  const cmp = NAME_COLLATOR.compare(a, b);
  if (cmp !== 0) return cmp;
  return a < b ? -1 : a > b ? 1 : 0;
}

let runtimeIdCounter = 0;
function nextUniqueRuntimeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}:${globalThis.crypto.randomUUID()}`;
  }
  runtimeIdCounter += 1;
  return `${prefix}:${Date.now().toString(36)}-${runtimeIdCounter}`;
}

function isCodeSeparator(ch: string): ch is CodeSeparator {
  return ch === '.' || ch === '-' || ch === '_';
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeOsPathForCompare(rawPath: string): string {
  const slashNorm = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const collapsed = slashNorm.startsWith('//')
    ? `//${slashNorm.slice(2).replace(/\/+/g, '/')}`
    : slashNorm.replace(/\/+/g, '/');
  if (/^[a-zA-Z]:/.test(collapsed) || collapsed.startsWith('//')) {
    return collapsed.toLowerCase();
  }
  return collapsed;
}

function isDateLikeToken(digitsStr: string): boolean {
  if (digitsStr.length === 4) {
    const year = Number.parseInt(digitsStr, 10);
    return year >= 1900 && year <= 2099;
  }
  if (digitsStr.length === 8) {
    const yyyy = Number.parseInt(digitsStr.slice(0, 4), 10);
    const mm = Number.parseInt(digitsStr.slice(4, 6), 10);
    const dd = Number.parseInt(digitsStr.slice(6, 8), 10);
    return yyyy >= 1900 && yyyy <= 2099 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
  }
  return false;
}

type FolderPrefixInspection =
  | { status: 'valid'; parsed: ParsedFolderPrefix }
  | { status: 'mixed-separator' | 'date-like' | 'unindexed' };

function inspectFolderPrefix(rawName: string): FolderPrefixInspection {
  const trimmed = rawName.trim();
  if (!trimmed) return { status: 'unindexed' };

  const codeMatch = /^(\d+(?:[.\-_]\d+)*)(.*)$/.exec(trimmed);
  if (!codeMatch) return { status: 'unindexed' };

  const rawCode = codeMatch[1];
  const rest = codeMatch[2];
  const restMatch = /^([.\-_\s]+)(.+)$/.exec(rest);
  if (!restMatch) return { status: 'unindexed' };

  const delimiterAfterCode = restMatch[1];
  const name = restMatch[2].trim();
  if (!name) return { status: 'unindexed' };

  const seps = rawCode.match(/[.\-_]/g) ?? [];
  const distinctSeps = new Set(seps);
  if (distinctSeps.size > 1) {
    return { status: 'mixed-separator' };
  }

  const segStrings = rawCode.split(/[.\-_]/);
  for (const segStr of segStrings) {
    if (isDateLikeToken(segStr)) {
      return { status: 'date-like' };
    }
  }

  const segments = segStrings.map((s) => Number.parseInt(s, 10));
  if (segments.some((n) => !Number.isFinite(n) || n < 0)) {
    return { status: 'unindexed' };
  }
  const segmentPaddings = segStrings.map((s) =>
    s.length > 1 && s.startsWith('0') ? s.length : 1
  );

  const rawSep = seps[0];
  const codeSeparator: CodeSeparator | null =
    rawSep && isCodeSeparator(rawSep) ? rawSep : null;

  return {
    status: 'valid',
    parsed: {
      segments,
      segmentPaddings,
      code: rawCode,
      codeSeparator,
      delimiterAfterCode,
      name,
    },
  };
}

/**
 * Parses a folder name prefix such as `4. Finance`, `04_Finance`, `4-1 Bank`, or `4.1.1 SBI`.
 * Rejects 4-digit years (`1900..2099`), date-like prefixes (`2025-26 GST`, `2026-04-01`),
 * and mixed internal code separators (`4.1-2`).
 */
export function parseIndexedFolderName(rawName: string): ParsedFolderPrefix | null {
  const inspected = inspectFolderPrefix(rawName);
  return inspected.status === 'valid' ? inspected.parsed : null;
}

function makeNodeId(relDir: string): string {
  const clean = normalizeRel(relDir);
  return `import-node:${clean || '__root__'}`;
}

function makeFileId(relPath: string): string {
  return `import-file:${normalizeRel(relPath)}`;
}

// ---------------------------------------------------------------------------
// Branch Separator & Folder Tree Detection
// ---------------------------------------------------------------------------

function segmentsStartWith(longer: number[], prefix: number[]): boolean {
  if (longer.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (longer[i] !== prefix[i]) return false;
  }
  return true;
}

function pickPreferredSeparator(
  counts: Record<CodeSeparator, number>,
  hintChar?: string
): CodeSeparator {
  let bestSep: CodeSeparator = '.';
  let bestScore = -1;
  const order: CodeSeparator[] =
    hintChar && isCodeSeparator(hintChar)
      ? [hintChar, ...SEPARATOR_PRIORITY.filter((s) => s !== hintChar)]
      : [...SEPARATOR_PRIORITY];

  for (const sep of order) {
    if (counts[sep] > bestScore) {
      bestScore = counts[sep];
      bestSep = sep;
    }
  }
  return bestSep;
}

function inferBranchSeparatorForRoot(
  rootDir: ScannedImportDir,
  rootParsed: ParsedFolderPrefix
): { separator: CodeSeparator; explicit: boolean } {
  if (rootParsed.codeSeparator) {
    return { separator: rootParsed.codeSeparator, explicit: true };
  }

  const folderCounts: Record<CodeSeparator, number> = { '.': 0, '-': 0, _: 0 };
  const walkDirs = (dir: ScannedImportDir, parentSegments: number[]) => {
    for (const sub of dir.subdirs) {
      const parsed = parseIndexedFolderName(sub.name);
      if (!parsed) continue;
      if (
        parsed.segments.length === parentSegments.length + 1 &&
        segmentsStartWith(parsed.segments, parentSegments)
      ) {
        if (parsed.codeSeparator) {
          folderCounts[parsed.codeSeparator] += 1;
        }
        walkDirs(sub, parsed.segments);
      }
    }
  };
  walkDirs(rootDir, rootParsed.segments);

  const totalFolderMulti = folderCounts['.'] + folderCounts['-'] + folderCounts._;
  if (totalFolderMulti > 0) {
    const hint = rootParsed.delimiterAfterCode[0];
    return {
      separator: pickPreferredSeparator(folderCounts, hint),
      explicit: true,
    };
  }

  // Single-level branch: inspect files inside rootDir for `<seg><sep><seqDigits>`
  const fileCounts: Record<CodeSeparator, number> = { '.': 0, '-': 0, _: 0 };
  const segStr = String(rootParsed.segments[0]);
  const singleFileRe = new RegExp(`^0*${escapeRegExp(segStr)}([.\\-_])(\\d+)(?:[._\\-\\s]|$)`);
  for (const file of rootDir.files) {
    const tokens = parseLeadingNumericTokens(file.stem);
    if (tokens && isLeadingCalendarDateSegments(tokens.segments)) continue;
    const m = singleFileRe.exec(file.stem);
    if (!m) continue;
    const sep = m[1];
    const seqDigits = m[2];
    if (isCodeSeparator(sep) && !isDateLikeToken(seqDigits)) {
      fileCounts[sep] += 1;
    }
  }
  const totalFileMatches = fileCounts['.'] + fileCounts['-'] + fileCounts._;
  if (totalFileMatches > 0) {
    return {
      separator: pickPreferredSeparator(fileCounts),
      explicit: true,
    };
  }

  return { separator: '.', explicit: false };
}

interface InternalBranchResult {
  rootNode: DetectedClassNode;
  untrusted: UntrustedSubtreeInfo[];
  dirToNodeId: Map<string, string>;
  hasExplicitSeparator: boolean;
}

function countAllFilesInSubtree(dir: ScannedImportDir): number {
  let count = dir.files.length;
  for (const sub of dir.subdirs) {
    count += countAllFilesInSubtree(sub);
  }
  return count;
}

function buildAcceptedBranch(
  rootDir: ScannedImportDir,
  rootParsed: ParsedFolderPrefix,
  indexOverride: number | undefined,
  demotedNodeIds: Set<string>
): InternalBranchResult | null {
  const rootId = makeNodeId(rootDir.relPath);
  const untrusted: UntrustedSubtreeInfo[] = [];

  if (demotedNodeIds.has(rootId)) {
    return null;
  }

  const { separator: branchSep, explicit: hasExplicitSep } =
    inferBranchSeparatorForRoot(rootDir, rootParsed);

  const dirToNodeId = new Map<string, string>();
  const rootIndex = indexOverride ?? rootParsed.segments[rootParsed.segments.length - 1];
  const rootRel = normalizeRel(rootDir.relPath);

  const isBorderlineFolder = (parsed: ParsedFolderPrefix): string | undefined => {
    const lastSeg = parsed.segments[parsed.segments.length - 1];
    if (lastSeg > 999) return 'high-index';
    return undefined;
  };

  const buildNodeRec = (
    dir: ScannedImportDir,
    parsed: ParsedFolderPrefix,
    parentId: string | null,
    localIndex: number,
    depth: number,
    parentEffectiveCode: string
  ): DetectedClassNode => {
    const relDir = normalizeRel(dir.relPath);
    const id = makeNodeId(relDir);
    const diskCode = parsed.segments.join(branchSep);
    const effectiveCode = parentEffectiveCode
      ? `${parentEffectiveCode}${branchSep}${localIndex}`
      : String(localIndex);
    const wasZeroPadded = parsed.segmentPaddings.some((p) => p > 1);
    const padding = 1;
    const borderlineReason = isBorderlineFolder(parsed);

    const children: DetectedClassNode[] = [];

    for (const sub of dir.subdirs) {
      const subId = makeNodeId(sub.relPath);
      if (demotedNodeIds.has(subId)) {
        // User-demoted class subtree is tracked separately during file sweeping
        continue;
      }

      const inspected = inspectFolderPrefix(sub.name);
      if (inspected.status !== 'valid') {
        untrusted.push({
          relPath: normalizeRel(sub.relPath),
          name: sub.name,
          reason: inspected.status,
          fileCount: countAllFilesInSubtree(sub),
        });
        continue;
      }

      const subParsed = inspected.parsed;
      const expectedLen = parsed.segments.length + 1;
      const prefixMatches =
        subParsed.segments.length === expectedLen &&
        segmentsStartWith(subParsed.segments, parsed.segments);
      const sepMatches = subParsed.codeSeparator === branchSep;

      if (!prefixMatches || !sepMatches) {
        untrusted.push({
          relPath: normalizeRel(sub.relPath),
          name: sub.name,
          reason: !sepMatches ? 'mixed-separator' : 'parent-prefix-mismatch',
          fileCount: countAllFilesInSubtree(sub),
        });
        continue;
      }

      const childIdx = subParsed.segments[subParsed.segments.length - 1];

      children.push(
        buildNodeRec(sub, subParsed, id, childIdx, depth + 1, effectiveCode)
      );
    }

    children.sort((a, b) => a.index - b.index || compareNames(a.name, b.name));
    dirToNodeId.set(relDir.toLowerCase(), id);

    return {
      id,
      parentId,
      index: localIndex,
      diskSegments: parsed.segments,
      diskCode,
      code: effectiveCode,
      codeSeparator: branchSep,
      delimiterAfterCode: parsed.delimiterAfterCode,
      padding,
      wasZeroPadded,
      name: parsed.name,
      relDir,
      absPath: dir.absPath,
      depth,
      isLeaf: children.length === 0,
      isBorderline: Boolean(borderlineReason),
      borderlineReason,
      children,
    };
  };

  const rootNode = buildNodeRec(rootDir, rootParsed, null, rootIndex, 0, '');
  // Ensure rootRel key is mapped even if ''
  dirToNodeId.set(rootRel.toLowerCase(), rootNode.id);

  return {
    rootNode,
    untrusted,
    dirToNodeId,
    hasExplicitSeparator: hasExplicitSep,
  };
}

// ---------------------------------------------------------------------------
// File Classification Helpers
// ---------------------------------------------------------------------------

interface LeadingNumericMatch {
  segments: string[];
  seps: CodeSeparator[];
  trailingBoundary: string;
  origStem: string;
}

function parseLeadingNumericTokens(stem: string): LeadingNumericMatch | null {
  const m = /^(\d+(?:[.\-_]\d+)*)(.*)$/.exec(stem);
  if (!m) return null;
  const rawChain = m[1];
  const rest = m[2];
  if (rest.length > 0 && !/^[._\-\s]/.test(rest)) {
    return null;
  }

  const boundaryMatch = /^([._\-\s]*)(.*)$/.exec(rest);
  const trailingBoundary = boundaryMatch ? boundaryMatch[1] : '';
  const origStem = boundaryMatch ? boundaryMatch[2] : '';

  const segments = rawChain.split(/[.\-_]/);
  const seps: CodeSeparator[] = [];
  for (let i = 0; i < rawChain.length; i++) {
    const ch = rawChain[i];
    if (isCodeSeparator(ch)) seps.push(ch);
  }
  return { segments, seps, trailingBoundary, origStem };
}

type LeafStemClassification =
  | {
      kind: 'referenced';
      seq: number;
      seqPadding: number;
      wasZeroPadded: boolean;
      delimiterAfterSeq: string;
      origStem: string;
      isBorderline: boolean;
      borderlineReason?: string;
    }
  | {
      kind: 'mixed-separator' | 'date-like-prefix' | 'unindexed';
      parsedSeq?: number;
      parsedSeqPadding?: number;
      wasZeroPadded?: boolean;
      delimiterAfterSeq?: string;
      origStem?: string;
    };

function classifyLeafStem(
  stem: string,
  diskSegments: number[],
  branchSep: CodeSeparator
): LeafStemClassification {
  const tokens = parseLeadingNumericTokens(stem);
  if (!tokens) {
    return { kind: 'unindexed' };
  }

  const segCount = diskSegments.length;
  if (tokens.segments.length < segCount + 1) {
    return { kind: 'unindexed' };
  }

  // Check if leading `segCount` segments numerically match `diskSegments`
  for (let i = 0; i < segCount; i++) {
    const parsedNum = Number.parseInt(tokens.segments[i], 10);
    if (parsedNum !== diskSegments[i]) {
      return { kind: 'unindexed' };
    }
  }

  // Extract seq token at position `segCount` and reconstruct remaining origStem if extra dots/digits followed
  const seqStr = tokens.segments[segCount];
  const usedSeps = tokens.seps.slice(0, segCount);
  const hasMixedSep = usedSeps.some((s) => s !== branchSep);

  // Compute exact remainder of `stem` right after the `seqStr` token
  let consumedLen = 0;
  for (let i = 0; i <= segCount; i++) {
    consumedLen += tokens.segments[i].length;
    if (i < segCount) consumedLen += 1; // 1 char separator
  }
  const afterSeq = stem.slice(consumedLen);
  if (afterSeq.length > 0 && !/^[._\-\s]/.test(afterSeq)) {
    return { kind: 'unindexed' };
  }
  const afterMatch = /^([._\-\s]+)(.*)$/.exec(afterSeq);
  const delimiterAfterSeq = afterMatch ? afterMatch[1] : '';
  const origStem = afterMatch ? afterMatch[2] : '';

  const seq = Number.parseInt(seqStr, 10);
  const wasZeroPadded = tokens.segments
    .slice(0, segCount + 1)
    .some((s) => s.length > 1 && s.startsWith('0'));
  const seqPadding = 1;

  if (isDateLikeToken(seqStr) || isLeadingCalendarDateSegments(tokens.segments)) {
    return {
      kind: 'date-like-prefix',
      parsedSeq: seq,
      parsedSeqPadding: seqPadding,
      wasZeroPadded,
      delimiterAfterSeq,
      origStem,
    };
  }

  if (hasMixedSep) {
    return {
      kind: 'mixed-separator',
      parsedSeq: seq,
      parsedSeqPadding: seqPadding,
      wasZeroPadded,
      delimiterAfterSeq,
      origStem,
    };
  }

  let borderlineReason: string | undefined;
  if (!origStem && !delimiterAfterSeq) {
    borderlineReason = 'missing-original-name';
  } else if (seq > 999) {
    borderlineReason = 'high-sequence-number';
  }

  return {
    kind: 'referenced',
    seq,
    seqPadding,
    wasZeroPadded,
    delimiterAfterSeq,
    origStem,
    isBorderline: Boolean(borderlineReason),
    borderlineReason,
  };
}

function isLeadingCalendarDateSegments(segments: string[]): boolean {
  if (segments.length === 0) return false;
  if (isDateLikeToken(segments[0])) return true;
  const firstNum = Number.parseInt(segments[0], 10);
  if (!Number.isFinite(firstNum) || firstNum > 31) return false;
  if (segments.length >= 2 && isDateLikeToken(segments[1])) {
    return true;
  }
  if (segments.length >= 3 && isDateLikeToken(segments[2])) {
    const secondNum = Number.parseInt(segments[1], 10);
    if (Number.isFinite(secondNum) && secondNum <= 31) {
      return true;
    }
  }
  return false;
}

function findMisplacedTarget(
  stem: string,
  excludeNodeId: string | null,
  nodeByDiskCodeAndSep: Map<string, DetectedClassNode>,
  maxDepth: number
): DetectedClassNode | null {
  const tokens = parseLeadingNumericTokens(stem);
  if (!tokens || tokens.segments.length < 2) return null;
  if (isLeadingCalendarDateSegments(tokens.segments)) return null;

  // Try longest prefix first (up to min(segments.length - 1, maxDepth))
  const maxPrefixLen = Math.min(tokens.segments.length - 1, maxDepth);
  for (let k = maxPrefixLen; k >= 1; k--) {
    const seqStr = tokens.segments[k];
    if (isDateLikeToken(seqStr)) continue;

    // All separators inside prefix + between prefix and seqStr must match consistently
    const sepBeforeSeq = tokens.seps[k - 1];
    let consistent = true;
    for (let i = 0; i < k - 1; i++) {
      if (tokens.seps[i] !== sepBeforeSeq) {
        consistent = false;
        break;
      }
    }
    if (!consistent) continue;

    const codeNums = tokens.segments
      .slice(0, k)
      .map((s) => String(Number.parseInt(s, 10)));
    const candidateCode = codeNums.join(sepBeforeSeq);
    const match = nodeByDiskCodeAndSep.get(`${candidateCode}|${sepBeforeSeq}`);
    if (match && match.isLeaf && match.id !== excludeNodeId) {
      return match;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Schema Auto-Inference
// ---------------------------------------------------------------------------

function pickMostFrequent<T extends string | number>(
  items: T[],
  fallback: T
): T {
  if (items.length === 0) return fallback;
  const counts = new Map<T, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  let best = fallback;
  let bestCount = -1;
  for (const [val, count] of counts.entries()) {
    if (count > bestCount) {
      best = val;
      bestCount = count;
    }
  }
  return best;
}

function inferSchemaTemplate(
  flatNodes: DetectedClassNode[],
  referencedFiles: DetectedReferencedFile[],
  schemaId: string,
  schemaName: string
): SchemaTemplate {
  const maxDepth = flatNodes.reduce((acc, n) => Math.max(acc, n.depth), -1);
  const folderLevels: SchemaFolderLevel[] = [];

  if (maxDepth < 0) {
    folderLevels.push(
      {
        id: `${schemaId}-l1`,
        levelName: 'Category',
        blocks: [
          { id: `${schemaId}-b1`, kind: 'number' },
          { id: `${schemaId}-b2`, kind: 'text', value: '. ' },
          { id: `${schemaId}-b3`, kind: 'field', key: 'name', label: 'Name' },
        ],
        sampleValues: { name: 'Category' },
      },
      {
        id: `${schemaId}-l2`,
        levelName: 'Subcategory',
        blocks: [
          { id: `${schemaId}-b4`, kind: 'number' },
          { id: `${schemaId}-b5`, kind: 'text', value: ' ' },
          { id: `${schemaId}-b6`, kind: 'field', key: 'name', label: 'Name' },
        ],
        sampleValues: { name: 'Subcategory' },
      }
    );
  } else {
    for (let d = 0; d <= maxDepth; d++) {
      const nodesAtDepth = flatNodes.filter((n) => n.depth === d);
      const delimiters = nodesAtDepth.map((n) => n.delimiterAfterCode);
      const delim = pickMostFrequent(delimiters, d === 0 ? '. ' : ' ');
      const folderPadding = pickMostFrequent(
        nodesAtDepth.map((n) => n.padding),
        1
      );
      const levelName =
        d === 0 ? 'Category' : d === 1 ? 'Subcategory' : `Level ${d + 1}`;
      const blocks: SchemaBlock[] = [
        folderPadding > 1
          ? { id: `${schemaId}-l${d}-num`, kind: 'number', padding: folderPadding }
          : { id: `${schemaId}-l${d}-num`, kind: 'number' },
      ];
      if (delim) {
        blocks.push({ id: `${schemaId}-l${d}-txt`, kind: 'text', value: delim });
      }
      blocks.push({
        id: `${schemaId}-l${d}-fld`,
        kind: 'field',
        key: 'name',
        label: 'Name',
      });
      folderLevels.push({
        id: `${schemaId}-l${d}`,
        levelName,
        blocks,
        sampleValues: { name: nodesAtDepth[0]?.name ?? levelName },
      });
    }
  }

  const parsedFiles = referencedFiles.filter((f) => f.seq > 0);
  const paddings = parsedFiles.map((f) => f.seqPadding);
  const fileDelimiters = parsedFiles
    .map((f) => f.delimiterAfterSeq)
    .filter((d) => d.length > 0);

  const inferredPadding = pickMostFrequent(paddings, 1);
  const inferredFileDelim = pickMostFrequent(fileDelimiters, '_');

  const fileBlocks: SchemaBlock[] = [
    { id: `${schemaId}-fb-num`, kind: 'number', padding: inferredPadding },
  ];
  if (inferredFileDelim) {
    fileBlocks.push({
      id: `${schemaId}-fb-txt`,
      kind: 'text',
      value: inferredFileDelim,
    });
  }
  fileBlocks.push({ id: `${schemaId}-fb-orig`, kind: 'orig' });

  return {
    id: schemaId,
    name: schemaName,
    folderLevels,
    fileBlocks,
    fileSampleValues: {},
  };
}

// ---------------------------------------------------------------------------
// Main Detection Function
// ---------------------------------------------------------------------------

function makeSyntheticRootPrefix(rawName: string, index: number): ParsedFolderPrefix {
  return {
    segments: [index],
    segmentPaddings: [1],
    code: String(index),
    codeSeparator: null,
    delimiterAfterCode: '. ',
    name: rawName.trim() || 'Imported',
  };
}

function subtreeHasSingleSegmentIndexedBranch(dir: ScannedImportDir): boolean {
  for (const sub of dir.subdirs) {
    const inspected = inspectFolderPrefix(sub.name);
    if (inspected.status === 'valid' && inspected.parsed.segments.length === 1) {
      return true;
    }
    if (subtreeHasSingleSegmentIndexedBranch(sub)) {
      return true;
    }
  }
  return false;
}

/**
 * Inspects direct class-level subfolders inside a scanned Base Folder so the UI
 * can prompt for index numbers only on folders that are not already indexed.
 */
export function inspectBaseFolderClassCandidates(
  scanned: ScannedImportTree
): BaseFolderClassCandidate[] {
  return scanned.root.subdirs.map((sub) => {
    const inspected = inspectFolderPrefix(sub.name);
    const alreadyIndexed =
      inspected.status === 'valid' && inspected.parsed.segments.length === 1;
    const parsedIndex = alreadyIndexed ? inspected.parsed.segments[0] : null;
    return {
      relPath: normalizeRel(sub.relPath),
      name: sub.name,
      absPath: sub.absPath,
      alreadyIndexed,
      parsedIndex,
      containsIndexedBranches: alreadyIndexed
        ? false
        : subtreeHasSingleSegmentIndexedBranch(sub),
      fileCount: countAllFilesInSubtree(sub),
    };
  });
}

/**
 * Pure, deterministic detector that analyzes a scanned directory tree,
 * classifies valid vs untrusted folders, classifies leaf files into
 * already-referenced vs deck files (with misplaced hints & borderline flags),
 * and infers a matching `SchemaTemplate`.
 */
export function detectImportProgress(
  scanned: ScannedImportTree,
  options: ImportDetectOptions = {}
): ImportDetectionResult {
  const demotedNodeIds = new Set(options.demotedNodeIds ?? []);
  const demotedFileIds = new Set(options.demotedFileIds ?? []);
  const promotedFileIds = new Set(options.promotedFileIds ?? []);

  const normalizedFolderOverrides = new Map<string, number>();
  if (options.folderIndexOverrides) {
    for (const [rawKey, rawVal] of Object.entries(options.folderIndexOverrides)) {
      if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0) {
        normalizedFolderOverrides.set(
          normalizeRel(rawKey).toLowerCase(),
          Math.floor(rawVal)
        );
      }
    }
  }

  const rootParsed = parseIndexedFolderName(scanned.root.name);
  const validRootOverride =
    options.rootIndexOverride !== undefined &&
    Number.isFinite(options.rootIndexOverride) &&
    options.rootIndexOverride >= 0
      ? Math.floor(options.rootIndexOverride)
      : undefined;

  const mode: ImportDetectMode =
    options.modeOverride === 'org-root'
      ? 'org-root'
      : options.modeOverride === 'single-branch'
        ? 'single-branch'
        : rootParsed
          ? 'single-branch'
          : 'org-root';

  const rootNodes: DetectedClassNode[] = [];
  const untrustedSubtrees: UntrustedSubtreeInfo[] = [];
  const dirToNodeId = new Map<string, string>();
  const orgWrapperDirLowers = new Set<string>();
  const branchSepCounts: Record<CodeSeparator, number> = { '.': 0, '-': 0, _: 0 };
  let explicitSepCount = 0;

  if (mode === 'single-branch') {
    const effectiveRootParsed =
      rootParsed ??
      (validRootOverride !== undefined
        ? makeSyntheticRootPrefix(scanned.root.name, validRootOverride)
        : null);
    if (effectiveRootParsed) {
      const branch = buildAcceptedBranch(
        scanned.root,
        effectiveRootParsed,
        validRootOverride,
        demotedNodeIds
      );
      if (branch) {
        rootNodes.push(branch.rootNode);
        untrustedSubtrees.push(...branch.untrusted);
        for (const [k, v] of branch.dirToNodeId.entries()) dirToNodeId.set(k, v);
        if (branch.hasExplicitSeparator) {
          branchSepCounts[branch.rootNode.codeSeparator] += 1;
          explicitSepCount += 1;
        }
      }
    }
  } else {
    const candidateRoots: Array<{
      dir: ScannedImportDir;
      parsed: ParsedFolderPrefix;
      indexOverride?: number;
    }> = [];

    const discoverOrgRootBranches = (
      dir: ScannedImportDir,
      ancestorRels: string[],
      isScannedRootLevel: boolean
    ): { foundAny: boolean; localUntrusted: UntrustedSubtreeInfo[] } => {
      let foundAny = false;
      const localUntrusted: UntrustedSubtreeInfo[] = [];

      for (const sub of dir.subdirs) {
        const subRel = normalizeRel(sub.relPath);
        const inspected = inspectFolderPrefix(sub.name);
        const overrideIdx = isScannedRootLevel
          ? normalizedFolderOverrides.get(subRel.toLowerCase())
          : undefined;

        if (overrideIdx !== undefined) {
          const effectiveParsed =
            inspected.status === 'valid' && inspected.parsed.segments.length === 1
              ? inspected.parsed
              : makeSyntheticRootPrefix(sub.name, overrideIdx);
          candidateRoots.push({
            dir: sub,
            parsed: effectiveParsed,
            indexOverride: overrideIdx,
          });
          foundAny = true;
          for (const anc of ancestorRels) {
            orgWrapperDirLowers.add(anc.toLowerCase());
          }
          continue;
        }

        if (inspected.status === 'valid' && inspected.parsed.segments.length === 1) {
          candidateRoots.push({ dir: sub, parsed: inspected.parsed });
          foundAny = true;
          for (const anc of ancestorRels) {
            orgWrapperDirLowers.add(anc.toLowerCase());
          }
          continue;
        }
        if (inspected.status === 'valid' && inspected.parsed.segments.length > 1) {
          localUntrusted.push({
            relPath: subRel,
            name: sub.name,
            reason: 'orphan-multi-segment-root',
            fileCount: countAllFilesInSubtree(sub),
          });
          continue;
        }

        const childRes = discoverOrgRootBranches(
          sub,
          [...ancestorRels, subRel],
          false
        );
        if (childRes.foundAny) {
          foundAny = true;
          orgWrapperDirLowers.add(subRel.toLowerCase());
          localUntrusted.push(...childRes.localUntrusted);
        } else {
          localUntrusted.push({
            relPath: subRel,
            name: sub.name,
            reason: inspected.status,
            fileCount: countAllFilesInSubtree(sub),
          });
        }
      }

      return { foundAny, localUntrusted };
    };

    const topDiscovery = discoverOrgRootBranches(scanned.root, [], true);
    untrustedSubtrees.push(...topDiscovery.localUntrusted);

    const singleRootOverride =
      candidateRoots.length === 1 ? validRootOverride : undefined;

    for (const { dir, parsed, indexOverride } of candidateRoots) {
      const branch = buildAcceptedBranch(
        dir,
        parsed,
        indexOverride ?? singleRootOverride,
        demotedNodeIds
      );
      if (branch) {
        rootNodes.push(branch.rootNode);
        untrustedSubtrees.push(...branch.untrusted);
        for (const [k, v] of branch.dirToNodeId.entries()) dirToNodeId.set(k, v);
        if (branch.hasExplicitSeparator) {
          branchSepCounts[branch.rootNode.codeSeparator] += 1;
          explicitSepCount += 1;
        }
      }
    }
    rootNodes.sort((a, b) => a.index - b.index || compareNames(a.name, b.name));
  }

  // Flatten active nodes & index by diskCode|codeSeparator for O(depth) misplaced lookup
  const flatNodes: DetectedClassNode[] = [];
  const nodeById = new Map<string, DetectedClassNode>();
  const nodeByDiskCodeAndSep = new Map<string, DetectedClassNode>();
  let maxDepth = 1;

  const collectNodes = (nodes: DetectedClassNode[]) => {
    for (const n of nodes) {
      flatNodes.push(n);
      nodeById.set(n.id, n);
      nodeByDiskCodeAndSep.set(`${n.diskCode}|${n.codeSeparator}`, n);
      if (n.diskSegments.length > maxDepth) {
        maxDepth = n.diskSegments.length;
      }
      collectNodes(n.children);
    }
  };
  collectNodes(rootNodes);

  const referencedFiles: DetectedReferencedFile[] = [];
  const deckFiles: DetectedDeckFile[] = [];
  let totalScannedFiles = 0;

  const walkClassifyFiles = (
    dir: ScannedImportDir,
    inUntrustedSubtree: boolean,
    inDemotedNodeSubtree: boolean
  ) => {
    const relDir = normalizeRel(dir.relPath);
    const relDirLower = relDir.toLowerCase();
    const dirId = makeNodeId(relDir);
    const isDemotedHere = inDemotedNodeSubtree || demotedNodeIds.has(dirId);
    const activeNodeId = !inUntrustedSubtree && !isDemotedHere
      ? dirToNodeId.get(relDirLower)
      : undefined;
    const activeNode = activeNodeId ? nodeById.get(activeNodeId) : undefined;
    const isOrgWrapper =
      mode === 'org-root' &&
      (dir === scanned.root || orgWrapperDirLowers.has(relDirLower));
    const nowUntrusted =
      inUntrustedSubtree ||
      (!activeNode && !isDemotedHere && !isOrgWrapper);

    for (const file of dir.files) {
      totalScannedFiles += 1;
      const fileId = makeFileId(file.relPath);

      if (activeNode && activeNode.isLeaf) {
        const cls = classifyLeafStem(
          file.stem,
          activeNode.diskSegments,
          activeNode.codeSeparator
        );

        if (cls.kind === 'referenced') {
          if (demotedFileIds.has(fileId)) {
            deckFiles.push({
              id: fileId,
              name: file.name,
              stem: file.stem,
              ext: file.ext,
              relPath: normalizeRel(file.relPath),
              sourcePath: file.sourcePath,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              reason: 'demoted-by-user',
              folderRelDir: relDir,
              isBorderline: false,
              promotable: false,
            });
          } else {
            referencedFiles.push({
              id: fileId,
              nodeId: activeNode.id,
              nodeCode: activeNode.code,
              diskNodeCode: activeNode.diskCode,
              name: file.name,
              stem: file.stem,
              ext: file.ext,
              relPath: normalizeRel(file.relPath),
              sourcePath: file.sourcePath,
              sizeBytes: file.sizeBytes,
              mtimeMs: file.mtimeMs,
              seq: cls.seq,
              seqPadding: cls.seqPadding,
              delimiterAfterSeq: cls.delimiterAfterSeq,
              origStem: cls.origStem,
              codeSeparator: activeNode.codeSeparator,
              wasZeroPadded: cls.wasZeroPadded,
              isBorderline: cls.isBorderline,
              borderlineReason: cls.borderlineReason,
              promotedByUser: false,
            });
          }
          continue;
        }

        // Leaf file did not pass strict referenced check -> check user promotion first
        if (promotedFileIds.has(fileId)) {
          referencedFiles.push({
            id: fileId,
            nodeId: activeNode.id,
            nodeCode: activeNode.code,
            diskNodeCode: activeNode.diskCode,
            name: file.name,
            stem: file.stem,
            ext: file.ext,
            relPath: normalizeRel(file.relPath),
            sourcePath: file.sourcePath,
            sizeBytes: file.sizeBytes,
            mtimeMs: file.mtimeMs,
            seq: cls.parsedSeq ?? 0,
            seqPadding: cls.parsedSeqPadding ?? 1,
            delimiterAfterSeq: cls.delimiterAfterSeq ?? '',
            origStem: cls.origStem ?? file.stem,
            codeSeparator: activeNode.codeSeparator,
            wasZeroPadded: cls.wasZeroPadded,
            hasMixedSeparator: cls.kind === 'mixed-separator',
            isBorderline: true,
            borderlineReason: cls.kind,
            promotedByUser: true,
          });
          continue;
        }

        // Check if misplaced (matches another detected class!)
        const misplacedTarget =
          cls.kind === 'unindexed'
            ? findMisplacedTarget(file.stem, activeNode.id, nodeByDiskCodeAndSep, maxDepth)
            : null;
        const reason: DeckFileReason = misplacedTarget
          ? 'misplaced'
          : cls.kind === 'unindexed'
            ? 'unindexed-name'
            : cls.kind;

        deckFiles.push({
          id: fileId,
          name: file.name,
          stem: file.stem,
          ext: file.ext,
          relPath: normalizeRel(file.relPath),
          sourcePath: file.sourcePath,
          sizeBytes: file.sizeBytes,
          mtimeMs: file.mtimeMs,
          reason,
          folderRelDir: relDir,
          isBorderline: true,
          promotable: true,
          suggestedNodeId: misplacedTarget?.id,
          suggestedNodeCode: misplacedTarget?.code,
          suggestedNodeName: misplacedTarget?.name,
        });
        continue;
      }

      // Not in an active leaf class (non-leaf, untrusted subtree, demoted subtree, or org-root)
      const misplacedTarget = !isDemotedHere
        ? findMisplacedTarget(
            file.stem,
            activeNode?.id ?? null,
            nodeByDiskCodeAndSep,
            maxDepth
          )
        : null;
      let reason: DeckFileReason;
      if (nowUntrusted) {
        reason = 'untrusted-subfolder';
      } else if (isDemotedHere) {
        reason = 'demoted-by-user';
      } else if (misplacedTarget) {
        reason = 'misplaced';
      } else if (activeNode && !activeNode.isLeaf) {
        reason = 'non-leaf-folder';
      } else {
        reason = 'unindexed-name';
      }

      deckFiles.push({
        id: fileId,
        name: file.name,
        stem: file.stem,
        ext: file.ext,
        relPath: normalizeRel(file.relPath),
        sourcePath: file.sourcePath,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        reason,
        folderRelDir: relDir,
        isBorderline: false,
        promotable: false,
        suggestedNodeId: misplacedTarget?.id,
        suggestedNodeCode: misplacedTarget?.code,
        suggestedNodeName: misplacedTarget?.name,
      });
    }

    for (const sub of dir.subdirs) {
      walkClassifyFiles(sub, nowUntrusted, isDemotedHere);
    }
  };

  walkClassifyFiles(scanned.root, false, false);

  const inferredCodeSeparator: CodeSeparator =
    explicitSepCount > 0 ? pickPreferredSeparator(branchSepCounts) : '.';

  const schemaId = options.schemaId ?? 'schema-imported';
  const defaultSchemaName =
    rootNodes.length === 1
      ? `Imported (${rootNodes[0].name})`
      : 'Imported Schema';
  const inferredSchema = inferSchemaTemplate(
    flatNodes,
    referencedFiles,
    schemaId,
    options.schemaName ?? defaultSchemaName
  );

  const leafClassCount = flatNodes.filter((n) => n.isLeaf).length;
  const borderlineCount =
    flatNodes.filter((n) => n.isBorderline).length +
    referencedFiles.filter((f) => f.isBorderline).length +
    deckFiles.filter((f) => f.isBorderline).length;

  return {
    mode,
    targetParentId: options.targetParentId ?? null,
    rootNodes,
    flatNodes,
    referencedFiles,
    deckFiles,
    untrustedSubtrees,
    inferredCodeSeparator,
    hasExplicitSeparator: explicitSepCount > 0,
    inferredSchema,
    scanIssues: [...scanned.scanIssues],
    stats: {
      totalScannedFiles,
      classCount: flatNodes.length,
      leafClassCount,
      referencedFileCount: referencedFiles.length,
      deckFileCount: deckFiles.length,
      untrustedFolderCount: untrustedSubtrees.length,
      borderlineCount,
    },
  };
}

// ---------------------------------------------------------------------------
// Git-Like Merge & Conflict Planner
// ---------------------------------------------------------------------------

interface FinalizedDirLookupEntry {
  name: string;
  absPath?: string;
}

function buildFinalizedByDirMap(
  finalizedEntriesByDir: FinalizedEntriesByDir
): Map<string, FinalizedDirLookupEntry[]> {
  const map = new Map<string, FinalizedDirLookupEntry[]>();
  for (const [rawDir, entries] of Object.entries(finalizedEntriesByDir)) {
    const key = normalizeRel(rawDir).toLowerCase();
    const list: FinalizedDirLookupEntry[] = [];
    for (const entry of entries) {
      if (typeof entry === 'string') {
        list.push({ name: entry });
      } else if (!entry.isDir) {
        list.push({ name: entry.name, absPath: entry.absPath });
      }
    }
    map.set(key, list);
  }
  return map;
}

function buildVirtualFilesByDirMap(
  draft: VirtualDraftState
): Map<string, VirtualDraftFile[]> {
  const map = new Map<string, VirtualDraftFile[]>();
  for (const file of draft.files) {
    const key = parentRelOf(file.relPath).toLowerCase();
    const bucket = map.get(key);
    if (bucket) bucket.push(file);
    else map.set(key, [file]);
  }
  return map;
}

interface DirCollisionIndex {
  finalizedByNameLower: Map<string, FinalizedDirLookupEntry>;
  draftByNameLower: Map<string, VirtualDraftFile>;
  occupiedLower: Set<string>;
  seqSet: Set<number>;
  maxSeq: number;
}

function buildDirCollisionIndex(
  finalizedEntries: FinalizedDirLookupEntry[],
  draftFiles: VirtualDraftFile[],
  nodeCode: string,
  fileBlocks: SchemaBlock[],
  separator: string
): DirCollisionIndex {
  const finalizedByNameLower = new Map<string, FinalizedDirLookupEntry>();
  const draftByNameLower = new Map<string, VirtualDraftFile>();
  const occupiedLower = new Set<string>();
  const seqSet = new Set<number>();
  let maxSeq = 0;

  const trackSeq = (name: string) => {
    const s = extractSeqFromExistingFileName(name, nodeCode, fileBlocks, separator);
    if (s !== null) {
      seqSet.add(s);
      if (s > maxSeq) maxSeq = s;
    }
  };

  for (const fe of finalizedEntries) {
    const lower = fe.name.toLowerCase();
    finalizedByNameLower.set(lower, fe);
    occupiedLower.add(lower);
    trackSeq(fe.name);
  }
  for (const df of draftFiles) {
    const base = baseNameOf(df.relPath);
    const lower = base.toLowerCase();
    draftByNameLower.set(lower, df);
    occupiedLower.add(lower);
    trackSeq(base);
  }

  return {
    finalizedByNameLower,
    draftByNameLower,
    occupiedLower,
    seqSet,
    maxSeq,
  };
}

function resolveTargetFileName(
  file: DetectedReferencedFile,
  targetCode: string,
  targetSeparator: string,
  forceSeparatorConvert: boolean
): string {
  if (
    !forceSeparatorConvert &&
    file.codeSeparator === targetSeparator &&
    targetCode === file.diskNodeCode &&
    !file.wasZeroPadded &&
    !file.hasMixedSeparator
  ) {
    return file.name;
  }
  return convertCodeSeparatorInFileName(file, targetCode, targetSeparator);
}

function remapRelPrefix(relPath: string, oldPrefix: string, newPrefix: string): string {
  const clean = normalizeRel(relPath);
  const oldClean = normalizeRel(oldPrefix);
  const newClean = normalizeRel(newPrefix);
  const cleanLower = clean.toLowerCase();
  const oldLower = oldClean.toLowerCase();
  if (cleanLower === oldLower) return newClean;
  if (cleanLower.startsWith(`${oldLower}/`)) {
    const suffix = clean.slice(oldClean.length);
    return newClean ? `${newClean}${suffix}` : suffix.replace(/^\/+/, '');
  }
  return clean;
}

function syncDraftWithMergedWorkspace(
  origWorkspace: WorkspaceConfig,
  mergedWorkspace: WorkspaceConfig,
  draft: VirtualDraftState,
  finalizedEntriesByDir: FinalizedEntriesByDir
): VirtualDraftState {
  const hasDraftEntries =
    draft.files.length > 0 ||
    draft.dirs.length > 0 ||
    Object.keys(draft.syncedClassDirs).length > 0;
  if (!mergedWorkspace.baseFolderName?.trim() && !hasDraftEntries) {
    return draft;
  }

  const runFullSync = (): VirtualDraftState => {
    const finalizedNamesOnly: Record<string, string[]> = {};
    for (const [k, entries] of Object.entries(finalizedEntriesByDir)) {
      finalizedNamesOnly[normalizeRel(k).toLowerCase()] = entries
        .filter((e) => typeof e === 'string' || !e.isDir)
        .map((e) => (typeof e === 'string' ? e : e.name));
    }
    const syncWs = mergedWorkspace.baseFolderName?.trim()
      ? mergedWorkspace
      : { ...mergedWorkspace, baseFolderName: '__virtual__' };
    return syncVirtualDraftWithTree(draft, syncWs, finalizedNamesOnly);
  };

  if (origWorkspace.codeSeparator !== mergedWorkspace.codeSeparator) {
    return runFullSync();
  }

  const beforeEntries = buildTreeFolderIndex(origWorkspace);
  const beforeByNodeId = new Map(beforeEntries.map((e) => [e.node.id, e]));
  const afterEntries = buildTreeFolderIndex(mergedWorkspace);

  const moves: Array<{ prevRel: string; desiredRel: string }> = [];
  let fileFormatChanged = false;
  const nextSyncedClassDirs = { ...draft.syncedClassDirs };

  for (const afterEntry of afterEntries) {
    const beforeEntry = beforeByNodeId.get(afterEntry.node.id);
    if (!beforeEntry) continue;
    const prevRel = normalizeRel(
      draft.syncedClassDirs[afterEntry.node.id] || beforeEntry.relDir
    );
    const desiredRel = normalizeRel(afterEntry.relDir);
    if (prevRel && desiredRel && prevRel !== desiredRel) {
      moves.push({ prevRel, desiredRel });
      nextSyncedClassDirs[afterEntry.node.id] = desiredRel;
    }
    const beforeBlocks = resolveEffectiveFileBlocks(
      origWorkspace,
      beforeEntry.nodePath
    ).blocks;
    const afterBlocks = resolveEffectiveFileBlocks(
      mergedWorkspace,
      afterEntry.nodePath
    ).blocks;
    if (
      beforeEntry.code !== afterEntry.code ||
      JSON.stringify(beforeBlocks) !== JSON.stringify(afterBlocks)
    ) {
      fileFormatChanged = true;
    }
  }

  if (moves.length === 0 && !fileFormatChanged) {
    return draft;
  }

  if (fileFormatChanged) {
    return runFullSync();
  }

  moves.sort((a, b) => b.prevRel.length - a.prevRel.length);
  const remapPath = (targetPath: string): string => {
    const clean = normalizeRel(targetPath);
    const cleanLower = clean.toLowerCase();
    for (const m of moves) {
      const mLower = m.prevRel.toLowerCase();
      if (cleanLower === mLower || cleanLower.startsWith(`${mLower}/`)) {
        return remapRelPrefix(clean, m.prevRel, m.desiredRel);
      }
    }
    return clean;
  };

  return {
    ...draft,
    syncedClassDirs: nextSyncedClassDirs,
    dirs: draft.dirs.map(remapPath),
    files: draft.files.map((f) => ({
      ...f,
      relPath: remapPath(f.relPath),
    })),
  };
}

function convertCodeSeparatorInFileName(
  file: DetectedReferencedFile,
  targetCode: string,
  targetSeparator: string
): string {
  if (file.seq <= 0) return file.name;
  const seqStr = String(file.seq).padStart(file.seqPadding, '0');
  const stem = `${targetCode}${targetSeparator}${seqStr}${file.delimiterAfterSeq}${file.origStem}`;
  return sanitizeWindowsName(`${stem}${file.ext}`, file.name);
}

function computeExpectedFinalizedAbsPath(
  workspace: WorkspaceConfig,
  targetRelPath: string
): string | null {
  if (!workspace.rootPath?.trim() || !workspace.baseFolderName?.trim()) {
    return null;
  }
  const root = workspace.rootPath.trim().replace(/[\\/]+$/, '');
  const base = workspace.baseFolderName.trim().replace(/^[\\/]+|[\\/]+$/g, '');
  const rel = normalizeRel(targetRelPath);
  return normalizeOsPathForCompare(`${root}/${base}/${rel}`);
}

function extractSeqFromExistingFileName(
  fileName: string,
  nodeCode: string,
  fileBlocks: SchemaBlock[],
  separator: string
): number | null {
  const seq = extractExistingMaxSeq([fileName], nodeCode, fileBlocks, separator);
  return seq > 0 ? seq : null;
}

function createUniqueDraftFileName(
  desiredName: string,
  occupiedLower: Set<string>
): string {
  if (!occupiedLower.has(desiredName.toLowerCase())) {
    return desiredName;
  }
  const dotIdx = desiredName.lastIndexOf('.');
  const stem = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
  const ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';
  let counter = 2;
  while (true) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!occupiedLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
}

function makeConflictId(
  parentId: string | null,
  index: number,
  importedNodeId: string
): string {
  return `class-conflict:${parentId ?? 'root'}:${index}:${importedNodeId}`;
}

function cloneTree(nodes: ClassNode[]): ClassNode[] {
  return nodes.map((n) => ({
    ...n,
    children: cloneTree(n.children),
  }));
}

function createWorkspaceNodeFromDetected(
  detected: DetectedClassNode,
  parentId: string | null,
  indexOverride: number | undefined,
  schemaIdToAttach: string | undefined,
  usedIds: Set<string>
): ClassNode {
  let id = detected.id;
  if (usedIds.has(id)) {
    let suffix = 2;
    while (usedIds.has(`${id}_${suffix}`)) suffix += 1;
    id = `${id}_${suffix}`;
  }
  usedIds.add(id);

  const node: ClassNode = {
    id,
    parentId,
    index: indexOverride ?? detected.index,
    name: detected.name,
    schemaId: schemaIdToAttach,
    fieldValues: { name: detected.name },
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
    children: [],
  };
  return node;
}

function collectUsedNodeIds(nodes: ClassNode[], out: Set<string>) {
  for (const n of nodes) {
    out.add(n.id);
    collectUsedNodeIds(n.children, out);
  }
}

function mergeImportedSubtreeIntoWorkspace(
  workspace: WorkspaceConfig,
  detection: ImportDetectionResult,
  targetParentId: string | null,
  attachInferredSchema: boolean,
  classResolutions: Record<string, ClassConflictResolution>,
  defaultClassResolution: ClassConflictResolution
): {
  nextWorkspace: WorkspaceConfig;
  importedToWorkspaceNodeId: Map<string, string>;
  demotedImportedNodeIds: Set<string>;
  stats: {
    addedClassCount: number;
    mergedClassCount: number;
    reindexedClassCount: number;
    demotedClassCount: number;
  };
  attachedSchemaId: string | null;
} {
  let nextSchemas = [...workspace.schemas];
  let attachedSchemaId: string | null = null;
  if (attachInferredSchema) {
    const existingIdx = nextSchemas.findIndex(
      (s) => s.id === detection.inferredSchema.id
    );
    if (existingIdx === -1) {
      nextSchemas.push(detection.inferredSchema);
    } else {
      nextSchemas[existingIdx] = detection.inferredSchema;
    }
    attachedSchemaId = detection.inferredSchema.id;
  }

  const nextTree = cloneTree(workspace.tree);
  const usedIds = new Set<string>();
  collectUsedNodeIds(nextTree, usedIds);

  const importedToWorkspaceNodeId = new Map<string, string>();
  const demotedImportedNodeIds = new Set<string>();
  const stats = {
    addedClassCount: 0,
    mergedClassCount: 0,
    reindexedClassCount: 0,
    demotedClassCount: 0,
  };

  const markSubtreeDemoted = (node: DetectedClassNode) => {
    demotedImportedNodeIds.add(node.id);
    stats.demotedClassCount += 1;
    for (const c of node.children) markSubtreeDemoted(c);
  };

  const mergeLists = (
    existingList: ClassNode[],
    importedList: DetectedClassNode[],
    parentId: string | null,
    isImportRootLevel: boolean
  ): ClassNode[] => {
    const result = [...existingList];
    // Pre-seed all existing AND imported indices so a re-indexed node never collides with a later imported sibling
    const usedIndices = new Set<number>([
      ...result.map((n) => n.index),
      ...importedList.map((n) => n.index),
    ]);

    for (const imp of importedList) {
      const existingMatch = result.find((n) => n.index === imp.index);

      if (!existingMatch) {
        const schemaToSet = isImportRootLevel
          ? attachedSchemaId ?? workspace.defaultSchemaId
          : undefined;
        const created = createWorkspaceNodeFromDetected(
          imp,
          parentId,
          imp.index,
          schemaToSet,
          usedIds
        );
        usedIndices.add(created.index);
        result.push(created);
        importedToWorkspaceNodeId.set(imp.id, created.id);
        stats.addedClassCount += 1;
        created.children = mergeLists([], imp.children, created.id, false);
        continue;
      }

      const sameName =
        existingMatch.name.trim().toLowerCase() === imp.name.trim().toLowerCase();
      const conflictId = makeConflictId(parentId, imp.index, imp.id);
      const resolution: ClassConflictResolution = sameName
        ? 'merge'
        : classResolutions[conflictId] ?? defaultClassResolution;

      if (resolution === 'to-deck') {
        markSubtreeDemoted(imp);
        continue;
      }

      if (resolution === 'reindex') {
        let nextIdx = usedIndices.size === 0 ? 1 : Math.max(...usedIndices) + 1;
        while (usedIndices.has(nextIdx)) nextIdx += 1;
        usedIndices.add(nextIdx);
        const schemaToSet = isImportRootLevel
          ? attachedSchemaId ?? workspace.defaultSchemaId
          : undefined;
        const created = createWorkspaceNodeFromDetected(
          imp,
          parentId,
          nextIdx,
          schemaToSet,
          usedIds
        );
        result.push(created);
        importedToWorkspaceNodeId.set(imp.id, created.id);
        stats.addedClassCount += 1;
        stats.reindexedClassCount += 1;
        created.children = mergeLists([], imp.children, created.id, false);
        continue;
      }

      // 'merge' or 'replace'
      if (resolution === 'replace') {
        existingMatch.name = imp.name;
        existingMatch.fieldValues = {
          ...(existingMatch.fieldValues ?? {}),
          name: imp.name,
        };
        if (isImportRootLevel && attachedSchemaId) {
          existingMatch.schemaId = attachedSchemaId;
        }
      } else if (isImportRootLevel && attachedSchemaId && !existingMatch.schemaId) {
        existingMatch.schemaId = attachedSchemaId;
      }

      importedToWorkspaceNodeId.set(imp.id, existingMatch.id);
      stats.mergedClassCount += 1;
      existingMatch.children = mergeLists(
        existingMatch.children,
        imp.children,
        existingMatch.id,
        false
      );
    }

    return result;
  };

  if (targetParentId === null) {
    const mergedRoot = mergeLists(nextTree, detection.rootNodes, null, true);
    const nextWorkspace: WorkspaceConfig = {
      ...workspace,
      schemas: nextSchemas,
      tree: sortTreeByIndex(mergedRoot),
    };
    return {
      nextWorkspace,
      importedToWorkspaceNodeId,
      demotedImportedNodeIds,
      stats,
      attachedSchemaId,
    };
  }

  const targetParent = findNode(nextTree, targetParentId);
  if (!targetParent) {
    // Fallback to root if targetParentId is missing
    const mergedRoot = mergeLists(nextTree, detection.rootNodes, null, true);
    return {
      nextWorkspace: {
        ...workspace,
        schemas: nextSchemas,
        tree: sortTreeByIndex(mergedRoot),
      },
      importedToWorkspaceNodeId,
      demotedImportedNodeIds,
      stats,
      attachedSchemaId,
    };
  }

  targetParent.children = mergeLists(
    targetParent.children,
    detection.rootNodes,
    targetParent.id,
    true
  );

  return {
    nextWorkspace: {
      ...workspace,
      schemas: nextSchemas,
      tree: sortTreeByIndex(nextTree),
    },
    importedToWorkspaceNodeId,
    demotedImportedNodeIds,
    stats,
    attachedSchemaId,
  };
}

/**
 * Builds a Git-like merge preview & conflict plan without mutating `workspace` or `virtualDraft`.
 */
export function buildImportMergePlan(
  detection: ImportDetectionResult,
  workspace: WorkspaceConfig,
  virtualDraft: VirtualDraftState,
  finalizedEntriesByDir: FinalizedEntriesByDir = {},
  options: ImportMergeOptions = {}
): ImportMergePlan {
  const targetParentId =
    options.targetParentId !== undefined
      ? options.targetParentId
      : detection.targetParentId;
  const attachInferredSchema = options.attachInferredSchema ?? true;
  const defaultClassRes = options.defaultClassResolution ?? 'reindex';
  const defaultFileRes = options.defaultFileResolution ?? 'resequence';
  const chosenClassResolutions = options.resolutions?.classResolutions ?? {};
  const chosenFileResolutions = options.resolutions?.fileResolutions ?? {};

  const resolvedTargetParentId =
    targetParentId !== null && findNode(workspace.tree, targetParentId)
      ? targetParentId
      : null;

  const separatorMismatch: ImportSeparatorMismatch | null =
    detection.hasExplicitSeparator &&
    detection.inferredCodeSeparator !== workspace.codeSeparator
      ? {
          workspaceSeparator: workspace.codeSeparator,
          importedSeparator: detection.inferredCodeSeparator,
          resolution:
            options.resolutions?.separatorResolution ??
            options.separatorResolution ??
            'convert',
        }
      : null;

  const classConflicts: ImportClassConflict[] = [];
  const usedPreviewNodeIds = new Set<string>();
  collectUsedNodeIds(workspace.tree, usedPreviewNodeIds);
  const allocatePreviewNodeId = (rawId: string): string => {
    let id = rawId;
    if (usedPreviewNodeIds.has(id)) {
      let suffix = 2;
      while (usedPreviewNodeIds.has(`${id}_${suffix}`)) suffix += 1;
      id = `${id}_${suffix}`;
    }
    usedPreviewNodeIds.add(id);
    return id;
  };

  const buildPreviewNewBranch = (
    imp: DetectedClassNode,
    parentId: string | null,
    parentCode: string,
    sep: string
  ): ImportTreePreviewNode => {
    const code = parentCode ? `${parentCode}${sep}${imp.index}` : String(imp.index);
    const allocatedId = allocatePreviewNodeId(imp.id);
    return {
      previewId: `new:${allocatedId}`,
      status: 'new',
      nodeId: allocatedId,
      parentId,
      index: imp.index,
      name: imp.name,
      code,
      importedNode: imp,
      children: buildPreviewList([], imp.children, allocatedId, code),
    };
  };

  const buildPreviewExistingBranch = (
    node: ClassNode,
    parentCode: string,
    sep: string
  ): ImportTreePreviewNode => {
    const code = parentCode ? `${parentCode}${sep}${node.index}` : String(node.index);
    return {
      previewId: `existing:${node.id}`,
      status: 'existing',
      nodeId: node.id,
      parentId: node.parentId,
      index: node.index,
      name: node.name,
      code,
      existingNode: node,
      children: node.children.map((c) => buildPreviewExistingBranch(c, code, sep)),
    };
  };

  const effectiveSep =
    separatorMismatch?.resolution === 'switch-workspace'
      ? separatorMismatch.importedSeparator
      : workspace.codeSeparator;

  const toSyntheticClassNode = (
    imp: DetectedClassNode,
    allocatedId: string,
    pId: string | null,
    idx: number
  ): ClassNode => ({
    id: allocatedId,
    parentId: pId,
    index: idx,
    name: imp.name,
    schemaId: null,
    fieldValues: { name: imp.name },
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
    children: [],
  });

  const upsertClassConflict = (
    entry: ImportClassConflict
  ): void => {
    const existingIdx = classConflicts.findIndex(
      (c) => c.conflictId === entry.conflictId
    );
    if (existingIdx !== -1) {
      classConflicts[existingIdx] = entry;
    } else {
      classConflicts.push(entry);
    }
  };

  const buildPreviewList = (
    existingList: ClassNode[],
    importedList: DetectedClassNode[],
    parentId: string | null,
    parentCode: string
  ): ImportTreePreviewNode[] => {
    const previewNodes: ImportTreePreviewNode[] = [];
    const matchedExistingIds = new Set<string>();
    const allocatedIndices = new Set<number>([
      ...existingList.map((n) => n.index),
      ...importedList.map((n) => n.index),
    ]);
    const claimedByIndex = new Map<
      number,
      {
        node: ClassNode;
        previewIdx: number | null;
        fromExisting: boolean;
        mergedImportedChildren: DetectedClassNode[];
      }
    >();
    for (const ex of existingList) {
      claimedByIndex.set(ex.index, {
        node: { ...ex, children: [...ex.children] },
        previewIdx: null,
        fromExisting: true,
        mergedImportedChildren: [],
      });
    }

    const allocateNextReindex = (): number => {
      let candidate =
        allocatedIndices.size === 0 ? 1 : Math.max(...allocatedIndices) + 1;
      while (allocatedIndices.has(candidate)) candidate += 1;
      return candidate;
    };

    for (const imp of importedList) {
      const claim = claimedByIndex.get(imp.index);
      if (!claim) {
        allocatedIndices.add(imp.index);
        const newNode = buildPreviewNewBranch(imp, parentId, parentCode, effectiveSep);
        const pIdx = previewNodes.push(newNode) - 1;
        claimedByIndex.set(imp.index, {
          node: toSyntheticClassNode(imp, newNode.nodeId, parentId, imp.index),
          previewIdx: pIdx,
          fromExisting: false,
          mergedImportedChildren: [...imp.children],
        });
        continue;
      }

      const existingMatch = claim.node;
      if (claim.fromExisting) {
        matchedExistingIds.add(existingMatch.id);
      }

      const writeClaimedPreview = (nextNode: ImportTreePreviewNode) => {
        if (claim.previewIdx !== null) {
          previewNodes[claim.previewIdx] = nextNode;
        } else {
          claim.previewIdx = previewNodes.push(nextNode) - 1;
        }
      };

      const code = parentCode
        ? `${parentCode}${effectiveSep}${existingMatch.index}`
        : String(existingMatch.index);
      const sameName =
        existingMatch.name.trim().toLowerCase() === imp.name.trim().toLowerCase();

      if (sameName) {
        claim.mergedImportedChildren = [
          ...claim.mergedImportedChildren,
          ...imp.children,
        ];
        const origChildren = claim.fromExisting ? existingMatch.children : [];
        const mergedStatus: PreviewNodeStatus = claim.fromExisting ? 'merge' : 'new';
        writeClaimedPreview({
          previewId: `${mergedStatus}:${existingMatch.id}`,
          status: mergedStatus,
          nodeId: existingMatch.id,
          parentId,
          index: existingMatch.index,
          name: existingMatch.name,
          code,
          ...(claim.fromExisting ? { existingNode: existingMatch } : {}),
          importedNode: imp,
          children: buildPreviewList(
            origChildren,
            claim.mergedImportedChildren,
            existingMatch.id,
            code
          ),
        });
        continue;
      }

      // Name differs -> class conflict (against workspace or an earlier imported sibling)
      const conflictId = makeConflictId(parentId, imp.index, imp.id);
      const suggestedReindex = allocateNextReindex();
      const chosen = chosenClassResolutions[conflictId] ?? null;

      if (chosen === 'reindex' || (chosen === null && defaultClassRes === 'reindex')) {
        allocatedIndices.add(suggestedReindex);
      }

      upsertClassConflict({
        conflictId,
        parentId,
        existingNode: existingMatch,
        importedNode: imp,
        suggestedReindex,
        defaultResolution: defaultClassRes,
        resolution: chosen,
      });

      if (chosen === 'to-deck') {
        if (claim.previewIdx === null) {
          writeClaimedPreview(
            buildPreviewExistingBranch(existingMatch, parentCode, effectiveSep)
          );
        }
        continue;
      }

      if (chosen === 'reindex') {
        if (claim.previewIdx === null) {
          writeClaimedPreview(
            buildPreviewExistingBranch(existingMatch, parentCode, effectiveSep)
          );
        }
        const reindexedBranch = buildPreviewNewBranch(
          { ...imp, index: suggestedReindex },
          parentId,
          parentCode,
          effectiveSep
        );
        const pIdx =
          previewNodes.push({
            ...reindexedBranch,
            conflictId,
          }) - 1;
        claimedByIndex.set(suggestedReindex, {
          node: toSyntheticClassNode(imp, reindexedBranch.nodeId, parentId, suggestedReindex),
          previewIdx: pIdx,
          fromExisting: false,
          mergedImportedChildren: [...imp.children],
        });
        continue;
      }

      if (chosen === 'replace') {
        claim.node = {
          ...existingMatch,
          name: imp.name,
          fieldValues: {
            ...(existingMatch.fieldValues ?? {}),
            name: imp.name,
          },
        };
        claim.mergedImportedChildren = [
          ...claim.mergedImportedChildren,
          ...imp.children,
        ];
        const origChildren = claim.fromExisting ? existingMatch.children : [];
        const replacedStatus: PreviewNodeStatus = claim.fromExisting ? 'merge' : 'new';
        writeClaimedPreview({
          previewId: `${replacedStatus}:${existingMatch.id}`,
          status: replacedStatus,
          nodeId: existingMatch.id,
          parentId,
          index: existingMatch.index,
          name: imp.name,
          code,
          ...(claim.fromExisting ? { existingNode: claim.node } : {}),
          importedNode: imp,
          conflictId,
          children: buildPreviewList(
            origChildren,
            claim.mergedImportedChildren,
            existingMatch.id,
            code
          ),
        });
        continue;
      }

      if (chosen === 'merge') {
        claim.mergedImportedChildren = [
          ...claim.mergedImportedChildren,
          ...imp.children,
        ];
        const origChildren = claim.fromExisting ? existingMatch.children : [];
        const mergedStatus: PreviewNodeStatus = claim.fromExisting ? 'merge' : 'new';
        writeClaimedPreview({
          previewId: `${mergedStatus}:${existingMatch.id}`,
          status: mergedStatus,
          nodeId: existingMatch.id,
          parentId,
          index: existingMatch.index,
          name: existingMatch.name,
          code,
          ...(claim.fromExisting ? { existingNode: existingMatch } : {}),
          importedNode: imp,
          conflictId,
          children: buildPreviewList(
            origChildren,
            claim.mergedImportedChildren,
            existingMatch.id,
            code
          ),
        });
        continue;
      }

      // Unresolved conflict: still recurse into imported children using projected parent ID
      // so intra-scan child conflicts are surfaced cleanly in preview and plan.
      const projectedUnresolvedParentId =
        defaultClassRes === 'reindex'
          ? allocatePreviewNodeId(imp.id)
          : existingMatch.id;
      const children = buildPreviewList(
        defaultClassRes === 'reindex' ? [] : existingMatch.children,
        imp.children,
        projectedUnresolvedParentId,
        code
      );

      writeClaimedPreview({
        previewId: `conflict:${conflictId}`,
        status: 'conflict',
        nodeId: existingMatch.id,
        parentId,
        index: existingMatch.index,
        name: existingMatch.name,
        code,
        existingNode: existingMatch,
        importedNode: imp,
        conflictId,
        children,
      });
    }

    for (const existing of existingList) {
      if (!matchedExistingIds.has(existing.id)) {
        previewNodes.push(buildPreviewExistingBranch(existing, parentCode, effectiveSep));
      }
    }

    previewNodes.sort(
      (a, b) => a.index - b.index || compareNames(a.name, b.name)
    );
    return previewNodes;
  };

  const buildFullTreePreview = (
    nodes: ClassNode[],
    parentCode: string
  ): ImportTreePreviewNode[] => {
    return nodes.map((n) => {
      const code = parentCode ? `${parentCode}${effectiveSep}${n.index}` : String(n.index);
      if (n.id === resolvedTargetParentId) {
        return {
          previewId: `existing:${n.id}`,
          status: 'existing',
          nodeId: n.id,
          parentId: n.parentId,
          index: n.index,
          name: n.name,
          code,
          existingNode: n,
          children: buildPreviewList(n.children, detection.rootNodes, n.id, code),
        };
      }
      return {
        previewId: `existing:${n.id}`,
        status: 'existing',
        nodeId: n.id,
        parentId: n.parentId,
        index: n.index,
        name: n.name,
        code,
        existingNode: n,
        children: buildFullTreePreview(n.children, code),
      };
    });
  };

  const treePreview =
    resolvedTargetParentId === null
      ? buildPreviewList(workspace.tree, detection.rootNodes, null, '')
      : buildFullTreePreview(workspace.tree, '');

  // Project merged tree using chosen resolutions (falling back to default for file projection)
  const projectedClassResolutions: Record<string, ClassConflictResolution> = {};
  for (const c of classConflicts) {
    projectedClassResolutions[c.conflictId] = c.resolution ?? c.defaultResolution;
  }
  const effectiveWorkspaceForProjection: WorkspaceConfig =
    separatorMismatch?.resolution === 'switch-workspace'
      ? { ...workspace, codeSeparator: separatorMismatch.importedSeparator }
      : workspace;

  const {
    nextWorkspace: projectedWorkspace,
    importedToWorkspaceNodeId,
    demotedImportedNodeIds,
  } = mergeImportedSubtreeIntoWorkspace(
    effectiveWorkspaceForProjection,
    detection,
    resolvedTargetParentId,
    attachInferredSchema,
    projectedClassResolutions,
    defaultClassRes
  );

  const projectedDraftForPlan = syncDraftWithMergedWorkspace(
    workspace,
    projectedWorkspace,
    virtualDraft,
    finalizedEntriesByDir
  );

  const folderEntries = buildTreeFolderIndex(projectedWorkspace);
  const entryByNodeId = new Map(folderEntries.map((e) => [e.node.id, e]));
  const virtualFilesByDir = buildVirtualFilesByDirMap(projectedDraftForPlan);
  const finalizedByDir = buildFinalizedByDirMap(finalizedEntriesByDir);

  const fileBlocksByNodeId = new Map<string, SchemaBlock[]>();
  const dirStateByKey = new Map<string, DirCollisionIndex>();

  const fileConflicts: ImportFileConflict[] = [];
  let alreadyFinalizedSkipCount = 0;

  const shouldForceSepConvert =
    separatorMismatch !== null && separatorMismatch.resolution === 'convert';

  for (const refFile of detection.referencedFiles) {
    if (demotedImportedNodeIds.has(refFile.nodeId)) continue;
    const targetNodeId = importedToWorkspaceNodeId.get(refFile.nodeId);
    if (!targetNodeId) continue;
    const entry = entryByNodeId.get(targetNodeId);
    if (!entry) continue;

    const targetRelDir = normalizeRel(entry.relDir);
    const dirKey = targetRelDir.toLowerCase();

    let fileBlocks = fileBlocksByNodeId.get(targetNodeId);
    if (!fileBlocks) {
      fileBlocks = resolveEffectiveFileBlocks(projectedWorkspace, entry.nodePath).blocks;
      fileBlocksByNodeId.set(targetNodeId, fileBlocks);
    }

    let dirState = dirStateByKey.get(dirKey);
    if (!dirState) {
      dirState = buildDirCollisionIndex(
        finalizedByDir.get(dirKey) ?? [],
        virtualFilesByDir.get(dirKey) ?? [],
        entry.code,
        fileBlocks,
        projectedWorkspace.codeSeparator
      );
      dirStateByKey.set(dirKey, dirState);
    }

    const targetFileName = resolveTargetFileName(
      refFile,
      entry.code,
      effectiveWorkspaceForProjection.codeSeparator,
      shouldForceSepConvert
    );
    const targetRelPath = targetRelDir
      ? `${targetRelDir}/${targetFileName}`
      : targetFileName;

    // Self-file check: already finalized on disk at the exact target path
    const sourceNorm = normalizeOsPathForCompare(refFile.sourcePath);
    const matchingFinalized =
      dirState.finalizedByNameLower.get(targetFileName.toLowerCase()) ??
      dirState.finalizedByNameLower.get(refFile.name.toLowerCase());
    const expectedAbs = computeExpectedFinalizedAbsPath(
      projectedWorkspace,
      targetRelPath
    );
    const expectedRawAbs = refFile.wasZeroPadded
      ? computeExpectedFinalizedAbsPath(
          projectedWorkspace,
          targetRelDir ? `${targetRelDir}/${refFile.name}` : refFile.name
        )
      : null;
    const matchesFinalizedSelf =
      (matchingFinalized?.absPath &&
        normalizeOsPathForCompare(matchingFinalized.absPath) === sourceNorm) ||
      (matchingFinalized && expectedAbs !== null && expectedAbs === sourceNorm) ||
      (matchingFinalized && expectedRawAbs !== null && expectedRawAbs === sourceNorm);

    if (matchesFinalizedSelf) {
      alreadyFinalizedSkipCount += 1;
      continue;
    }

    const targetLower = targetFileName.toLowerCase();
    let relPathCollisionName: string | undefined;
    let seqCollision: number | undefined;

    if (matchingFinalized) {
      relPathCollisionName = matchingFinalized.name;
    } else {
      const matchingDraft = dirState.draftByNameLower.get(targetLower);
      if (matchingDraft) {
        relPathCollisionName = baseNameOf(matchingDraft.relPath);
      } else if (dirState.occupiedLower.has(targetLower)) {
        relPathCollisionName = targetFileName;
      }
    }

    if (refFile.seq > 0 && dirState.seqSet.has(refFile.seq)) {
      seqCollision = refFile.seq;
    }

    if (relPathCollisionName || seqCollision !== undefined) {
      const conflictId = `file-conflict:${refFile.id}`;
      fileConflicts.push({
        conflictId,
        file: refFile,
        targetNodeId,
        targetRelDir,
        targetRelPath,
        reason:
          relPathCollisionName && seqCollision !== undefined
            ? 'both'
            : relPathCollisionName
              ? 'relpath-collision'
              : 'seq-collision',
        existingCollidingName: relPathCollisionName,
        existingSeq: seqCollision,
        defaultResolution: defaultFileRes,
        resolution: chosenFileResolutions[conflictId] ?? null,
      });
    } else {
      dirState.occupiedLower.add(targetLower);
      if (refFile.seq > 0) {
        dirState.seqSet.add(refFile.seq);
      }
    }
  }

  const unresolvedConflictCount =
    classConflicts.filter((c) => c.resolution === null).length +
    fileConflicts.filter((f) => f.resolution === null).length;

  return {
    detection,
    targetParentId,
    attachInferredSchema,
    treePreview,
    classConflicts,
    fileConflicts,
    separatorMismatch,
    unresolvedConflictCount,
    alreadyFinalizedSkipCount,
  };
}

/**
 * Applies user resolutions to an `ImportMergePlan` purely, returning updated
 * `WorkspaceConfig`, `VirtualDraftState`, deduplicated `addedDeckFiles`,
 * `appliedSummary`, and `postIssues`.
 */
export function applyImportMergePlan(
  plan: ImportMergePlan,
  resolutions: ImportMergeResolutions,
  workspace: WorkspaceConfig,
  virtualDraft: VirtualDraftState,
  finalizedEntriesByDir: FinalizedEntriesByDir = {},
  existingDeckPaths: Iterable<string> = []
): ApplyImportMergeResult {
  const { detection } = plan;
  const postIssues: ImportIssue[] = [];

  const effectiveSepResolution: SeparatorMismatchResolution =
    resolutions.separatorResolution ??
    plan.separatorMismatch?.resolution ??
    'convert';

  let workingWorkspace: WorkspaceConfig = workspace;
  let workingDraft: VirtualDraftState = virtualDraft;

  if (
    plan.separatorMismatch &&
    effectiveSepResolution === 'switch-workspace' &&
    workspace.codeSeparator !== plan.separatorMismatch.importedSeparator
  ) {
    workingWorkspace = {
      ...workspace,
      codeSeparator: plan.separatorMismatch.importedSeparator,
    };
  }

  // Resolve class conflicts using passed resolutions -> plan choice -> plan default
  const effectiveClassResolutions: Record<string, ClassConflictResolution> = {};
  for (const c of plan.classConflicts) {
    effectiveClassResolutions[c.conflictId] =
      resolutions.classResolutions?.[c.conflictId] ??
      c.resolution ??
      c.defaultResolution;
  }

  const {
    nextWorkspace,
    importedToWorkspaceNodeId,
    demotedImportedNodeIds,
    stats: classStats,
    attachedSchemaId,
  } = mergeImportedSubtreeIntoWorkspace(
    workingWorkspace,
    detection,
    plan.targetParentId,
    plan.attachInferredSchema,
    effectiveClassResolutions,
    'reindex'
  );

  // Always reconcile existing draft folders/files against the merged workspace
  // (handles switch-workspace, 'replace' class renames, and schema changes without stranding draft files)
  workingDraft = syncDraftWithMergedWorkspace(
    workspace,
    nextWorkspace,
    workingDraft,
    finalizedEntriesByDir
  );

  // Resolve file conflict resolutions map
  const effectiveFileResolutions = new Map<string, FileConflictResolution>();
  for (const fc of plan.fileConflicts) {
    effectiveFileResolutions.set(
      fc.file.id,
      resolutions.fileResolutions?.[fc.conflictId] ??
        fc.resolution ??
        fc.defaultResolution
    );
  }

  // Single O(C) tree folder index pass
  const treeFolderEntries = buildTreeFolderIndex(nextWorkspace);
  const entryByNodeId = new Map(treeFolderEntries.map((e) => [e.node.id, e]));

  // Populate nextDraft.dirs and nextDraft.syncedClassDirs for all classes
  const nextDirsSet = new Map<string, string>();
  for (const dir of workingDraft.dirs) {
    const clean = normalizeRel(dir);
    if (clean) nextDirsSet.set(clean.toLowerCase(), clean);
  }
  const nextSyncedClassDirs: Record<string, string> = {
    ...workingDraft.syncedClassDirs,
  };

  for (const entry of treeFolderEntries) {
    const rel = normalizeRel(entry.relDir);
    if (!rel) continue;
    nextSyncedClassDirs[entry.node.id] = rel;
    const parts = rel.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.toLowerCase();
      if (!nextDirsSet.has(key)) nextDirsSet.set(key, prefix);
    }
  }

  const nextDirs = [...nextDirsSet.values()].sort((a, b) => {
    const depthDiff = a.split('/').length - b.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return compareNames(a, b);
  });

  const virtualFilesByDir = buildVirtualFilesByDirMap(workingDraft);
  const finalizedByDir = buildFinalizedByDirMap(finalizedEntriesByDir);

  const fileBlocksByNodeId = new Map<string, SchemaBlock[]>();
  const schemaByNodeId = new Map<string, SchemaTemplate | null>();
  const dirStateByKey = new Map<string, DirCollisionIndex>();

  const getDirState = (
    targetNodeId: string,
    dirKey: string,
    entryCode: string,
    nodePath: ClassNode[]
  ): DirCollisionIndex => {
    let dirState = dirStateByKey.get(dirKey);
    if (dirState) return dirState;
    let fileBlocks = fileBlocksByNodeId.get(targetNodeId);
    if (!fileBlocks) {
      fileBlocks = resolveEffectiveFileBlocks(nextWorkspace, nodePath).blocks;
      fileBlocksByNodeId.set(targetNodeId, fileBlocks);
    }
    dirState = buildDirCollisionIndex(
      finalizedByDir.get(dirKey) ?? [],
      virtualFilesByDir.get(dirKey) ?? [],
      entryCode,
      fileBlocks,
      nextWorkspace.codeSeparator
    );
    dirStateByKey.set(dirKey, dirState);
    return dirState;
  };

  const newDraftFiles: VirtualDraftFile[] = [];
  const rawDeckCandidates: ImportedDeckFile[] = [];

  let stagedFileCount = 0;
  let resequencedFileCount = 0;
  let skippedAlreadyFinalizedCount = 0;
  let skippedConflictFileCount = 0;

  const shouldForceSepConvert =
    plan.separatorMismatch !== null && effectiveSepResolution === 'convert';

  interface DeferredResequenceItem {
    refFile: DetectedReferencedFile;
    targetNodeId: string;
    entry: NonNullable<ReturnType<typeof entryByNodeId.get>>;
    targetRelDir: string;
    dirKey: string;
  }
  const deferredResequenceItems: DeferredResequenceItem[] = [];

  // Pass 1: Stage non-conflicting files first (locking their sequences/names) and defer colliding resequences
  for (const refFile of detection.referencedFiles) {
    if (demotedImportedNodeIds.has(refFile.nodeId)) {
      rawDeckCandidates.push({
        id: nextUniqueRuntimeId('import-deck'),
        sourcePath: refFile.sourcePath,
        originalName: refFile.stem,
        ext: refFile.ext,
        targetNodeId: '',
        sizeBytes: refFile.sizeBytes,
        mtimeMs: refFile.mtimeMs,
        importReason: 'demoted-by-user',
      });
      continue;
    }

    const targetNodeId = importedToWorkspaceNodeId.get(refFile.nodeId);
    if (!targetNodeId) continue;
    const entry = entryByNodeId.get(targetNodeId);
    if (!entry) continue;

    const targetRelDir = normalizeRel(entry.relDir);
    const dirKey = targetRelDir.toLowerCase();
    const dirState = getDirState(targetNodeId, dirKey, entry.code, entry.nodePath);

    const baseTargetFileName = resolveTargetFileName(
      refFile,
      entry.code,
      nextWorkspace.codeSeparator,
      shouldForceSepConvert
    );
    const baseTargetRelPath = targetRelDir
      ? `${targetRelDir}/${baseTargetFileName}`
      : baseTargetFileName;

    // Skip files already finalized at the exact target path on disk
    const sourceNorm = normalizeOsPathForCompare(refFile.sourcePath);
    const matchingFinalized =
      dirState.finalizedByNameLower.get(baseTargetFileName.toLowerCase()) ??
      dirState.finalizedByNameLower.get(refFile.name.toLowerCase());
    const expectedAbs = computeExpectedFinalizedAbsPath(
      nextWorkspace,
      baseTargetRelPath
    );
    const expectedRawAbs = refFile.wasZeroPadded
      ? computeExpectedFinalizedAbsPath(
          nextWorkspace,
          targetRelDir ? `${targetRelDir}/${refFile.name}` : refFile.name
        )
      : null;
    if (
      (matchingFinalized?.absPath &&
        normalizeOsPathForCompare(matchingFinalized.absPath) === sourceNorm) ||
      (matchingFinalized && expectedAbs !== null && expectedAbs === sourceNorm) ||
      (matchingFinalized && expectedRawAbs !== null && expectedRawAbs === sourceNorm)
    ) {
      skippedAlreadyFinalizedCount += 1;
      continue;
    }

    const hasNameCollision = dirState.occupiedLower.has(
      baseTargetFileName.toLowerCase()
    );
    const hasSeqCollision = refFile.seq > 0 && dirState.seqSet.has(refFile.seq);
    const explicitRes = effectiveFileResolutions.get(refFile.id);
    const isCollision = hasNameCollision || hasSeqCollision || explicitRes !== undefined;

    if (isCollision) {
      const resolution = explicitRes ?? 'resequence';
      if (resolution === 'skip') {
        skippedConflictFileCount += 1;
        postIssues.push({
          path: refFile.sourcePath,
          reason: 'skipped-conflict',
        });
        continue;
      }
      if (resolution === 'to-deck') {
        rawDeckCandidates.push({
          id: nextUniqueRuntimeId('import-deck'),
          sourcePath: refFile.sourcePath,
          originalName: refFile.stem,
          ext: refFile.ext,
          targetNodeId,
          sizeBytes: refFile.sizeBytes,
          mtimeMs: refFile.mtimeMs,
          importReason: refFile.isBorderline ? 'unindexed-name' : 'misplaced',
          suggestedNodeCode: entry.code,
          suggestedNodeName: entry.node.name,
        });
        continue;
      }
      deferredResequenceItems.push({
        refFile,
        targetNodeId,
        entry,
        targetRelDir,
        dirKey,
      });
      continue;
    }

    dirState.occupiedLower.add(baseTargetFileName.toLowerCase());
    if (refFile.seq > 0) {
      dirState.seqSet.add(refFile.seq);
      if (refFile.seq > dirState.maxSeq) {
        dirState.maxSeq = refFile.seq;
      }
    }

    const finalRelPath = targetRelDir
      ? `${targetRelDir}/${baseTargetFileName}`
      : baseTargetFileName;

    newDraftFiles.push({
      id: nextUniqueRuntimeId('import-draft'),
      relPath: finalRelPath,
      sourcePath: refFile.sourcePath,
      targetNodeId,
      originalName: refFile.origStem,
      ext: refFile.ext,
      sizeBytes: refFile.sizeBytes,
      mtimeMs: refFile.mtimeMs,
      manuallyEdited: true,
    });
    stagedFileCount += 1;
  }

  // Pass 2: Resequence deferred colliding files after all non-conflicting files claimed their seqs
  for (const item of deferredResequenceItems) {
    const { refFile, targetNodeId, entry, targetRelDir, dirKey } = item;
    const dirState = getDirState(targetNodeId, dirKey, entry.code, entry.nodePath);
    const nextSeq = dirState.maxSeq + 1;

    let schema = schemaByNodeId.get(targetNodeId);
    if (schema === undefined) {
      schema = getSchemaForNodePath(nextWorkspace, entry.nodePath);
      schemaByNodeId.set(targetNodeId, schema);
    }

    const origForRender = refFile.origStem;
    const rendered = schema
      ? renderFileNameFromSchema(
          schema,
          entry.nodePath,
          nextSeq,
          {
            originalName: origForRender,
            ext: refFile.ext,
            mtimeMs: refFile.mtimeMs,
          },
          nextWorkspace.codeSeparator
        )
      : formatFileName(nextWorkspace.defaultFilePattern, {
          code: entry.code,
          className: entry.node.name,
          seq: nextSeq,
          defaultPadding: entry.node.seqPadding,
          orig: origForRender,
          mtimeMs: refFile.mtimeMs,
          ext: refFile.ext,
        });

    const finalName = createUniqueDraftFileName(rendered, dirState.occupiedLower);
    dirState.occupiedLower.add(finalName.toLowerCase());
    dirState.seqSet.add(nextSeq);
    dirState.maxSeq = nextSeq;
    resequencedFileCount += 1;

    const finalRelPath = targetRelDir ? `${targetRelDir}/${finalName}` : finalName;
    newDraftFiles.push({
      id: nextUniqueRuntimeId('import-draft'),
      relPath: finalRelPath,
      sourcePath: refFile.sourcePath,
      targetNodeId,
      originalName: origForRender,
      ext: refFile.ext,
      sizeBytes: refFile.sizeBytes,
      mtimeMs: refFile.mtimeMs,
      manuallyEdited: true,
    });
    stagedFileCount += 1;
  }

  // Convert detection.deckFiles into deck candidates (remapping suggestedNodeId to workspace nodeId)
  for (const df of detection.deckFiles) {
    let mappedTargetId = '';
    let mappedCode: string | undefined;
    let mappedName: string | undefined;
    if (df.suggestedNodeId && !demotedImportedNodeIds.has(df.suggestedNodeId)) {
      const wsId = importedToWorkspaceNodeId.get(df.suggestedNodeId);
      if (wsId) {
        mappedTargetId = wsId;
        const entry = entryByNodeId.get(wsId);
        if (entry) {
          mappedCode = entry.code;
          mappedName = entry.node.name;
        } else {
          mappedCode = df.suggestedNodeCode;
          mappedName = df.suggestedNodeName;
        }
      }
    }

    rawDeckCandidates.push({
      id: nextUniqueRuntimeId('import-deck'),
      sourcePath: df.sourcePath,
      originalName: df.stem,
      ext: df.ext,
      targetNodeId: mappedTargetId,
      sizeBytes: df.sizeBytes,
      mtimeMs: df.mtimeMs,
      importReason: df.reason,
      suggestedNodeCode: mappedCode,
      suggestedNodeName: mappedName,
    });
  }

  // Deduplicate addedDeckFiles against existingDeckPaths, newly staged draft files, and within batch
  const seenDeckPaths = new Set<string>();
  for (const p of existingDeckPaths) {
    const norm = normalizeOsPathForCompare(p);
    if (norm) seenDeckPaths.add(norm);
  }
  for (const df of newDraftFiles) {
    const norm = normalizeOsPathForCompare(df.sourcePath);
    if (norm) seenDeckPaths.add(norm);
  }

  const addedDeckFiles: ImportedDeckFile[] = [];
  let duplicateDeckFileCount = 0;

  for (const candidate of rawDeckCandidates) {
    const norm = normalizeOsPathForCompare(candidate.sourcePath);
    if (norm && seenDeckPaths.has(norm)) {
      duplicateDeckFileCount += 1;
      postIssues.push({
        path: candidate.sourcePath,
        reason: 'duplicate-in-deck',
      });
      continue;
    }
    if (norm) seenDeckPaths.add(norm);
    addedDeckFiles.push(candidate);
  }

  const nextDraft: VirtualDraftState = {
    syncedClassDirs: nextSyncedClassDirs,
    dirs: nextDirs,
    files: [...workingDraft.files, ...newDraftFiles],
    ...(workingDraft.deckFiles !== undefined
      ? { deckFiles: workingDraft.deckFiles }
      : {}),
  };

  return {
    nextWorkspace,
    nextDraft,
    addedDeckFiles,
    appliedSummary: {
      addedClassCount: classStats.addedClassCount,
      mergedClassCount: classStats.mergedClassCount,
      reindexedClassCount: classStats.reindexedClassCount,
      demotedClassCount: classStats.demotedClassCount,
      stagedFileCount,
      resequencedFileCount,
      skippedAlreadyFinalizedCount,
      skippedConflictFileCount,
      addedDeckFileCount: addedDeckFiles.length,
      duplicateDeckFileCount,
      attachedSchemaId,
      effectiveCodeSeparator: nextWorkspace.codeSeparator,
    },
    postIssues,
  };
}
