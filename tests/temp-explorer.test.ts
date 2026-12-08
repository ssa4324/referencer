import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { undoTransactionBatch } from '../electron/fs-executor';
import {
  getFinalBaseDir,
  getMetaDir,
  loadDraftState,
  loadRecentWorkspaces,
  loadWorkspace,
  recordRecentWorkspace,
  removeRecentWorkspace,
  saveDraftState,
  saveWorkspace,
  WorkspaceRootMissingError,
} from '../electron/store';
import {
  collectFinalizedSubtree,
  finalizeVirtualDraftToBase,
  findDuplicateDraftFiles,
  generateWorkspaceIndexContent,
  listFinalizedDirectory,
  readExplorerItemPreview,
  resolvePreviewWorkerPath,
} from '../electron/temp-explorer';
import { addClassNode, createDefaultWorkspace, moveClassNode } from '../src/core/hierarchy';
import type { StagedFile } from '../src/core/types';
import {
  buildFinalizePayload,
  buildMergedExplorerListing,
  createEmptyVirtualDraft,
  findNodeIdByFolderRel,
  stageFilesIntoCustomVirtualDir,
  stageFilesIntoVirtualDraft,
  syncVirtualDraftWithTree,
  virtualCopyItems,
  virtualCreateFolder,
  virtualDeleteItems,
  virtualMoveItems,
  virtualRenameItem,
} from '../src/core/virtualDraft';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('virtual draft explorer & Base Folder workflow', () => {
  it('handles virtual staging, rename, move, copy/duplicate-source, delete, finalize & undo with zero temp folder writes', async () => {
    const rootDir = await makeTempDir('referencer-root-');
    const inboxDir = await makeTempDir('referencer-inbox-');

    // Create an unrelated folder in rootDir that must NEVER show up in Base Folder explorer
    await fs.mkdir(path.join(rootDir, 'Unrelated_Outside_Folder'), { recursive: true });

    const src1 = path.join(inboxDir, 'alpha.txt');
    const src2 = path.join(inboxDir, 'beta.txt');
    await fs.writeFile(src1, 'alpha-content');
    await fs.writeFile(src2, 'beta-content');

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'My_Base';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'GroupOne',
      schemaId: 'schema-default',
      fieldValues: { name: 'GroupOne' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c2',
      index: 2,
      name: 'GroupTwo',
      schemaId: 'schema-default',
      fieldValues: { name: 'GroupTwo' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    await saveWorkspace(ws);

    let draft = syncVirtualDraftWithTree(createEmptyVirtualDraft(), ws);

    const rootFinalized = await listFinalizedDirectory(ws, '');
    const rootListing = buildMergedExplorerListing(draft, 'My_Base', '', rootFinalized);
    expect(rootListing.entries.map((e) => e.name)).toEqual([
      '1. GroupOne',
      '2. GroupTwo',
    ]);
    expect(rootListing.entries.every((e) => e.isDir && e.origin === 'draft')).toBe(true);

    // Stage files virtually into GroupOne (no temp directory created!)
    const staged: StagedFile[] = [
      {
        id: 'f1',
        sourcePath: src1,
        originalName: 'alpha',
        ext: '.txt',
        targetNodeId: 'c1',
        sizeBytes: 13,
        mtimeMs: Date.now(),
      },
      {
        id: 'f2',
        sourcePath: src2,
        originalName: 'beta',
        ext: '.txt',
        targetNodeId: 'c1',
        sizeBytes: 12,
        mtimeMs: Date.now(),
      },
    ];

    const stageRes = stageFilesIntoVirtualDraft(draft, ws, staged, 'c1');
    draft = stageRes.nextState;
    expect(stageRes.stagedCount).toBe(2);

    // Confirm zero .referencer/temp directory was created
    await expect(fs.access(path.join(getMetaDir(rootDir), 'temp'))).rejects.toThrow();

    // Rename file 1 inside virtual explorer
    draft = virtualRenameItem(
      draft,
      '1. GroupOne/1.1_alpha.txt',
      '1.1_alpha_renamed.txt'
    ).nextState;

    // Create subfolder in GroupTwo & move file 2 into it
    const createdFolder = virtualCreateFolder(draft, '2. GroupTwo', 'Sub');
    expect(createdFolder.createdRel).toBe('2. GroupTwo/Sub');
    draft = virtualMoveItems(
      createdFolder.nextState,
      ['1. GroupOne/1.2_beta.txt'],
      '2. GroupTwo/Sub'
    );

    // Copy & paste renamed file into GroupTwo (once kept, plus a second copy later deleted)
    draft = virtualCopyItems(
      draft,
      [
        {
          relPath: '1. GroupOne/1.1_alpha_renamed.txt',
          origin: 'draft',
          isDir: false,
        },
      ],
      '2. GroupTwo'
    );
    draft = virtualCopyItems(
      draft,
      [
        {
          relPath: '1. GroupOne/1.1_alpha_renamed.txt',
          origin: 'draft',
          isDir: false,
        },
      ],
      '2. GroupTwo'
    );

    const g2Listing = buildMergedExplorerListing(draft, 'My_Base', '2. GroupTwo', []);
    expect(g2Listing.entries.map((e) => e.name)).toEqual([
      'Sub',
      '1.1_alpha_renamed (2).txt',
      '1.1_alpha_renamed.txt',
    ]);
    draft = virtualDeleteItems(draft, ['2. GroupTwo/1.1_alpha_renamed (2).txt']);

    // Guard path traversal on finalized directory reader
    await expect(listFinalizedDirectory(ws, '../Outside')).rejects.toThrow();

    // Finalize virtual draft in move mode (handles duplicate source safely: copy first, move last!)
    const finalRes = await finalizeVirtualDraftToBase(
      ws,
      'move',
      buildFinalizePayload(draft)
    );
    expect(finalRes.skipped).toEqual([]);
    const batch = finalRes.batch!;
    expect(batch.mode).toBe('move');

    const finalBase = getFinalBaseDir(rootDir, 'My_Base');
    expect(
      await fs.readFile(path.join(finalBase, '1. GroupOne', '1.1_alpha_renamed.txt'), 'utf-8')
    ).toBe('alpha-content');
    expect(
      await fs.readFile(path.join(finalBase, '2. GroupTwo', '1.1_alpha_renamed.txt'), 'utf-8')
    ).toBe('alpha-content');
    expect(
      await fs.readFile(
        path.join(finalBase, '2. GroupTwo', 'Sub', '1.2_beta.txt'),
        'utf-8'
      )
    ).toBe('beta-content');

    // Originals removed on move Finalize
    await expect(fs.access(src1)).rejects.toThrow();
    await expect(fs.access(src2)).rejects.toThrow();

    // Undo Finalize restores originals cleanly
    await undoTransactionBatch(rootDir, batch.id);
    expect(await fs.readFile(src1, 'utf-8')).toBe('alpha-content');
    expect(await fs.readFile(src2, 'utf-8')).toBe('beta-content');
    await expect(fs.access(finalBase)).rejects.toThrow();
  });

  it('updates virtual folders and filenames synchronously when schema or class changes without duplicates', async () => {
    const rootDir = await makeTempDir('referencer-sync-root-');
    const inboxDir = await makeTempDir('referencer-sync-inbox-');
    const src = path.join(inboxDir, 'report.txt');

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Base';
    ws.schemas[0].folderLevels[0].blocks = [
      { id: 'n', kind: 'number' },
      { id: 'f', kind: 'field', key: 'name', label: 'Name' },
    ];
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    let draft = syncVirtualDraftWithTree(createEmptyVirtualDraft(), ws);
    draft = stageFilesIntoVirtualDraft(
      draft,
      ws,
      [
        {
          id: 'f1',
          sourcePath: src,
          originalName: 'report',
          ext: '.txt',
          targetNodeId: 'c1',
          sizeBytes: 11,
          mtimeMs: Date.now(),
        },
      ],
      'c1'
    ).nextState;

    // Edit schema: add space in Level 1 folder ("1 Bank") and change file separator to " - "
    ws.schemas[0].folderLevels[0].blocks = [
      { id: 'n', kind: 'number' },
      { id: 's', kind: 'text', value: ' ' },
      { id: 'f', kind: 'field', key: 'name', label: 'Name' },
    ];
    ws.schemas[0].fileBlocks = [
      { id: 'df1', kind: 'number', padding: 1 },
      { id: 'df2', kind: 'text', value: ' - ' },
      { id: 'df3', kind: 'orig' },
    ];

    draft = syncVirtualDraftWithTree(draft, ws);

    const rootListing = buildMergedExplorerListing(draft, 'Base', '', []);
    expect(rootListing.entries.map((e) => e.name)).toEqual(['1 Bank']);

    const bankListing = buildMergedExplorerListing(draft, 'Base', '1 Bank', []);
    expect(bankListing.entries.map((e) => e.name)).toEqual(['1.1 - report.txt']);
  });

  it('supports preview reading, duplicate SHA-256 warnings, skipped-file report, custom dir drop & index export', async () => {
    const rootDir = await makeTempDir('referencer-extras-root-');
    const inboxDir = await makeTempDir('referencer-extras-inbox-');

    const srcA = path.join(inboxDir, 'dup_a.txt');
    const srcB = path.join(inboxDir, 'dup_b.txt');
    const srcMissing = path.join(inboxDir, 'vanished.txt');
    await fs.writeFile(srcA, 'identical-payload-123');
    await fs.writeFile(srcB, 'identical-payload-123');
    const statA = await fs.stat(srcA);

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    expect(findNodeIdByFolderRel(ws, '1. Bank')).toBe('c1');
    expect(findNodeIdByFolderRel(ws, 'Custom/Unknown')).toBeNull();

    let draft = syncVirtualDraftWithTree(createEmptyVirtualDraft(), ws);
    draft = stageFilesIntoVirtualDraft(
      draft,
      ws,
      [
        {
          id: 'f1',
          sourcePath: srcA,
          originalName: 'dup_a',
          ext: '.txt',
          targetNodeId: 'c1',
          sizeBytes: statA.size,
          mtimeMs: statA.mtimeMs,
        },
        {
          id: 'f2',
          sourcePath: srcB,
          originalName: 'dup_b',
          ext: '.txt',
          targetNodeId: 'c1',
          sizeBytes: statA.size,
          mtimeMs: statA.mtimeMs,
        },
      ],
      'c1'
    ).nextState;

    draft = stageFilesIntoCustomVirtualDir(
      draft,
      [
        {
          id: 'f3',
          sourcePath: srcMissing,
          originalName: 'vanished',
          ext: '.txt',
          targetNodeId: '',
          sizeBytes: 10,
          mtimeMs: Date.now(),
        },
      ],
      'CustomNotes'
    ).nextState;

    // 1. Quick preview on draft text file
    const preview = await readExplorerItemPreview(
      ws,
      '1. Bank/1.1_dup_a.txt',
      'draft',
      srcA
    );
    expect(preview).toEqual({
      kind: 'text',
      text: 'identical-payload-123',
      truncated: false,
    });

    // 2. Duplicate SHA-256 detection across draft files
    const dups = await findDuplicateDraftFiles(ws, draft.files);
    expect(dups['1. bank/1.1_dup_a.txt']).toContain('1. Bank/1.2_dup_b.txt');
    expect(dups['1. bank/1.2_dup_b.txt']).toContain('1. Bank/1.1_dup_a.txt');

    // 3. Export CSV & Markdown index before finalize
    const csvExport = await generateWorkspaceIndexContent(ws, draft, 'csv');
    expect(csvExport.fileCount).toBe(3);
    expect(csvExport.content).toContain('1.1_dup_a.txt');
    const mdExport = await generateWorkspaceIndexContent(ws, draft, 'markdown');
    expect(mdExport.content).toContain('| Draft | CustomNotes | vanished.txt |');

    // 4. Finalize reports missing source in skipped while completing healthy transfers
    const progressEvents: number[] = [];
    const finalRes = await finalizeVirtualDraftToBase(
      ws,
      'copy',
      buildFinalizePayload(draft),
      (p) => progressEvents.push(p.processed)
    );
    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(finalRes.batch?.items.length).toBe(2);
    expect(finalRes.skipped).toHaveLength(1);
    expect(finalRes.skipped[0].relPath).toBe('CustomNotes/vanished.txt');
  });

  it('previews Excel (.xlsx), Word (.docx), and PowerPoint (.pptx) corporate files', async () => {
    const rootDir = await makeTempDir('referencer-office-root-');
    const inboxDir = await makeTempDir('referencer-office-inbox-');
    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';

    // 1. Excel (.xlsx)
    const wb = XLSX.utils.book_new();
    const sheet1 = XLSX.utils.aoa_to_sheet([
      ['Month', 'Revenue'],
      ['Jan', 1500],
      ['Feb', 2400],
    ]);
    XLSX.utils.book_append_sheet(wb, sheet1, 'Summary');
    const xlsxPath = path.join(inboxDir, 'financials.xlsx');
    await fs.writeFile(xlsxPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));

    const xlsxPreview = await readExplorerItemPreview(ws, 'financials.xlsx', 'draft', xlsxPath);
    expect(xlsxPreview.kind).toBe('excel');
    if (xlsxPreview.kind === 'excel') {
      expect(xlsxPreview.sheets[0].name).toBe('Summary');
      expect(xlsxPreview.sheets[0].rows[0]).toEqual(['Month', 'Revenue']);
      expect(xlsxPreview.sheets[0].rows[1]).toEqual(['Jan', '1500']);
    }

    // 2. Word (.docx)
    const docxZip = new JSZip();
    docxZip.file(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
       <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
         <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
         <Default Extension="xml" ContentType="application/xml"/>
         <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
       </Types>`
    );
    docxZip.file(
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
       <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
         <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
       </Relationships>`
    );
    docxZip.file(
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
       <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
         <w:body>
           <w:p><w:r><w:t>Corporate Audit Engagement Memo</w:t></w:r></w:p>
         </w:body>
       </w:document>`
    );
    const docxPath = path.join(inboxDir, 'memo.docx');
    await fs.writeFile(docxPath, await docxZip.generateAsync({ type: 'nodebuffer' }));

    const docxPreview = await readExplorerItemPreview(ws, 'memo.docx', 'draft', docxPath);
    expect(docxPreview.kind).toBe('word');
    if (docxPreview.kind === 'word') {
      expect(docxPreview.html).toContain('Corporate Audit Engagement Memo');
    }

    // 3. PowerPoint (.pptx)
    const pptZip = new JSZip();
    pptZip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
         <p:cSld><p:spTree>
           <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Q4 Deck</a:t></a:r></a:p></p:txBody></p:sp>
           <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Revenue grew 25%</a:t></a:r></a:p></p:txBody></p:sp>
         </p:spTree></p:cSld>
       </p:sld>`
    );
    pptZip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
         <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
       </Relationships>`
    );
    pptZip.file(
      'ppt/notesSlides/notesSlide1.xml',
      `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
         <a:p><a:r><a:t>Present to board</a:t></a:r></a:p>
       </p:notes>`
    );
    const pptxPath = path.join(inboxDir, 'deck.pptx');
    await fs.writeFile(pptxPath, await pptZip.generateAsync({ type: 'nodebuffer' }));

    const pptxPreview = await readExplorerItemPreview(ws, 'deck.pptx', 'draft', pptxPath);
    expect(pptxPreview.kind).toBe('pptx');
    if (pptxPreview.kind === 'pptx') {
      expect(pptxPreview.slides[0].title).toBe('Q4 Deck');
      expect(pptxPreview.slides[0].paragraphs).toEqual(['Revenue grew 25%']);
      expect(pptxPreview.slides[0].notes).toBe('Present to board');
    }

    // 4. Legacy .doc reports helpful fallback reason
    const legacyDoc = path.join(inboxDir, 'old.doc');
    await fs.writeFile(legacyDoc, 'legacy');
    const legacyPreview = await readExplorerItemPreview(ws, 'old.doc', 'draft', legacyDoc);
    expect(legacyPreview.kind).toBe('unsupported');
  });

  it('swaps sibling classes in syncVirtualDraftWithTree without clobbering, preserves hybrid finalized files on copy, and allows dot-prefixed filenames', async () => {
    const rootDir = await makeTempDir('referencer-audit-root-');
    const inboxDir = await makeTempDir('referencer-audit-inbox-');
    const dotFile = path.join(inboxDir, '..notes.txt');
    const sampleA = path.join(inboxDir, 'alpha.txt');
    const sampleB = path.join(inboxDir, 'beta.txt');
    await fs.writeFile(dotFile, 'dot-prefixed-content');
    await fs.writeFile(sampleA, 'alpha');
    await fs.writeFile(sampleB, 'beta');

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'One',
      schemaId: 'schema-default',
      fieldValues: { name: 'One' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c2',
      index: 2,
      name: 'Two',
      schemaId: 'schema-default',
      fieldValues: { name: 'Two' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Stage one file per sibling class, then swap class Two before One
    let draft = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'fa',
          sourcePath: sampleA,
          originalName: 'alpha',
          ext: '.txt',
          targetNodeId: 'c1',
          sizeBytes: 5,
          mtimeMs: Date.now(),
        },
      ],
      'c1'
    ).nextState;
    draft = stageFilesIntoVirtualDraft(
      draft,
      ws,
      [
        {
          id: 'fb',
          sourcePath: sampleB,
          originalName: 'beta',
          ext: '.txt',
          targetNodeId: 'c2',
          sizeBytes: 4,
          mtimeMs: Date.now(),
        },
      ],
      'c2'
    ).nextState;

    // Populate syncedClassDirs as the workspace does on node creation, then swap c2 before c1
    draft = syncVirtualDraftWithTree(draft, ws);
    ws.tree = moveClassNode(ws.tree, 'c2', null, { placement: 'before', targetSiblingId: 'c1' });
    const syncedAfterSwap = syncVirtualDraftWithTree(draft, ws);
    expect(syncedAfterSwap.files.map((f) => f.relPath).sort()).toEqual([
      '1. Two/1.1_beta.txt',
      '2. One/2.1_alpha.txt',
    ]);

    // Hybrid folder copy preserves finalized disk files alongside draft files
    await finalizeVirtualDraftToBase(ws, 'copy', buildFinalizePayload(syncedAfterSwap));
    const subtree = await collectFinalizedSubtree(ws, '1. Two');
    const copiedDraft = virtualCopyItems(
      syncVirtualDraftWithTree(createEmptyVirtualDraft(), ws),
      [
        {
          relPath: '1. Two',
          origin: 'draft',
          isDir: true,
          finalizedSubtree: subtree,
        },
      ],
      '',
      [],
      () => 'copy-id'
    );
    expect(copiedDraft.files.map((f) => f.relPath)).toEqual([
      '1. Two (2)/1.1_beta.txt',
    ]);

    // Filenames starting with `..` inside Base Folder stay readable via scoped preview
    const stagedDot = stageFilesIntoCustomVirtualDir(
      createEmptyVirtualDraft(),
      [
        {
          id: 'fdot',
          sourcePath: dotFile,
          originalName: '..notes',
          ext: '.txt',
          targetNodeId: '',
          sizeBytes: 20,
          mtimeMs: Date.now(),
        },
      ],
      ''
    ).nextState;
    await finalizeVirtualDraftToBase(ws, 'copy', buildFinalizePayload(stagedDot));
    const dotPreview = await readExplorerItemPreview(ws, '..notes.txt', 'finalized');
    expect(dotPreview).toEqual({
      kind: 'text',
      text: 'dot-prefixed-content',
      truncated: false,
    });
  });

  it('preserves File Deck items across finalize and returns custom preview URLs for PDFs', async () => {
    const rootDir = await makeTempDir('referencer-deck-root-');
    const inboxDir = await makeTempDir('referencer-deck-inbox-');
    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Organized_Vault';
    await saveWorkspace(ws);

    const draftSrc = path.join(inboxDir, 'queued_doc.txt');
    const deckPdf = path.join(inboxDir, 'statement.pdf');
    await fs.writeFile(draftSrc, 'queued-content');
    await fs.writeFile(deckPdf, '%PDF-1.4\n%%EOF');

    const persistedDeck: StagedFile[] = [
      {
        id: 'deck-1',
        sourcePath: deckPdf,
        originalName: 'statement',
        ext: '.pdf',
        targetNodeId: '',
        sizeBytes: 14,
        mtimeMs: Date.now(),
      },
    ];

    const stagedDraft = stageFilesIntoCustomVirtualDir(
      createEmptyVirtualDraft(),
      [
        {
          id: 'f-draft',
          sourcePath: draftSrc,
          originalName: 'queued_doc',
          ext: '.txt',
          targetNodeId: '',
          sizeBytes: 14,
          mtimeMs: Date.now(),
        },
      ],
      ''
    ).nextState;

    await saveDraftState(rootDir, { ...stagedDraft, deckFiles: persistedDeck });
    await finalizeVirtualDraftToBase(ws, 'copy', buildFinalizePayload(stagedDraft));

    const reloaded = await loadDraftState(rootDir);
    expect(reloaded.files).toEqual([]);
    expect(reloaded.deckFiles).toEqual(persistedDeck);

    const pdfWithToken = await readExplorerItemPreview(
      ws,
      'statement.pdf',
      'draft',
      deckPdf,
      (abs) => `referencer-preview://pdf/${path.basename(abs)}`
    );
    expect(pdfWithToken).toEqual({
      kind: 'pdf',
      previewUrl: 'referencer-preview://pdf/statement.pdf',
    });

    const pdfFallback = await readExplorerItemPreview(ws, 'statement.pdf', 'draft', deckPdf);
    expect(pdfFallback.kind).toBe('pdf');
    if (pdfFallback.kind === 'pdf') {
      expect(pdfFallback.dataUrl).toMatch(/^data:application\/pdf;base64,/);
    }

    // Virtual rename stripping extension still reads real file extension from disk
    const renamedPdfPreview = await readExplorerItemPreview(
      ws,
      'statement',
      'draft',
      deckPdf,
      (abs) => `referencer-preview://pdf/${path.basename(abs)}`
    );
    expect(renamedPdfPreview).toEqual({
      kind: 'pdf',
      previewUrl: 'referencer-preview://pdf/statement.pdf',
    });

    const sampleImg = path.join(inboxDir, 'receipt.png');
    await fs.writeFile(sampleImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const imgStream = await readExplorerItemPreview(
      ws,
      'receipt.png',
      'draft',
      sampleImg,
      undefined,
      'focused',
      (abs) => `referencer-preview://media/${path.basename(abs)}`
    );
    expect(imgStream).toEqual({
      kind: 'image',
      mimeType: 'image/png',
      previewUrl: 'referencer-preview://media/receipt.png',
    });

    const imgFallback = await readExplorerItemPreview(ws, 'receipt.png', 'draft', sampleImg);
    expect(imgFallback.kind).toBe('image');
    if (imgFallback.kind === 'image') {
      expect(imgFallback.dataUrl).toMatch(/^data:image\/png;base64,/);
    }

    // Malformed partial draft-state.json hydrates safely instead of crashing
    const draftJsonPath = path.join(getMetaDir(rootDir), 'draft-state.json');
    await fs.writeFile(draftJsonPath, '{}', 'utf-8');
    const hydrated = await loadDraftState(rootDir);
    expect(hydrated).toEqual({ syncedClassDirs: {}, dirs: [], files: [] });
  });

  it('preserves dotted folder names on duplicate, avoids collisions when classes share targetRelDir, and protects hybrid/synced folders', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      customFolderBlocks: [{ id: 'f-static', kind: 'text', value: 'SharedFolder' }],
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c2',
      index: 2,
      name: 'BankTwo',
      schemaId: 'schema-default',
      customFolderBlocks: [{ id: 'f-static-2', kind: 'text', value: 'SharedFolder' }],
      fieldValues: { name: 'BankTwo' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Duplicate dotted folder becomes "1. Bank (2)" instead of "1 (2). Bank"
    let draft = virtualCreateFolder(createEmptyVirtualDraft(), '', '1. Bank').nextState;
    draft = virtualCreateFolder(draft, '', '1. Bank').nextState;
    expect(draft.dirs).toEqual(['1. Bank', '1. Bank (2)']);

    // Overlapping finalized folder keeps origin: 'finalized' in merged listing
    const synced = syncVirtualDraftWithTree(createEmptyVirtualDraft(), ws);
    const merged = buildMergedExplorerListing(synced, 'Base', '', [
      {
        name: 'SharedFolder',
        relPath: 'SharedFolder',
        absPath: 'L:\\Vault\\Base\\SharedFolder',
        isDir: true,
        sizeBytes: 0,
        mtimeMs: 1,
        origin: 'finalized',
      },
    ]);
    expect(merged.entries[0].origin).toBe('finalized');

    // Direct rename/move of a Tree-managed synced class folder is blocked
    expect(() => virtualRenameItem(synced, 'SharedFolder', 'Other')).toThrow(/Tree View/i);
    expect(() => virtualMoveItems(synced, ['SharedFolder'], 'Sub')).toThrow(/Tree View/i);

    // Two classes mapping to the same folder path must not collide in syncVirtualDraftWithTree
    const s1 = stageFilesIntoVirtualDraft(
      synced,
      ws,
      [
        {
          id: 'sf1',
          sourcePath: 'L:\\In\\doc.pdf',
          originalName: 'doc',
          ext: '.pdf',
          targetNodeId: 'c1',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'c1'
    ).nextState;
    const s2 = stageFilesIntoVirtualDraft(
      s1,
      ws,
      [
        {
          id: 'sf2',
          sourcePath: 'L:\\In\\doc2.pdf',
          originalName: 'doc',
          ext: '.pdf',
          targetNodeId: 'c2',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'c2'
    ).nextState;
    const resynced = syncVirtualDraftWithTree(s2, ws);
    const paths = resynced.files.map((f) => f.relPath);
    expect(new Set(paths).size).toBe(2);
  });

  it('resolves unpacked preview worker inside ASAR builds and rejects missing workspace roots without recreating folders', async () => {
    const asarDir = path.join('C:', 'Apps', 'Referencer', 'resources', 'app.asar', 'dist-electron');
    const expectedUnpacked = path.join(
      'C:',
      'Apps',
      'Referencer',
      'resources',
      'app.asar.unpacked',
      'dist-electron',
      'preview-worker.cjs'
    );
    const resolved = resolvePreviewWorkerPath(asarDir, (p) => p === expectedUnpacked);
    expect(resolved).toBe(expectedUnpacked);

    const tempBase = await makeTempDir('referencer-missing-ws-');
    const missingRoot = path.join(tempBase, 'DeletedFolder');
    const recentsFile = path.join(tempBase, 'recent-workspaces.json');
    await recordRecentWorkspace(recentsFile, missingRoot);
    expect((await loadRecentWorkspaces(recentsFile)).map((r) => r.rootPath)).toEqual([
      missingRoot,
    ]);

    await expect(loadWorkspace(missingRoot)).rejects.toBeInstanceOf(
      WorkspaceRootMissingError
    );
    await expect(fs.access(missingRoot)).rejects.toThrow();

    const pruned = await removeRecentWorkspace(recentsFile, missingRoot);
    expect(pruned).toEqual([]);
  });
});
