export type OperationMode = 'move' | 'copy';

export type OrigFormatMode =
  | 'raw'
  | 'smart'
  | 'title'
  | 'sentence'
  | 'lower'
  | 'upper';

export type OrigSeparatorMode = 'preserve' | 'space' | 'dash' | 'underscore';

export type PeriodFormatStyle =
  | 'dash'
  | 'apostrophe'
  | 'spaced-fy'
  | 'compact';

export type OrigPeriodStyle = 'preserve' | PeriodFormatStyle;

export type SchemaBlock =
  | { id: string; kind: 'number'; padding?: number }
  | { id: string; kind: 'text'; value: string }
  | { id: string; kind: 'field'; key: string; label: string }
  | {
      id: string;
      kind: 'ancestor_field';
      levelIndex: number;
      fieldKey?: string;
      label: string;
    }
  | { id: string; kind: 'seq'; padding: number }
  | {
      id: string;
      kind: 'orig';
      format?: OrigFormatMode;
      separator?: OrigSeparatorMode;
      periodStyle?: OrigPeriodStyle;
    }
  | { id: string; kind: 'period'; style?: PeriodFormatStyle }
  | { id: string; kind: 'date' };

export interface SchemaFolderLevel {
  id: string;
  /** Human role name for this level (e.g., "Category", "Subcategory", "Item") */
  levelName: string;
  /** Ordered visual blocks that format folder names at this level */
  blocks: SchemaBlock[];
  /** Sample values per field key used for live preview in the Schema Builder */
  sampleValues: Record<string, string>;
}

export interface SchemaTemplate {
  id: string;
  name: string;
  folderLevels: SchemaFolderLevel[];
  fileBlocks: SchemaBlock[];
  fileSampleValues: Record<string, string>;
}

export interface ClassAutoMatchRule {
  /** Case-insensitive separator-flexible keywords matched against filename/extension */
  keywords: string[];
  /** 'any' = match at least one keyword; 'all' = require every keyword */
  matchMode: 'any' | 'all';
  /** Optional lowercase extensions including leading dot (e.g. ".pdf"); empty = any */
  extensions: string[];
  /** Optional keywords that disqualify this class when matched in filename */
  excludeKeywords?: string[];
}

export interface ClassNode {
  id: string;
  parentId: string | null;
  /** Local segment number at this level (e.g., 1, 2, 3 -> "1.2.3") */
  index: number;
  /** Primary display name (e.g., "Category", "Group", "Item") */
  name: string;
  /** Schema preset ID attached to this class branch (inherited by descendants unless overridden) */
  schemaId?: string | null;
  /** Optional custom folder blocks overriding the inherited preset at this specific class */
  customFolderBlocks?: SchemaBlock[] | null;
  /** Optional custom file naming blocks at this class (inherited by descendants unless overridden) */
  customFileBlocks?: SchemaBlock[] | null;
  /** Optional Smart Auto-Routing rules matching deck files to this class */
  autoMatch?: ClassAutoMatchRule | null;
  /** Values for custom input fields defined on this folder's schema level */
  fieldValues?: Record<string, string>;
  /** Legacy fallback pattern overrides (kept for backward compatibility) */
  folderPattern: string | null;
  filePattern: string | null;
  seqPadding: number;
  children: ClassNode[];
}

export interface SmartNameConfig {
  /** Include parent folder context on repeated/subtype leaves (e.g. `HDFC-Statements`) */
  includeParent?: boolean;
  /** Include descriptive tokens extracted from filenames (e.g. `B2B`, `842`, `Signed`) */
  includeDetails?: boolean;
  /** Include detected date/period suffix (`May26`, `FY26-27`) */
  includePeriod?: boolean;
  /** Drop broad umbrella words (`Bank`, `Finance`, `Tax`) when specific details exist */
  pruneUmbrellaWords?: boolean;
  /** Soft max character budget for `[orig]`; excess details trim right-to-left (0 = unlimited) */
  maxLength?: number;
  /** Maximum extra filename detail tokens kept (0..4) */
  maxDetails?: number;
  /** Custom tokens/words to omit from all Smart Names in this workspace */
  excludeWords?: string[];
  /** Join separator between Smart Name segments (`'-'`, `'_'`, `' '`) */
  separator?: string;
}

