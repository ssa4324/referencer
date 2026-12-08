import { describe, expect, it } from 'vitest';
import { migrateWorkspaceSchemas } from '../electron/store';
import {
  addClassNode,
  createDefaultWorkspace,
  findNodePath,
  resolveNodeFolderSegments,
  updateClassNode,
} from '../src/core/hierarchy';
import {
  createDefaultSchemas,
  getSchemaForNodePath,
  renderFolderNameFromSchema,
  renderSchemaPreviewTree,
  resolveEffectiveFileBlocks,
  resolveEffectiveFolderBlocks,
} from '../src/core/schema';
import type { SchemaTemplate, StagedFile } from '../src/core/types';
import {
  baseNameOf,
  createEmptyVirtualDraft,
  stageFilesIntoVirtualDraft,
  syncVirtualDraftWithTree,
} from '../src/core/virtualDraft';

function makeCustomThreeLevelSchema(): SchemaTemplate {
  return {
    id: 'custom-3',
    name: 'Project Schema',
    folderLevels: [
      {
        id: 'l1',
        levelName: 'Group',
        blocks: [
          { id: 'b1', kind: 'number' },
          { id: 'b2', kind: 'text', value: '. ' },
          { id: 'b3', kind: 'field', key: 'name', label: 'Group Name' },
        ],
        sampleValues: { name: 'Projects' },
      },
      {
        id: 'l2',
        levelName: 'Client',
        blocks: [
          { id: 'b4', kind: 'number' },
          { id: 'b5', kind: 'text', value: '-' },
          { id: 'b6', kind: 'field', key: 'client', label: 'Client Name' },
          { id: 'b7', kind: 'text', value: '-' },
          { id: 'b8', kind: 'field', key: 'year', label: 'Year' },
        ],
        sampleValues: { client: 'Alpha', year: '2026' },
      },
      {
        id: 'l3',
        levelName: 'Section',
        blocks: [
          { id: 'b9', kind: 'number' },
          { id: 'b10', kind: 'text', value: ' (' },
          { id: 'b11', kind: 'field', key: 'section', label: 'Section' },
          { id: 'b12', kind: 'text', value: ')' },
        ],
        sampleValues: { section: 'Records' },
      },
    ],
    fileBlocks: [
      { id: 'fb1', kind: 'number' },
      { id: 'fb2', kind: 'text', value: '-' },
      {
        id: 'fb3',
        kind: 'ancestor_field',
        levelIndex: 1,
        fieldKey: 'client',
        label: 'Client Name',
      },
      { id: 'fb4', kind: 'text', value: '-' },
      { id: 'fb5', kind: 'orig' },
    ],
    fileSampleValues: {},
  };
}