export interface BaseFolderProfileSummary {
  id: string;
  baseFolderName?: string;
}

export interface WorkspaceConfig {
  version: 1;
  rootPath: string;
  baseFolderName?: string;
  activeBaseId?: string;
  baseProfiles?: BaseFolderProfileSummary[];
  defaultFolderPattern: string;
  defaultFilePattern: string;
  codeSeparator: string;
  schemas: SchemaTemplate[];
  defaultSchemaId: string;
  smartNameConfig?: SmartNameConfig;
  tree: ClassNode[];
}

export interface VirtualDraftFile {
  id: string;
  /** Relative POSIX path inside Base Folder (e.g. "1. Bank/1.1. SBI/1.1.1 - stmt.pdf") */
  relPath: string;
  /** Original OS file path (or finalized file path when copied inside File Explorer) */
  sourcePath: string;
  targetNodeId?: string;
  originalName: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
  fieldValues?: Record<string, string>;
  customTag?: string;
  manuallyEdited?: boolean;
}

export interface VirtualDraftState {
  syncedClassDirs: Record<string, string>;
  dirs: string[];
  files: VirtualDraftFile[];
  deckFiles?: StagedFile[];
}

export interface VirtualFinalizePayload {
  dirs: string[];
  files: Array<{
    relPath: string;
    sourcePath: string;
  }>;
}

export interface ExplorerEntry {
  name: string;
  relPath: string;
  absPath: string;
  isDir: boolean;
  sizeBytes: number;
  mtimeMs: number;
  origin: 'draft' | 'finalized';
}

export interface ExplorerListing {
  currentRelDir: string;
  baseFolderName: string;
  draftFileCount: number;
  entries: ExplorerEntry[];
}

export interface StagedFile {
  id: string;
  sourcePath: string;
  /** Stem without extension */
  originalName: string;
  /** Extension including leading dot (e.g., ".pdf"), or "" */
  ext: string;
  targetNodeId: string;
  customTag?: string;
  /** Values for custom input fields defined on the target schema's file level */
  fieldValues?: Record<string, string>;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ExecutedItem {
  sourcePath: string;
  targetPath: string;
  mode: OperationMode;
}

export interface TransactionBatch {
  id: string;
  timestampIso: string;
  mode: OperationMode;
  summary: string;
  /** Newly created directories in creation order (shallowest -> deepest) */
  createdDirs: string[];
  items: ExecutedItem[];
  reverted: boolean;
  revertedAtIso?: string;
}

export interface ExcelPreviewSheet {
  name: string;
  rows: string[][];
  totalRows: number;
  totalCols: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
}

export interface PptxPreviewSlide {
  slideNumber: number;
  title: string;
  paragraphs: string[];
  tables: string[][][];
  notes: string;
  images: string[];
}

export type PreviewDetailMode = 'focused' | 'full';

export type ExplorerPreviewResult =
  | { kind: 'image'; mimeType: string; dataUrl?: string; previewUrl?: string }
  | { kind: 'pdf'; dataUrl?: string; previewUrl?: string }
  | { kind: 'text'; text: string; truncated: boolean }
  | {
      kind: 'excel';
      sheets: ExcelPreviewSheet[];
      totalSheets?: number;
      truncatedSheets?: boolean;
    }
  | { kind: 'word'; html: string; warnings: string[]; truncated?: boolean }
  | { kind: 'pptx'; slides: PptxPreviewSlide[]; totalSlides: number; truncated: boolean }
  | { kind: 'unsupported'; ext: string; sizeBytes: number; reason: string };

export interface FinalizeProgress {
  processed: number;
  total: number;
  currentFile: string;
}

export interface FinalizeSkippedItem {
  relPath: string;
  sourcePath: string;
  reason: string;
}

export interface FinalizeResult {
  batch: TransactionBatch | null;
  skipped: FinalizeSkippedItem[];
}

export type IndexExportFormat = 'csv' | 'markdown';