describe('subfolder schema engine', () => {
  it('initializes a single minimal Default Schema without domain presets', () => {
    const schemas = createDefaultSchemas();
    expect(schemas).toHaveLength(1);
    expect(schemas[0].name).toBe('Default Schema');

    const preview = renderSchemaPreviewTree(schemas[0]);
    expect(preview.folders.map((f) => f.folderName)).toEqual([
      '1. Category',
      '1.1 Subfolder',
    ]);
    expect(preview.sampleFileName).toBe('1.1.1_example_file.txt');
  });

  it('renders custom user-defined schemas with custom fields and ancestor values', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    const customSchema = makeCustomThreeLevelSchema();
    ws.schemas = [...ws.schemas, customSchema];

    ws.tree = addClassNode(ws.tree, null, {
      id: 'root',
      index: 1,
      name: 'Projects',
      schemaId: customSchema.id,
      fieldValues: { name: 'Projects' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'root', {
      id: 'c1',
      index: 1,
      name: 'Alpha',
      fieldValues: { client: 'Alpha', year: '2026' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'c1', {
      id: 's1',
      index: 1,
      name: 'Records',
      fieldValues: { section: 'Records' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    expect(resolveNodeFolderSegments(ws, 's1')).toEqual([
      '1. Projects',
      '1.1-Alpha-2026',
      '1.1.1 (Records)',
    ]);

    const staged: StagedFile[] = [
      {
        id: 'f1',
        sourcePath: 'C:\\Inbox\\doc_a.txt',
        originalName: 'doc_a',
        ext: '.txt',
        targetNodeId: 's1',
        sizeBytes: 120,
        mtimeMs: Date.now(),
      },
    ];

    const { nextState } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      staged,
      's1'
    );

    expect(baseNameOf(nextState.files[0].relPath)).toBe('1.1.1.1-Alpha-doc_a.txt');
  });

  it('collapses legacy Number + Seq file blocks into a single smart Number block on migration', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.schemas = [
      {
        id: 'custom-legacy',
        name: 'My Schema',
        folderLevels: ws.schemas[0].folderLevels,
        fileBlocks: [
          { id: 'n1', kind: 'number' },
          { id: 't1', kind: 'text', value: '.' },
          { id: 's1', kind: 'seq', padding: 2 },
          { id: 't2', kind: 'text', value: '_' },
          { id: 'o1', kind: 'orig' },
        ],
        fileSampleValues: {},
      },
    ];
    ws.defaultSchemaId = 'custom-legacy';

    const { workspace: migrated, changed } = migrateWorkspaceSchemas(ws);
    expect(changed).toBe(true);
    const custom = migrated.schemas.find((s) => s.id === 'custom-legacy')!;
    expect(custom.fileBlocks).toEqual([
      { id: 'n1', kind: 'number', padding: 2 },
      { id: 't2', kind: 'text', value: '_' },
      { id: 'o1', kind: 'orig' },
    ]);
  });

  it('allows dropping files at shallow levels using the same schema file format', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'cat',
      index: 2,
      name: 'Docs',
      schemaId: 'schema-default',
      fieldValues: { name: 'Docs' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const staged: StagedFile[] = [
      {
        id: 'f1',
        sourcePath: 'C:\\Inbox\\notes.pdf',
        originalName: 'notes',
        ext: '.pdf',
        targetNodeId: 'cat',
        sizeBytes: 100,
        mtimeMs: Date.now(),
      },
    ];

    const { nextState, targetRelDir } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      staged,
      'cat'
    );

    expect(targetRelDir).toBe('2. Docs');
    expect(baseNameOf(nextState.files[0].relPath)).toBe('2.1_notes.pdf');
  });

  it('skips dangling separator when file references an ancestor deeper than drop level', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.schemas[0].fileBlocks = [
      { id: 'n', kind: 'number', padding: 1 },
      { id: 's1', kind: 'text', value: '-' },
      { id: 'a', kind: 'ancestor_field', levelIndex: 2, label: 'Level 3' },
      { id: 's2', kind: 'text', value: '-' },
      { id: 'o', kind: 'orig' },
    ];
    ws.tree = addClassNode(ws.tree, null, {
      id: 'cat',
      index: 1,
      name: 'Docs',
      schemaId: 'schema-default',
      fieldValues: { name: 'Docs' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const { nextState } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'f1',
          sourcePath: 'C:\\Inbox\\notes.pdf',
          originalName: 'notes',
          ext: '.pdf',
          targetNodeId: 'cat',
          sizeBytes: 100,
          mtimeMs: Date.now(),
        },
      ],
      'cat'
    );

    expect(baseNameOf(nextState.files[0].relPath)).toBe('1.1-notes.pdf');
  });

  it('migrates previously saved Bank/Audit starter schemas to Default Schema cleanly', () => {
    const ws = createDefaultWorkspace('L:\\OldVault');
    ws.schemas = [
      { id: 'schema-bank', name: 'Bank Statements', folderLevels: [], fileBlocks: [], fileSampleValues: {} },
      { id: 'schema-audit', name: 'Audit Clients', folderLevels: [], fileBlocks: [], fileSampleValues: {} },
      { id: 'custom-1', name: 'My Custom Schema', folderLevels: [], fileBlocks: [], fileSampleValues: {} },
    ];
    ws.defaultSchemaId = 'schema-bank';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-bank',
      fieldValues: { name: 'GSTR' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const { workspace: migrated, changed } = migrateWorkspaceSchemas(ws);
    expect(changed).toBe(true);
    expect(migrated.schemas.map((s) => s.id)).toEqual(['schema-default', 'custom-1']);
    expect(migrated.defaultSchemaId).toBe('schema-default');
    expect(migrated.tree[0].schemaId).toBe('schema-default');
  });

  it('supports class-specific & subclass folder/file inheritance overrides without affecting siblings', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc',
      index: 2,
      name: 'HDFC',
      fieldValues: { name: 'HDFC' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-default',
      fieldValues: { name: 'GSTR' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Override File Format at Bank level -> SBI & HDFC inherit, GSTR stays on Preset
    ws.tree = updateClassNode(ws.tree, 'bank', {
      customFileBlocks: [
        { id: 'bf1', kind: 'number', padding: 1 },
        { id: 'bf2', kind: 'text', value: '-BANK-' },
        { id: 'bf3', kind: 'orig' },
      ],
    });
    // Override Folder & File specifically on SBI subclass -> HDFC stays inherited from Bank
    ws.tree = updateClassNode(ws.tree, 'sbi', {
      customFolderBlocks: [
        { id: 'sf1', kind: 'number' },
        { id: 'sf2', kind: 'text', value: ' [' },
        { id: 'sf3', kind: 'field', key: 'name', label: 'Name' },
        { id: 'sf4', kind: 'text', value: ']' },
      ],
      customFileBlocks: [
        { id: 'sf5', kind: 'number', padding: 1 },
        { id: 'sf6', kind: 'text', value: '-SBI-' },
        { id: 'sf7', kind: 'orig' },
      ],
    });

    expect(resolveNodeFolderSegments(ws, 'sbi')).toEqual(['1. Bank', '1.1 [SBI]']);
    expect(resolveNodeFolderSegments(ws, 'hdfc')).toEqual(['1. Bank', '1.2 HDFC']);
    expect(resolveNodeFolderSegments(ws, 'gstr')).toEqual(['2. GSTR']);

    const sbiPath = findNodePath(ws.tree, 'sbi')!;
    const hdfcPath = findNodePath(ws.tree, 'hdfc')!;
    const gstrPath = findNodePath(ws.tree, 'gstr')!;

    expect(resolveEffectiveFolderBlocks(ws, sbiPath, 1).source).toBe('custom');
    expect(resolveEffectiveFolderBlocks(ws, hdfcPath, 1).source).toBe('preset');
    expect(resolveEffectiveFileBlocks(ws, sbiPath).source).toBe('custom');
    expect(resolveEffectiveFileBlocks(ws, hdfcPath).source).toBe('inherited-custom');
    expect(resolveEffectiveFileBlocks(ws, hdfcPath).ownerNode?.id).toBe('bank');
    expect(resolveEffectiveFileBlocks(ws, gstrPath).source).toBe('preset');

    const draftSbi = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'f1',
          sourcePath: 'C:\\Inbox\\stmt.pdf',
          originalName: 'stmt',
          ext: '.pdf',
          targetNodeId: 'sbi',
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'sbi'
    ).nextState;
    expect(draftSbi.files[0].relPath).toBe('1. Bank/1.1 [SBI]/1.1.1-SBI-stmt.pdf');

    const draftHdfc = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'f2',
          sourcePath: 'C:\\Inbox\\stmt.pdf',
          originalName: 'stmt',
          ext: '.pdf',
          targetNodeId: 'hdfc',
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'hdfc'
    ).nextState;
    expect(draftHdfc.files[0].relPath).toBe('1. Bank/1.2 HDFC/1.2.1-BANK-stmt.pdf');

    const draftGstr = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'f3',
          sourcePath: 'C:\\Inbox\\ret.json',
          originalName: 'ret',
          ext: '.json',
          targetNodeId: 'gstr',
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'gstr'
    ).nextState;
    expect(draftGstr.files[0].relPath).toBe('2. GSTR/2.1_ret.json');
  });

  it('applies multiple file-level Prompt block values across a batch of staged files', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'inv',
      index: 3,
      name: 'Invoices',
      schemaId: 'schema-default',
      customFileBlocks: [
        { id: 'n1', kind: 'number', padding: 1 },
        { id: 't1', kind: 'text', value: '-' },
        { id: 'p1', kind: 'field', key: 'year', label: 'Year' },
        { id: 't2', kind: 'text', value: '-' },
        { id: 'p2', kind: 'field', key: 'vendor', label: 'Vendor' },
        { id: 't3', kind: 'text', value: '_' },
        { id: 'o1', kind: 'orig' },
      ],
      fieldValues: { name: 'Invoices' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const batchFields = { year: 'FY26', vendor: 'Acme' };
    const draft = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'b1',
          sourcePath: 'C:\\Inbox\\inv_jan.pdf',
          originalName: 'inv_jan',
          ext: '.pdf',
          targetNodeId: 'inv',
          fieldValues: batchFields,
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
        {
          id: 'b2',
          sourcePath: 'C:\\Inbox\\inv_feb.pdf',
          originalName: 'inv_feb',
          ext: '.pdf',
          targetNodeId: 'inv',
          fieldValues: batchFields,
          sizeBytes: 12,
          mtimeMs: Date.now(),
        },
      ],
      'inv'
    ).nextState;

    expect(draft.files.map((f) => baseNameOf(f.relPath))).toEqual([
      '3.1-FY26-Acme_inv_jan.pdf',
      '3.2-FY26-Acme_inv_feb.pdf',
    ]);
  });

  it('collapses separators across multiple blank prompts, respects blank secondary ancestor fields, and lets child schemaId override ancestor custom blocks', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    const customSchema = makeCustomThreeLevelSchema();
    ws.schemas = [...ws.schemas, customSchema];

    ws.tree = addClassNode(ws.tree, null, {
      id: 'parent',
      index: 1,
      name: 'Alpha',
      schemaId: 'schema-default',
      customFileBlocks: [
        { id: 'pn', kind: 'number', padding: 1 },
        { id: 'pt1', kind: 'text', value: '-' },
        { id: 'pf1', kind: 'field', key: 'a', label: 'A' },
        { id: 'pt2', kind: 'text', value: '-' },
        { id: 'pf2', kind: 'field', key: 'b', label: 'B' },
        { id: 'pt3', kind: 'text', value: '_' },
        { id: 'po', kind: 'orig' },
      ],
      fieldValues: { name: 'Alpha', client: 'Alpha' }, // secondary `year` intentionally blank
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    ws.tree = addClassNode(ws.tree, 'parent', {
      id: 'child-override',
      index: 1,
      name: 'Sub',
      schemaId: customSchema.id,
      customFileBlocks: null,
      fieldValues: { name: 'Sub', client: 'Alpha', year: '' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Blank optional prompts `a` and `b` keep a single separator between number and orig
    const parentStaged = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'pfile',
          sourcePath: 'C:\\Inbox\\orig.pdf',
          originalName: 'orig',
          ext: '.pdf',
          targetNodeId: 'parent',
          fieldValues: {},
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'parent'
    ).nextState;
    expect(baseNameOf(parentStaged.files[0].relPath)).toBe('1.1_orig.pdf');

    // Explicit schemaId on child supersedes ancestor's customFileBlocks
    const childPath = findNodePath(ws.tree, 'child-override')!;
    const resolved = resolveEffectiveFileBlocks(ws, childPath);
    expect(resolved.source).toBe('preset');
    expect(resolved.schema?.id).toBe(customSchema.id);

    // Explicitly requested secondary ancestor field (`year`) stays blank instead of repeating ancestor name
    ws.tree = updateClassNode(ws.tree, 'child-override', {
      customFileBlocks: [
        { id: 'c1', kind: 'number', padding: 1 },
        { id: 'c2', kind: 'text', value: '-' },
        { id: 'c3', kind: 'ancestor_field', levelIndex: 0, fieldKey: 'year', label: 'Year' },
        { id: 'c4', kind: 'text', value: '_' },
        { id: 'c5', kind: 'orig' },
      ],
    });
    const childStaged = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'cfile',
          sourcePath: 'C:\\Inbox\\doc.pdf',
          originalName: 'doc',
          ext: '.pdf',
          targetNodeId: 'child-override',
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'child-override'
    ).nextState;
    expect(baseNameOf(childStaged.files[0].relPath)).toBe('1.1.1_doc.pdf');
  });

  it('prevents child directories from inflating parent seq, handles deleted schemaId, and protects constructor lookup', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    const customSchema: SchemaTemplate = {
      id: 'schema-custom',
      name: 'Custom',
      folderLevels: [
        {
          id: 'l0',
          levelName: 'Cat',
          blocks: [{ id: 'b1', kind: 'field', key: 'name', label: 'Name' }],
          sampleValues: {},
        },
      ],
      fileBlocks: [
        { id: 'f1', kind: 'number', padding: 1 },
        { id: 'f2', kind: 'text', value: '' },
        { id: 'f3', kind: 'text', value: '_' },
        { id: 'f4', kind: 'orig' },
      ],
      fileSampleValues: {},
    };
    ws.schemas = [...ws.schemas, customSchema];

    ws.tree = addClassNode(ws.tree, null, {
      id: 'parent',
      index: 1,
      name: 'constructor',
      schemaId: 'schema-custom',
      fieldValues: { name: 'constructor' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'parent', {
      id: 'child1',
      index: 1,
      name: 'SBI',
      schemaId: 'schema-deleted',
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'parent', {
      id: 'child2',
      index: 2,
      name: 'HDFC',
      fieldValues: { name: 'HDFC' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Stale deleted schemaId on child inherits ancestor's valid schema
    const cPath = findNodePath(ws.tree, 'child1')!;
    expect(getSchemaForNodePath(ws, cPath)?.id).toBe('schema-custom');

    // Empty nodePath never crashes renderFolderNameFromSchema
    expect(renderFolderNameFromSchema(customSchema, [], 0, '.')).toBe('class');

    // Blank sample fileStem in schema preview falls back instead of emitting `.txt`
    const blankPreview = renderSchemaPreviewTree({
      id: 'blank',
      name: 'Blank',
      folderLevels: customSchema.folderLevels,
      fileBlocks: [{ id: 'fld', kind: 'field', key: 'note', label: 'Note' }],
      fileSampleValues: {},
    });
    expect(blankPreview.sampleFileName).toBe('1.1.txt');

    // Child dirs (`1.1 SBI`, `1.2 HDFC`) do not inflate parent file seq (`1.3`) and `constructor` lookup succeeds
    const initialDraft = {
      ...createEmptyVirtualDraft(),
      deckFiles: [
        {
          id: 'keep-deck',
          sourcePath: 'C:\\Inbox\\keep.pdf',
          originalName: 'keep',
          ext: '.pdf',
          targetNodeId: '',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
    };
    const synced = syncVirtualDraftWithTree(initialDraft, ws, {});
    expect(synced.deckFiles).toHaveLength(1);

    const stagedParent = stageFilesIntoVirtualDraft(
      synced,
      ws,
      [
        {
          id: 'pdoc',
          sourcePath: 'C:\\Inbox\\stmt.pdf',
          originalName: 'stmt',
          ext: '.pdf',
          targetNodeId: 'parent',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'parent'
    ).nextState;

    expect(stagedParent.files[0].relPath).toBe('constructor/1.1_stmt.pdf');
    expect(stagedParent.deckFiles).toHaveLength(1);

    // Resync after staging preserves sequence without colliding on `constructor` key
    const resynced = syncVirtualDraftWithTree(stagedParent, ws, {});
    expect(resynced.files[0].relPath).toBe('constructor/1.1_stmt.pdf');
  });
});
