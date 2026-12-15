import { describe, expect, it } from 'vitest';
import { addClassNode, createDefaultWorkspace } from '../src/core/hierarchy';
import {
  buildSuggestedFileStem,
  computeDeckRouteSuggestions,
  formatAutoMatchSummary,
  matchesAutoKeyword,
  parseExtensionsInput,
  parseKeywordsInput,
  reorderStagedFiles,
  stepStagedFileOrder,
  stripNodeIndexPrefixFromOrig,
} from '../src/core/routing';
import {
  createEmptyVirtualDraft,
  extractDraftFilesToDeck,
  previewStagedRouteTargets,
  stageFilesIntoVirtualDraft,
} from '../src/core/virtualDraft';
import type { StagedFile } from '../src/core/types';

function makeStaged(id: string, originalName: string, ext: string): StagedFile {
  return {
    id,
    sourcePath: `C:\\Inbox\\${originalName}${ext}`,
    originalName,
    ext,
    targetNodeId: '',
    sizeBytes: 100,
    mtimeMs: 1_700_000_000_000,
  };
}

describe('smart auto-routing & deck reordering', () => {
  it('normalizes comma/space-separated keywords and extensions', () => {
    expect(parseKeywordsInput('sbi, SBI, neft\nstatement')).toEqual([
      'sbi',
      'neft',
      'statement',
    ]);
    expect(parseExtensionsInput('pdf, *.CSV, xlsx')).toEqual([
      '.pdf',
      '.csv',
      '.xlsx',
    ]);
    expect(
      formatAutoMatchSummary({
        keywords: ['sbi', 'stmt'],
        matchMode: 'all',
        extensions: ['.pdf'],
      })
    ).toBe('sbi + stmt (.pdf)');
  });

  it('routes files deterministically by any/all keywords, extensions, and specificity', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      autoMatch: {
        keywords: ['statement'],
        matchMode: 'any',
        extensions: [],
      },
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      autoMatch: {
        keywords: ['sbi', 'statement'],
        matchMode: 'all',
        extensions: ['.pdf'],
      },
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-default',
      autoMatch: {
        keywords: [],
        matchMode: 'any',
        extensions: ['.json'],
      },
      fieldValues: { name: 'GSTR' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files = [
      makeStaged('f1', 'SBI_apr_statement', '.pdf'),
      makeStaged('f2', 'hdfc_statement', '.pdf'),
      makeStaged('f3', 'gstr1_return', '.json'),
      makeStaged('f4', 'random_notes', '.txt'),
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(suggestions.f1.nodeId).toBe('sbi');
    expect(suggestions.f1.code).toBe('1.1');
    // Fails `all` on SBI (`sbi` missing), falls back cleanly to parent `Bank` (`statement`)
    expect(suggestions.f2.nodeId).toBe('bank');
    expect(suggestions.f2.code).toBe('1');
    // Extension-only rule matches `.json`
    expect(suggestions.f3.nodeId).toBe('gstr');
    expect(suggestions.f4).toBeUndefined();
  });

  it('reorders File Deck items cleanly via drag-drop and single-step moves', () => {
    const f1 = makeStaged('1', 'jan', '.pdf');
    const f2 = makeStaged('2', 'feb', '.pdf');
    const f3 = makeStaged('3', 'mar', '.pdf');
    const list = [f1, f2, f3];

    expect(reorderStagedFiles(list, '3', '1').map((f) => f.id)).toEqual(['3', '1', '2']);
    expect(stepStagedFileOrder(list, '2', -1).map((f) => f.id)).toEqual(['2', '1', '3']);
    expect(stepStagedFileOrder(list, '1', -1).map((f) => f.id)).toEqual(['1', '2', '3']);
    expect(stepStagedFileOrder(list, '3', 1).map((f) => f.id)).toEqual(['1', '2', '3']);
  });

  it('supports separator-flexible keywords, digit boundaries, and excludeKeywords', () => {
    expect(matchesAutoKeyword('gstr1_filing_apr26.json', 'gstr-1')).toBe(true);
    expect(matchesAutoKeyword('gstr_1_apr26.pdf', 'gstr-1')).toBe(true);
    expect(matchesAutoKeyword('gstr-1-report.pdf', 'gstr1')).toBe(true);
    expect(matchesAutoKeyword('gstr10_annual_fy25.pdf', 'gstr-1')).toBe(false);
    expect(matchesAutoKeyword('gstr10_annual_fy25.pdf', 'gstr1')).toBe(false);
    expect(matchesAutoKeyword('tds_126q_misc.pdf', '26q')).toBe(false);

    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gst-general',
      index: 1,
      name: 'GST General',
      schemaId: 'schema-default',
      autoMatch: {
        keywords: ['gst', 'return'],
        excludeKeywords: ['gstr-1', 'gstr-3b'],
        matchMode: 'any',
        extensions: [],
      },
      fieldValues: { name: 'GST General' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gst-general', {
      id: 'gstr-1',
      index: 1,
      name: 'GSTR-1',
      autoMatch: {
        keywords: ['gstr-1'],
        matchMode: 'any',
        extensions: ['.pdf'],
      },
      fieldValues: { name: 'GSTR-1' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files = [
      makeStaged('f1', 'GSTR1_Monthly_Return_Apr26', '.pdf'),
      makeStaged('f2', 'GSTR10_Annual_FY25', '.pdf'),
      makeStaged('f3', 'GST_Annual_Return_FY25', '.pdf'),
    ];
    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    // Parent disqualified by excludeKeywords; separator-normalized `gstr-1` catches `GSTR1`
    expect(suggestions.f1.nodeId).toBe('gstr-1');
    // `gstr-1` does NOT falsely match `GSTR10`; routes to GST General (`gst` + `return`)
    expect(suggestions.f2.nodeId).toBe('gst-general');
    // General GST return routes cleanly to parent
    expect(suggestions.f3.nodeId).toBe('gst-general');

    expect(
      formatAutoMatchSummary({
        keywords: ['gst', 'return'],
        excludeKeywords: ['gstr-1'],
        matchMode: 'any',
        extensions: ['.pdf'],
      })
    ).toBe('gst, return !gstr-1 (.pdf)');
  });

  it('handles Unicode NFC/NFD normalization, digit-to-digit separators, and rejects separator-only keywords', () => {
    expect(matchesAutoKeyword('cafe\u0301_report.pdf', 'caf\u00e9')).toBe(true);
    expect(matchesAutoKeyword('caf_\u00e9_report.pdf', 'caf\u00e9')).toBe(false);
    expect(matchesAutoKeyword('12_invoice.pdf', '1-2')).toBe(false);
    expect(matchesAutoKeyword('1-2_invoice.pdf', '1-2')).toBe(true);
    expect(matchesAutoKeyword('gstr12_annual.pdf', 'gstr-1-2')).toBe(false);
    expect(matchesAutoKeyword('abc.pdf', '.')).toBe(false);
    expect(matchesAutoKeyword('csv_notes.txt', '.csv')).toBe(false);
    expect(matchesAutoKeyword('data.csv', '.csv')).toBe(true);
  });

  it('suggests target folders for incorrectly indexed files (e.g. 4-1.3) and fixes schema output without duplicating index', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.schemas = [
      {
        id: 'schema-default',
        name: 'Default',
        folderLevels: [
          {
            id: 'l1',
            levelName: 'Category',
            blocks: [
              { id: 'n1', kind: 'number' },
              { id: 't1', kind: 'text', value: '. ' },
              { id: 'f1', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'Category' },
          },
          {
            id: 'l2',
            levelName: 'Sub',
            blocks: [
              { id: 'n2', kind: 'number' },
              { id: 't2', kind: 'text', value: ' ' },
              { id: 'f2', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'Sub' },
          },
        ],
        fileBlocks: [
          { id: 'fn', kind: 'number' },
          { id: 'ft', kind: 'text', value: ' ' },
          { id: 'fo', kind: 'orig' },
        ],
        fileSampleValues: {},
      },
    ];
    ws.tree = addClassNode(ws.tree, null, {
      id: 'sbi-parent',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'sbi-parent', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      autoMatch: { keywords: ['statement'], matchMode: 'any', extensions: ['.pdf'] },
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'fin',
      index: 4,
      name: 'Finance',
      schemaId: 'schema-default',
      fieldValues: { name: 'Finance' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'fin', {
      id: 'budgets',
      index: 1,
      name: 'Budgets',
      fieldValues: { name: 'Budgets' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files = [
      makeStaged('f1', '4-1.3', '.pdf'),
      makeStaged('f2', '4-1.3_budget', '.pdf'),
      makeStaged('f3', '04-01.03_2026-04-01', '.pdf'),
      makeStaged('f4', '4.1.5_clean', '.pdf'),
      makeStaged('f5', '04-01-2026_invoice', '.pdf'),
      makeStaged('f6', '2026-04-01_invoice', '.pdf'),
      makeStaged('f7', '4-1.3_statement', '.pdf'),
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(suggestions.f1).toMatchObject({
      nodeId: 'budgets',
      code: '4.1',
      matchKind: 'index',
      detectedPrefix: '4-1.3',
      needsIndexFix: true,
      cleanedOrig: '',
      parsedSeq: 3,
    });
    expect(suggestions.f2).toMatchObject({
      nodeId: 'budgets',
      needsIndexFix: true,
      cleanedOrig: 'budget',
    });
    expect(suggestions.f3).toMatchObject({
      nodeId: 'budgets',
      needsIndexFix: true,
      cleanedOrig: '2026-04-01',
      parsedSeq: 3,
    });
    expect(suggestions.f4).toMatchObject({
      nodeId: 'budgets',
      needsIndexFix: false,
      cleanedOrig: 'clean',
    });
    expect(suggestions.f5).toBeUndefined();
    expect(suggestions.f6).toBeUndefined();
    // Explicit index 4-1.3 takes priority over generic keyword rule 'statement'
    expect(suggestions.f7.nodeId).toBe('budgets');

    // Strip helper handles word-attached digits safely (e.g. 3rd_draft)
    expect(stripNodeIndexPrefixFromOrig('4-1_3rd_draft', [4, 1])).toBe('3rd_draft');
    expect(stripNodeIndexPrefixFromOrig('4-1.3', [4, 1])).toBe('');

    // Simulate folder 4.1 already containing 4.1.1.pdf and 4.1.2.pdf
    const draft = createEmptyVirtualDraft();
    const finalizedByDir = {
      '4. finance/4.1 budgets': ['4.1.1.pdf', '4.1.2.pdf'],
    };

    const preview = previewStagedRouteTargets(
      draft,
      ws,
      [files[0], files[1]],
      { f1: 'budgets', f2: 'budgets' },
      finalizedByDir
    );
    expect(preview.f1.targetFileName).toBe('4.1.3.pdf');
    expect(preview.f2.targetFileName).toBe('4.1.4 budget.pdf');

    const stagedRes = stageFilesIntoVirtualDraft(
      draft,
      ws,
      [files[0], files[1]],
      'budgets',
      finalizedByDir['4. finance/4.1 budgets']
    );
    expect(stagedRes.nextState.files.map((f) => f.relPath)).toEqual([
      '4. Finance/4.1 Budgets/4.1.3.pdf',
      '4. Finance/4.1 Budgets/4.1.4 budget.pdf',
    ]);

    // Sending back to File Deck removes from draft and restores original filenames
    const { nextState: afterSendBack, restoredFiles } = extractDraftFilesToDeck(
      stagedRes.nextState,
      ['4. Finance/4.1 Budgets/4.1.3.pdf']
    );
    expect(afterSendBack.files.map((f) => f.relPath)).toEqual([
      '4. Finance/4.1 Budgets/4.1.4 budget.pdf',
    ]);
    expect(restoredFiles).toHaveLength(1);
    expect(restoredFiles[0]).toMatchObject({
      originalName: '4-1.3',
      ext: '.pdf',
      sourcePath: 'C:\\Inbox\\4-1.3.pdf',
    });
  });

  it('suggests folders by class names (plurals, camelCase, GSTR-1, 2-char tokens, parent fallback, alternates)', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      autoMatch: {
        keywords: ['sbi', 'statement'],
        matchMode: 'any',
        extensions: ['.pdf'],
      },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc',
      index: 2,
      name: 'HDFC',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'finance',
      index: 2,
      name: 'Finance',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'finance', {
      id: 'budgets',
      index: 1,
      name: 'Budgets',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'finance', {
      id: 'tax-filings',
      index: 2,
      name: 'Tax Filings',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'finance', {
      id: 'gstr-1',
      index: 3,
      name: 'GSTR-1',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'finance', {
      id: 'gstr-3b',
      index: 5,
      name: 'GSTR-3B',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'axis',
      index: 4,
      name: 'Axis',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'hr',
      index: 3,
      name: 'HR',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr-parent',
      index: 4,
      name: 'GSTR',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr-parent', {
      id: 'gstr-json',
      index: 1,
      name: 'JSON',
      autoMatch: { keywords: [], matchMode: 'any', extensions: ['.json'] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'bank-notes',
      index: 3,
      name: 'Notes',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'finance', {
      id: 'fin-notes',
      index: 4,
      name: 'Notes',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Exact folder name beats generic 'Any' rule ('statement' on SBI)
      makeStaged('f1', 'HDFC_Statement_May26', '.pdf'),
      // Full rule + name reinforces SBI
      makeStaged('f2', 'SBI_Statement_May26', '.pdf'),
      // Plural + camelCase matching on multi-word folder
      makeStaged('f3', 'TaxFiling_Q1', '.pdf'),
      // Partial 1-word match on multi-word folder
      makeStaged('f4', 'Income_Tax_Notice', '.pdf'),
      // Word boundary guard: 'Syntax' must NOT match 'Tax Filings'
      makeStaged('f5', 'Syntax_Guide', '.pdf'),
      // GSTR-1 <-> GSTR1 & GSTR-3B <-> GSTR3B match + Axis (-is ending preserved)
      makeStaged('f6', 'GSTR1_Monthly_Summary', '.pdf'),
      makeStaged('f6b', 'GSTR3B_Summary_May26', '.csv'),
      makeStaged('f6c', 'Axis_Current_Statement_Q1', '.pdf'),
      // Descendant explicit rule (.json on 4.1 JSON) beats ancestor name match (4 GSTR)
      makeStaged('f7', 'GSTR2B_Export', '.json'),
      // 2-char token match (HR) while 'three' does not false-match
      makeStaged('f8', 'HR_Onboarding_Policy', '.pdf'),
      makeStaged('f9', 'Three_Year_Plan', '.pdf'),
      // Parent folder only vs Child + Parent
      makeStaged('f10', 'Finance_Overview', '.pdf'),
      makeStaged('f11', 'Finance_Budget_2026', '.pdf'),
      // Immediate parent folder fallback when filename has no match
      {
        ...makeStaged('f12', 'Q1_Summary', '.pdf'),
        sourcePath: 'C:\\Inbox\\HDFC\\Q1_Summary.pdf',
      },
      // Close/tied alternates across two 'Notes' leaves
      makeStaged('f13', 'Meeting_Notes', '.txt'),
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(suggestions.f1.nodeId).toBe('hdfc');
    expect(suggestions.f1.confidence).toBe('high');
    expect(suggestions.f1.topOptions?.map((o) => o.nodeId)).toEqual(['hdfc', 'sbi']);
    expect(suggestions.f2.nodeId).toBe('sbi');
    expect(suggestions.f2.confidence).toBe('high');
    expect(suggestions.f3.nodeId).toBe('tax-filings');
    expect(suggestions.f3.confidence).toBe('high');
    expect(suggestions.f4.nodeId).toBe('tax-filings');
    expect(suggestions.f4.confidence).toBe('medium');
    expect(suggestions.f4.confidenceReason).toContain('Partial name match');
    expect(suggestions.f5).toBeUndefined();
    expect(suggestions.f6.nodeId).toBe('gstr-1');
    expect(suggestions.f6.confidence).toBe('high');
    expect(suggestions.f6b.nodeId).toBe('gstr-3b');
    expect(suggestions.f6b.confidence).toBe('high');
    expect(suggestions.f6c.nodeId).toBe('axis');
    expect(suggestions.f6c.matchedBy).toContain('name: axis');
    expect(suggestions.f7.nodeId).toBe('gstr-json');
    expect(suggestions.f8.nodeId).toBe('hr');
    expect(suggestions.f9).toBeUndefined();
    expect(suggestions.f10.nodeId).toBe('finance');
    expect(suggestions.f10.confidence).toBe('medium');
    expect(suggestions.f10.isParentClass).toBe(true);
    expect(suggestions.f11.nodeId).toBe('budgets');
    expect(suggestions.f11.confidence).toBe('high');
    expect(suggestions.f12.nodeId).toBe('hdfc');
    expect(suggestions.f12.confidence).toBe('low');
    expect(suggestions.f12.isFolderOnlyMatch).toBe(true);
    expect(suggestions.f12.confidenceReason).toContain('source folder');
    expect(suggestions.f13.nodeId).toBe('bank-notes');
    expect(suggestions.f13.confidence).toBe('medium');
    expect(suggestions.f13.alternates?.map((a) => a.nodeId)).toContain('fin-notes');
  });

  it('prefers shallower unspecialized parent branch over deeper specialized branch unless parent context matches', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc-main',
      index: 2,
      name: 'HDFC',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'reconciliation',
      index: 6,
      name: 'Reconciliation',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'reconciliation', {
      id: 'hdfc-rec',
      index: 1,
      name: 'HDFC',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      makeStaged('s1', 'HDFC_statement-may26', '.pdf'),
      makeStaged('s2', 'HDFC_reconciliation_may26', '.pdf'),
      {
        ...makeStaged('s3', 'HDFC_stmt', '.pdf'),
        sourcePath: 'C:\\Inbox\\Reconciliation\\HDFC_stmt.pdf',
      },
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    // Without "reconciliation", 1.2 HDFC beats 1.6.1 Reconciliation/HDFC (and 1.6.1 is #2)
    expect(suggestions.s1.nodeId).toBe('hdfc-main');
    expect(suggestions.s1.topOptions?.map((o) => o.nodeId)).toEqual([
      'hdfc-main',
      'hdfc-rec',
    ]);
    // When filename mentions "reconciliation", 1.6.1 HDFC wins cleanly at high confidence
    expect(suggestions.s2.nodeId).toBe('hdfc-rec');
    expect(suggestions.s2.confidence).toBe('high');
    // When source folder is Reconciliation/, 1.6.1 HDFC wins via parent folder context
    expect(suggestions.s3.nodeId).toBe('hdfc-rec');
    expect(suggestions.s3.confidence).toBe('high');
  });

  it('walks upward source folders to compute confidence, stops at base folder/mismatch, and beats ext-only catch-alls', () => {
    const ws = createDefaultWorkspace('L:\\Clients\\Demo');
    ws.baseFolderName = 'Messy_Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc',
      index: 2,
      name: 'HDFC',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr-tax',
      index: 2,
      name: 'GSTR & Tax',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr-tax', {
      id: 'gstr1',
      index: 1,
      name: 'GSTR-1',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr1', {
      id: 'gstr1-json',
      index: 1,
      name: 'Json Files',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr-tax', {
      id: 'json-exports',
      index: 4,
      name: 'JSON Exports',
      autoMatch: {
        extensions: ['.json'],
        keywords: [],
        matchMode: 'any',
      },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Client_Name \ 1 Bank \ 1.1 SBI \ Aug-26.pdf -> matches 1.1 SBI + 1 Bank (2 levels -> medium), stops before Client_Name
      {
        ...makeStaged('m1', 'Aug-26', '.pdf'),
        sourcePath: 'D:\\Exports\\Client_Name\\1 Bank\\1.1 SBI\\Aug-26.pdf',
      },
      // Only immediate parent HDFC -> 1 level (0 ancestor matches -> low)
      {
        ...makeStaged('m2', 'Q1_Summary_Scan', '.pdf'),
        sourcePath: 'D:\\Exports\\Messy_Inbox\\HDFC\\Q1_Summary_Scan.pdf',
      },
      // gstr-1 \ Json \ Apr-26.json -> 2 levels (gstr-1 / Json) -> medium, beats .json catch-all (low) on 2.4 JSON Exports
      {
        ...makeStaged('m3', 'Apr-26', '.json'),
        sourcePath: 'D:\\Exports\\gstr-1\\Json\\Apr-26.json',
      },
      // 3 consecutive levels -> high confidence
      {
        ...makeStaged('m4', 'May-26', '.json'),
        sourcePath: 'D:\\Exports\\2. GSTR & Tax\\2.1 GSTR-1\\2.1.1 Json Files\\May-26.json',
      },
      // Base folder named "1 Bank" should be stripped when inside workspace rootPath/baseFolderName
      {
        ...makeStaged('m5', 'Inside-Base', '.pdf'),
        sourcePath: 'L:\\Clients\\Demo\\Messy_Vault\\SBI\\Inside-Base.pdf',
      },
      // .txt file containing "Export" must NOT match 2.4 JSON Exports because autoMatch.extensions = ['.json']
      {
        ...makeStaged('m6', '2026-04-01_Random_Export', '.txt'),
        sourcePath: 'D:\\Exports\\Messy_Inbox\\2026-04-01_Random_Export.txt',
      },
    ];

    const suggestions = computeDeckRouteSuggestions(
      files,
      ws.tree,
      ws.codeSeparator,
      { rootPath: ws.rootPath, baseFolderName: ws.baseFolderName }
    );

    expect(suggestions.m1.nodeId).toBe('sbi');
    expect(suggestions.m1.confidence).toBe('medium');
    expect(suggestions.m1.matchedSourcePath).toBe('1 Bank / 1.1 SBI');

    expect(suggestions.m2.nodeId).toBe('hdfc');
    expect(suggestions.m2.confidence).toBe('low');
    expect(suggestions.m2.matchedSourcePath).toBe('HDFC');

    expect(suggestions.m3.nodeId).toBe('gstr1-json');
    expect(suggestions.m3.confidence).toBe('medium');
    expect(suggestions.m3.matchedSourcePath).toBe('gstr-1 / Json');

    expect(suggestions.m4.nodeId).toBe('gstr1-json');
    expect(suggestions.m4.confidence).toBe('high');
    expect(suggestions.m4.matchedSourcePath).toBe(
      '2. GSTR & Tax / 2.1 GSTR-1 / 2.1.1 Json Files'
    );

    expect(suggestions.m5.nodeId).toBe('sbi');
    expect(suggestions.m5.confidence).toBe('low');
    expect(suggestions.m5.matchedSourcePath).toBe('SBI');

    expect(suggestions.m6).toBeUndefined();
  });

  it('blocks name-based matches via excludeKeywords, ranks hybrid folder+filename matches high, handles 3-level+ year suffixes, and respects drive letters', () => {
    const ws = createDefaultWorkspace('L:\\');
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'fin',
      index: 1,
      name: 'Finance',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'fin', {
      id: 'bank',
      index: 1,
      name: 'Bank',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc-stmt',
      index: 1,
      name: 'HDFC Statements',
      autoMatch: {
        keywords: [],
        excludeKeywords: ['draft'],
        matchMode: 'any',
        extensions: [],
      },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'audits',
      index: 2,
      name: 'Audits',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'generic-stmt',
      index: 2,
      name: 'Statements',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Exclude-only rule must block name-based routing too
      makeStaged('ex1', 'HDFC_Draft_Statement', '.pdf'),
      // Hybrid partial filename + multi-level folder match beats folder-only & generic Statements at high confidence
      {
        ...makeStaged('hy1', 'Statement_May', '.pdf'),
        sourcePath: 'D:\\Finance\\Bank\\HDFC Statements\\Statement_May.pdf',
      },
      {
        ...makeStaged('fo1', 'May', '.pdf'),
        sourcePath: 'D:\\Finance\\Bank\\HDFC Statements\\May.pdf',
      },
      // 3-level class prefix followed by 4-digit year must stay on 1.1.2 Audits, not fall back to 1.1 Bank
      makeStaged('yr1', '1.1.2.2026_audit', '.pdf'),
      // Drive-letter guard: C:\Vault\... must NOT be stripped by rootPath L:\, whereas L:\Vault\... is stripped
      {
        ...makeStaged('drv1', 'Q1_Summary', '.pdf'),
        sourcePath: 'C:\\Vault\\HDFC Statements\\Q1_Summary.pdf',
      },
      {
        ...makeStaged('drv2', 'Q2_Summary', '.pdf'),
        sourcePath: 'L:\\Vault\\Q2_Summary.pdf',
      },
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.', {
      rootPath: 'L:\\',
      baseFolderName: 'Vault',
    });

    expect(suggestions.ex1?.nodeId).not.toBe('hdfc-stmt');
    expect(suggestions.hy1.nodeId).toBe('hdfc-stmt');
    expect(suggestions.hy1.confidence).toBe('high');
    expect(suggestions.hy1.score).toBeGreaterThan(suggestions.fo1.score);
    expect(suggestions.yr1).toMatchObject({
      nodeId: 'audits',
      code: '1.1.2',
      cleanedOrig: '2026_audit',
    });
    expect(suggestions.yr1.parsedSeq).toBeUndefined();
    expect(stripNodeIndexPrefixFromOrig('1.1.2.2026_audit', [1, 1, 2])).toBe('2026_audit');
    expect(suggestions.drv1.nodeId).toBe('hdfc-stmt');
    expect(suggestions.drv2).toBeUndefined();
  });

  it('synthesizes clean class + period filenames from filenames, folder paths, and branch context', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.schemas = [
      {
        id: 'schema-space',
        name: 'Space Format',
        folderLevels: [
          {
            id: 'l1',
            levelName: 'Cat',
            blocks: [
              { id: 'n1', kind: 'number' },
              { id: 't1', kind: 'text', value: ' ' },
              { id: 'f1', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'GSTR' },
          },
          {
            id: 'l2',
            levelName: 'Sub',
            blocks: [
              { id: 'n2', kind: 'number' },
              { id: 't2', kind: 'text', value: ' ' },
              { id: 'f2', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'GSTR-1' },
          },
          {
            id: 'l3',
            levelName: 'Fmt',
            blocks: [
              { id: 'n3', kind: 'number' },
              { id: 't3', kind: 'text', value: ' ' },
              { id: 'f3', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'JSON' },
          },
        ],
        fileBlocks: [
          { id: 'fn', kind: 'number' },
          { id: 'ft', kind: 'text', value: ' ' },
          { id: 'fo', kind: 'orig' },
        ],
        fileSampleValues: {},
      },
    ];
    ws.defaultSchemaId = 'schema-space';

    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-space',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr', {
      id: 'gstr1',
      index: 1,
      name: 'GSTR-1',
      autoMatch: { keywords: ['gstr-1'], matchMode: 'any', extensions: [] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr1', {
      id: 'gstr1-json',
      index: 1,
      name: 'JSON',
      autoMatch: {
        keywords: ['gstr-1'],
        matchMode: 'all',
        extensions: ['.json'],
      },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr', {
      id: 'gstr3b',
      index: 2,
      name: 'GSTR-3B',
      autoMatch: { keywords: ['gstr-3b'], matchMode: 'any', extensions: [] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-space',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'hdfc',
      index: 1,
      name: 'HDFC',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'hdfc', {
      id: 'hdfc-stmt',
      index: 1,
      name: 'Statements',
      autoMatch: { keywords: ['hdfc', 'statement'], matchMode: 'all', extensions: ['.pdf'] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Exact user scenario: messy portal name with May26 -> `2.1.1.1 GSTR-1-May26.json`
      makeStaged('f1', 'gstr1_may26_portal_download_99812', '.json'),
      // Indian GST portal MMYYYY + GSTIN + R1 inside GSTR-1 folder
      {
        ...makeStaged('f2', 'returns_052026_R1_27AABCU9603R1ZM', '.json'),
        sourcePath: 'D:\\Downloads\\GSTR-1\\returns_052026_R1_27AABCU9603R1ZM.json',
      },
      // Month in filename + Year in folder path
      {
        ...makeStaged('f3', 'GSTR1_May', '.json'),
        sourcePath: 'D:\\Returns\\2026\\GSTR-1\\GSTR1_May.json',
      },
      // Period solely in folder hierarchy + generic filename
      {
        ...makeStaged('f4', 'raw_export', '.json'),
        sourcePath: 'D:\\Tax\\2026\\May\\GSTR\\GSTR-1\\JSON\\raw_export.json',
      },
      // Preserves distinguishing non-noise qualifiers (e.g. Nil)
      makeStaged('f5', 'gstr1_may26_nil_export', '.json'),
      // Functional subtype leaf combines parent (`HDFC-Statements`)
      makeStaged('f6', 'hdfc_statement_apr_2026_download', '.pdf'),
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(suggestions.f1.nodeId).toBe('gstr1-json');
    expect(suggestions.f1.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.f2.nodeId).toBe('gstr1-json');
    expect(suggestions.f2.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.f3.nodeId).toBe('gstr1-json');
    expect(suggestions.f3.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.f4.nodeId).toBe('gstr1-json');
    expect(suggestions.f4.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.f5.suggestedOrig).toBe('GSTR-1-Nil-May26');
    expect(suggestions.f6.nodeId).toBe('hdfc-stmt');
    expect(suggestions.f6.suggestedOrig).toBe('HDFC-Statements-Apr26');

    const preview = previewStagedRouteTargets(
      createEmptyVirtualDraft(),
      ws,
      [{ ...files[0], originalName: suggestions.f1.suggestedOrig! }],
      { f1: suggestions.f1.nodeId }
    );
    expect(preview.f1.targetFileName).toBe('2.1.1.1 GSTR-1-May26.json');

    // Direct stem helper handles ranges, quarters, and fiscal years
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr_Apr-Jun_2026_download',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-Apr-Jun26');

    expect(
      buildSuggestedFileStem({
        originalName: 'summary_Q4_FY26_final',
        ext: '.pdf',
        pathNames: ['Compliance', 'GST'],
        nodeName: 'GST',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GST-Summary-Q4-26');
  });

  it('excludes mismatched/2-digit index prefixes from smart stems while enriching index-matched primaries', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.schemas = [
      {
        id: 'schema-space',
        name: 'Space Format',
        folderLevels: [
          {
            id: 'l1',
            levelName: 'Cat',
            blocks: [
              { id: 'n1', kind: 'number' },
              { id: 't1', kind: 'text', value: ' ' },
              { id: 'f1', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'GSTR' },
          },
          {
            id: 'l2',
            levelName: 'Sub',
            blocks: [
              { id: 'n2', kind: 'number' },
              { id: 't2', kind: 'text', value: ' ' },
              { id: 'f2', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'GSTR-1' },
          },
          {
            id: 'l3',
            levelName: 'Fmt',
            blocks: [
              { id: 'n3', kind: 'number' },
              { id: 't3', kind: 'text', value: ' ' },
              { id: 'f3', kind: 'field', key: 'name', label: 'Name' },
            ],
            sampleValues: { name: 'JSON' },
          },
        ],
        fileBlocks: [
          { id: 'fn', kind: 'number' },
          { id: 'ft', kind: 'text', value: ' ' },
          { id: 'fo', kind: 'orig' },
        ],
        fileSampleValues: {},
      },
    ];
    ws.defaultSchemaId = 'schema-space';

    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-space',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr', {
      id: 'gstr1',
      index: 1,
      name: 'GSTR-1',
      autoMatch: { keywords: ['gstr-1'], matchMode: 'any', extensions: [] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr1', {
      id: 'gstr1-json',
      index: 1,
      name: 'JSON',
      autoMatch: {
        keywords: ['gstr-1'],
        matchMode: 'all',
        extensions: ['.json'],
      },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'tds',
      index: 3,
      name: 'TDS',
      schemaId: 'schema-space',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'tds', {
      id: 'tds-cert',
      index: 1,
      name: 'Certificates',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Mismatched / unindexed numeric chains with 2-digit numbers must NOT leak into [orig]
      makeStaged('nm1', '2.12_gstr1_may26_portal_download', '.json'),
      makeStaged('nm2', '10.14.2_gstr1_b2b_07_may26_final', '.json'),
      makeStaged('nm3', '12_gstr1_may26', '.json'),
      makeStaged('nm4', 'May26_2.12_gstr1', '.json'),
      makeStaged('nm5', '9.12_gstr1_may26_portal_download', '.json'),
      // Parent fallback with no descendant rule/name match still falls back to parent index
      makeStaged('ixParent', '2.99_unmatched_misc', '.json'),
      // Primary index-matched messy names synthesize clean Smart Names without index duplication
      makeStaged('ix1', '2.1.1_may26_portal_download_99812', '.json'),
      makeStaged('ix2', '2-1-1.3_gstr1_b2b_apr_2026_download', '.json'),
      makeStaged('ix3', '2.1.1_12_gstr1_may26', '.json'),
      makeStaged('ix4', '2.1.1.3_12_gstr1_may26', '.json'),
      // Already clean stem after index -> no redundant suggestedOrig override
      makeStaged('ixClean', '2.1.1.1 GSTR-1-May26', '.json'),
      // Stemless bare numbered file -> keeps suggestedOrig undefined
      makeStaged('ixBare', '2.1.1.3', '.json'),
      // Meaningful paired form numbers & alphanumeric codes remain intact
      makeStaged('frm1', '3.1_form_16_may26_download', '.pdf'),
      makeStaged('frm2', '26AS_may26_portal', '.pdf'),
    ];

    const suggestions = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(suggestions.nm1.nodeId).toBe('gstr1-json');
    expect(suggestions.nm1.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.nm2.nodeId).toBe('gstr1-json');
    expect(suggestions.nm2.suggestedOrig).toBe('GSTR-1-B2B-May26');
    expect(suggestions.nm3.nodeId).toBe('gstr1-json');
    expect(suggestions.nm3.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.nm4.nodeId).toBe('gstr1-json');
    expect(suggestions.nm4.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.nm5.nodeId).toBe('gstr1-json');
    expect(suggestions.nm5.suggestedOrig).toBe('GSTR-1-May26');
    expect(suggestions.ixParent).toMatchObject({
      nodeId: 'gstr',
      isParentClass: true,
      parsedSeq: 99,
      cleanedOrig: 'unmatched_misc',
      suggestedOrig: 'GSTR-Unmatched',
    });

    expect(suggestions.ix1).toMatchObject({
      nodeId: 'gstr1-json',
      matchKind: 'index',
      cleanedOrig: 'may26_portal_download_99812',
      suggestedOrig: 'GSTR-1-May26',
    });
    expect(suggestions.ix2).toMatchObject({
      nodeId: 'gstr1-json',
      needsIndexFix: true,
      cleanedOrig: 'gstr1_b2b_apr_2026_download',
      suggestedOrig: 'GSTR-1-B2B-Apr26',
    });
    expect(suggestions.ix3).toMatchObject({
      nodeId: 'gstr1-json',
      parsedSeq: 12,
      cleanedOrig: 'gstr1_may26',
      suggestedOrig: 'GSTR-1-May26',
    });
    expect(suggestions.ix4).toMatchObject({
      nodeId: 'gstr1-json',
      parsedSeq: 3,
      cleanedOrig: '12_gstr1_may26',
      suggestedOrig: 'GSTR-1-May26',
    });
    expect(suggestions.ixClean).toMatchObject({
      nodeId: 'gstr1-json',
      cleanedOrig: 'GSTR-1-May26',
    });
    expect(suggestions.ixClean.suggestedOrig).toBeUndefined();
    expect(suggestions.ixBare).toMatchObject({
      nodeId: 'gstr1-json',
      cleanedOrig: '',
      parsedSeq: 3,
    });
    expect(suggestions.ixBare.suggestedOrig).toBeUndefined();

    expect(suggestions.frm1).toMatchObject({
      nodeId: 'tds-cert',
      cleanedOrig: 'form_16_may26_download',
      suggestedOrig: 'TDS-Certificates-Form-16-May26',
    });
    expect(
      buildSuggestedFileStem({
        originalName: files.find((f) => f.id === 'frm2')!.originalName,
        ext: '.pdf',
        pathNames: ['TDS', 'Certificates'],
        nodeName: 'Certificates',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('TDS-Certificates-26AS-May26');

    const draft = createEmptyVirtualDraft();
    const ix1File = files.find((f) => f.id === 'ix1')!;
    const ix2File = files.find((f) => f.id === 'ix2')!;
    const ixBareFile = files.find((f) => f.id === 'ixBare')!;
    const preview = previewStagedRouteTargets(
      draft,
      ws,
      [
        { ...ix1File, originalName: suggestions.ix1.suggestedOrig! },
        { ...ix2File, originalName: suggestions.ix2.suggestedOrig! },
        ixBareFile,
      ],
      {
        ix1: suggestions.ix1.nodeId,
        ix2: suggestions.ix2.nodeId,
        ixBare: suggestions.ixBare.nodeId,
      }
    );
    expect(preview.ix1.targetFileName).toBe('2.1.1.1 GSTR-1-May26.json');
    expect(preview.ix2.targetFileName).toBe('2.1.1.2 GSTR-1-B2B-Apr26.json');
    expect(preview.ixBare.targetFileName).toBe('2.1.1.3.json');

    // Standalone filename year preserved on index-matched annual files
    expect(
      buildSuggestedFileStem({
        originalName: '2026_audit',
        ext: '.pdf',
        pathNames: ['Bank', 'Audits'],
        nodeName: 'Audits',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Audits-2026');
  });

  it('keeps up to 4 descriptors (when budget allows), preserves draft/signed/part qualifiers, and filters UUIDs/ARNs while keeping PANs and ref numbers', () => {
    // 1. Up to 4 meaningful descriptors preserved under Detailed budget (`maxLength: 48`)
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_b2b_amended_supplier_reconciled_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
        smartNameConfig: { maxLength: 48 },
      })?.suggestedOrig
    ).toBe('GSTR-1-B2B-Amended-Supplier-Reconciled-May26');

    // Default Balanced budget (34 chars) automatically draws the line on overly long chains
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_b2b_amended_supplier_reconciled_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-B2B-Amended-Supplier-May26');

    // Oversized strings still cap cleanly at 4 descriptors even when maxLength allows
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_b2b_amended_supplier_reconciled_extra_overflow_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
        smartNameConfig: { maxLength: 0 },
      })?.suggestedOrig
    ).toBe('GSTR-1-B2B-Amended-Supplier-Reconciled-May26');

    // 2. Semantic document state words (`draft`, `signed`, paired `Part B`) preserved; redundant `final`/`part` alone stripped
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_draft_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-Draft-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'rent_agreement_signed_final',
        ext: '.pdf',
        pathNames: ['Contracts', 'Agreement'],
        nodeName: 'Agreement',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Agreement-Rent-Signed');

    expect(
      buildSuggestedFileStem({
        originalName: 'form_16_part_b_signed_may26_download',
        ext: '.pdf',
        pathNames: ['TDS', 'Certificates'],
        nodeName: 'Certificates',
        confidence: 'high',
        smartNameConfig: { maxLength: 48 },
      })?.suggestedOrig
    ).toBe('TDS-Certificates-Form-16-Part-B-Signed-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_part_download_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-May26');

    // 3. Reference numbers (`Invoice 842`, `Challan 280`) preserved even when prefix word matches class name,
    //    without misparsing dates (`invoice_15_May_2026`)
    expect(
      buildSuggestedFileStem({
        originalName: 'invoice_842_acme_may26',
        ext: '.pdf',
        pathNames: ['Billing', 'Invoices'],
        nodeName: 'Invoices',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Invoices-842-Acme-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'invoice_15_May_2026_acme_download',
        ext: '.pdf',
        pathNames: ['Billing', 'Invoices'],
        nodeName: 'Invoices',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Invoices-Acme-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'challan_280_may26',
        ext: '.pdf',
        pathNames: ['Tax', 'Challans'],
        nodeName: 'Challans',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Tax-Challans-280-May26');

    // 4. Strips GST ARNs, UUIDs, & ISO timestamp tails while preserving lowercase/uppercase PANs
    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_AA270526012345P_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d_20260518T143022Z',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'tds_aabcu9603r_may26',
        ext: '.pdf',
        pathNames: ['TDS', 'Certificates'],
        nodeName: 'Certificates',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('TDS-Certificates-AABCU9603R-May26');
  });

  it('parses accounting FY spans (26-27), numeric/written date variants, and standard corporate acronyms', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'clients',
      index: 1,
      name: 'Clients',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'clients', {
      id: 'gupta',
      index: 2,
      name: 'Gupta Traders',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gupta', {
      id: 'gupta-ledgers',
      index: 1,
      name: 'Ledgers',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const ledgerFile = makeStaged('l1', 'gupta-ledger-26-27', '.xlsx');
    const sug = computeDeckRouteSuggestions([ledgerFile], ws.tree, '.');
    expect(sug.l1.nodeId).toBe('gupta-ledgers');
    expect(sug.l1.confidence).toBe('high');
    expect(sug.l1.suggestedOrig).toBe('Gupta Traders-Ledgers-FY26-27');

    // Generic standalone Ledgers node still retains client name + FY span
    expect(
      buildSuggestedFileStem({
        originalName: 'gupta-ledger-26-27',
        ext: '.xlsx',
        pathNames: ['Ledgers'],
        nodeName: 'Ledgers',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Ledgers-Gupta-FY26-27');

    // Date & fiscal period variants
    const dateCases: Array<[string, string[], string, string]> = [
      ['audit_2025-26', ['Compliance', 'Audits'], 'Audits', 'Audits-FY25-26'],
      ['balancesheet_2025-2026_ver3', ['Finance', 'Statements'], 'Statements', 'Statements-Balancesheet-FY25-26'],
      ['tax_F.Y. 2025-26_final', ['Compliance', 'GST'], 'GST', 'GST-FY25-26'],
      ['return_A.Y. 2026-27', ['Tax', 'ITR'], 'ITR', 'ITR-AY26-27'],
      ['recon_H1_FY26', ['Bank', 'HDFC', 'BRS'], 'BRS', 'HDFC-BRS-Recon-H1-26'],
      ['gst_Q4_FY25-26', ['Compliance', 'GST'], 'GST', 'GST-Q4-FY25-26'],
      ['summary_Apr26-Mar27', ['Compliance', 'GST'], 'GST', 'GST-Summary-Apr26-Mar27'],
      ['summary_Apr26-Jun26', ['Compliance', 'GST'], 'GST', 'GST-Summary-Apr-Jun26'],
      ['hdfc_statement_May 18, 2026', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
      ['hdfc_statement_15th May 2026', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
      ['stmt_18-05-26', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
      ['stmt_31.03.26', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-Mar26'],
      ['stmt_05-18-2026', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
      ['stmt_05-26-27', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May27'],
      ['stmt_18052026', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
      ['inv_842_acme_may26', ['Billing', 'Invoices'], 'Invoices', 'Invoices-842-Acme-May26'],
      ['recon_may26', ['Bank', 'HDFC', 'Reconciliation'], 'Reconciliation', 'HDFC-Reconciliation-May26'],
      ['ledger_as_on_31-03-2026', ['Accounting', 'Ledgers'], 'Ledgers', 'Accounting-Ledgers-Mar26'],
      ['WhatsApp Image 2026-05-18 at 14.30.22_hdfc_statement', ['Bank', 'HDFC', 'Statements'], 'Statements', 'HDFC-Statements-May26'],
    ];

    for (const [orig, pathNames, nodeName, expected] of dateCases) {
      expect(
        buildSuggestedFileStem({
          originalName: orig,
          ext: '.pdf',
          pathNames,
          nodeName,
          confidence: 'high',
        })?.suggestedOrig,
        `Input "${orig}"`
      ).toBe(expected);
    }

    // Month+ordinal day in filename paired with year in folder path
    expect(
      buildSuggestedFileStem({
        originalName: 'hdfc_stmt_15th_May',
        ext: '.pdf',
        pathNames: ['Bank', 'HDFC', 'Statements'],
        nodeName: 'Statements',
        confidence: 'high',
        sourceDirs: ['Finance', '2026'],
      })?.suggestedOrig
    ).toBe('HDFC-Statements-May26');

    // Canonical business/tax acronyms stay uppercase (`BRS`, `CDNR`, `KYC`, `NDA`, `ITC`)
    expect(
      buildSuggestedFileStem({
        originalName: 'hdfc_brs_may26',
        ext: '.xlsx',
        pathNames: ['Bank', 'HDFC'],
        nodeName: 'HDFC',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('HDFC-BRS-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_cdnr_itc_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1', 'JSON'],
        nodeName: 'JSON',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-CDNR-ITC-May26');

    expect(
      buildSuggestedFileStem({
        originalName: 'vendor_kyc_nda_signed_2026',
        ext: '.pdf',
        pathNames: ['Legal', 'Onboarding'],
        nodeName: 'Onboarding',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Onboarding-Vendor-KYC-NDA-2026');
  });

  it('dynamically infers subtype leaves, learned acronyms, unseen reference numbers, and abbreviations on novel trees', () => {
    const ws = createDefaultWorkspace('L:\\Vault');

    // Architecture / Support / Medical / Legal unseen domain tree
    ws.tree = addClassNode(ws.tree, null, {
      id: 'villa-a',
      index: 1,
      name: 'Villa A',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-a', {
      id: 'va-drawings',
      index: 1,
      name: 'Drawings',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-a', {
      id: 'va-specs',
      index: 2,
      name: 'Specifications',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-a', {
      id: 'va-tickets',
      index: 3,
      name: 'Tickets',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    ws.tree = addClassNode(ws.tree, null, {
      id: 'villa-b',
      index: 2,
      name: 'Villa B',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-b', {
      id: 'vb-drawings',
      index: 1,
      name: 'Drawings',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-b', {
      id: 'vb-specs',
      index: 2,
      name: 'Specifications',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'villa-b', {
      id: 'vb-tickets',
      index: 3,
      name: 'Tickets',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    ws.tree = addClassNode(ws.tree, null, {
      id: 'legal',
      index: 3,
      name: 'Legal',
      schemaId: 'schema-default',
      autoMatch: { keywords: ['POSH'], matchMode: 'any', extensions: [] },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'legal', {
      id: 'legal-msa',
      index: 1,
      name: 'MSA',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    ws.tree = addClassNode(ws.tree, null, {
      id: 'proc',
      index: 4,
      name: 'Procurement',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'clients',
      index: 5,
      name: 'Clients',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'clients', {
      id: 'gupta',
      index: 1,
      name: 'Gupta Traders',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files: StagedFile[] = [
      // Dynamic repeated leaf `Drawings` + dynamic consonant skeleton `drwg`
      makeStaged('arch1', 'villa_a_drwg_elevation_apr26', '.pdf'),
      // Dynamic repeated leaf `Specifications` + dynamic 4+ char prefix `spec`
      makeStaged('arch2', 'villa_b_spec_electrical_2026', '.pdf'),
      // Dynamic repeated leaf `Tickets` + unseen reference noun number `4092`
      makeStaged('supp1', 'villa_a_ticket_4092_urgent', '.pdf'),
      // Tree-learned uppercase acronym `MSA` applied across branch
      makeStaged('leg1', 'vendor_msa_signed_26-27', '.pdf'),
      // Tree keyword-learned uppercase acronym `POSH`
      makeStaged('leg2', 'posh_review_2026', '.pdf'),
      // Large 9-digit PO number on unseen noun/prefix
      makeStaged('proc1', 'procurement_po_450019283_acme_may26', '.pdf'),
      // Acronym guard: `TDS` must NOT be dropped as skeleton of `Traders`
      makeStaged('grd1', 'gupta_traders_tds_26-27', '.pdf'),
    ];

    const sug = computeDeckRouteSuggestions(files, ws.tree, '.');
    expect(sug.arch1.nodeId).toBe('va-drawings');
    expect(sug.arch1.suggestedOrig).toBe('Villa A-Drawings-Elevation-Apr26');
    expect(sug.arch2.nodeId).toBe('vb-specs');
    expect(sug.arch2.suggestedOrig).toBe('Villa B-Specifications-2026');
    expect(sug.supp1.nodeId).toBe('va-tickets');
    expect(sug.supp1.suggestedOrig).toBe('Villa A-Tickets-4092-Urgent');
    expect(sug.leg1.nodeId).toBe('legal-msa');
    expect(sug.leg1.suggestedOrig).toBe('MSA-Vendor-Signed-FY26-27');
    expect(sug.leg2.nodeId).toBe('legal');
    expect(sug.leg2.suggestedOrig).toBe('POSH-Review-2026');
    expect(sug.proc1.nodeId).toBe('proc');
    expect(sug.proc1.suggestedOrig).toBe('Procurement-PO-450019283-May26');
    expect(sug.grd1.nodeId).toBe('gupta');
    expect(sug.grd1.suggestedOrig).toBe('Gupta Traders-TDS-FY26-27');

    // Same workspace with relaxed length budget (`maxLength: 48`) keeps extra details intact
    const fullSug = computeDeckRouteSuggestions(files, ws.tree, '.', {
      smartNameConfig: { maxLength: 48 },
    });
    expect(fullSug.arch2.suggestedOrig).toBe('Villa B-Specifications-Electrical-2026');
    expect(fullSug.proc1.suggestedOrig).toBe('Procurement-PO-450019283-Acme-May26');

    // Direct stem test with dynamic subtype + unseen 7-digit policy number + dynamic consonant skeleton (`prsc`)
    expect(
      buildSuggestedFileStem({
        originalName: 'policy_4491820_ergo_2026',
        ext: '.pdf',
        pathNames: ['Insurance'],
        nodeName: 'Insurance',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('Insurance-Policy-4491820-Ergo-2026');

    expect(
      buildSuggestedFileStem({
        originalName: 'patient_a_prsc_cardio_may26',
        ext: '.pdf',
        pathNames: ['Patient A', 'Prescriptions'],
        nodeName: 'Prescriptions',
        confidence: 'high',
        smartContext: {
          subtypeLeafNames: new Set(['prescriptions', 'prescription']),
        },
        smartNameConfig: { maxLength: 48 },
      })?.suggestedOrig
    ).toBe('Patient A-Prescriptions-Cardio-May26');
  });

  it('prunes redundant umbrella labels like Bank while preserving GSTR-1-May26 and honoring user SmartNameConfig', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'bank-stmt',
      index: 1,
      name: 'Statements',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'gstr',
      index: 2,
      name: 'GSTR',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'gstr', {
      id: 'gstr1',
      index: 1,
      name: 'GSTR-1',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const files = [
      makeStaged('b1', 'bank-hdfc-statement-may-2026', '.pdf'),
      makeStaged('g1', 'gstr1_may26_portal_download', '.json'),
    ];

    const defaultSug = computeDeckRouteSuggestions(files, ws.tree, '.');
    // Broad `Bank` prefix is automatically omitted because `Statements-HDFC-May26` is cleaner & shorter
    expect(defaultSug.b1.nodeId).toBe('bank-stmt');
    expect(defaultSug.b1.suggestedOrig).toBe('Statements-HDFC-May26');
    // Root `Bank` alone also drops `Bank` when file already gives `HDFC` + `Statement`
    expect(
      buildSuggestedFileStem({
        originalName: 'bank-hdfc-statement-may-2026',
        ext: '.pdf',
        pathNames: ['Bank'],
        nodeName: 'Bank',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('HDFC-Statement-May26');
    // Concise stems like `GSTR-1-May26` remain untouched
    expect(defaultSug.g1.nodeId).toBe('gstr1');
    expect(defaultSug.g1.suggestedOrig).toBe('GSTR-1-May26');

    // User can turn off broad-label pruning or enforce Short cap (`maxLength: 22`)
    const strictCapSug = computeDeckRouteSuggestions(
      [makeStaged('b2', 'gstr1_b2b_amended_supplier_may26', '.json')],
      ws.tree,
      '.',
      { smartNameConfig: { maxLength: 22 } }
    );
    expect(strictCapSug.b2.suggestedOrig).toBe('GSTR-1-B2B-May26');
    expect(strictCapSug.b2.suggestedOrig!.length).toBeLessThanOrEqual(22);

    // User excludeWords strips words even out of multi-word node names (`HDFC Bank` -> `HDFC`)
    expect(
      buildSuggestedFileStem({
        originalName: 'bank_statement_may_2026',
        ext: '.pdf',
        pathNames: ['HDFC Bank', 'Statements'],
        nodeName: 'Statements',
        confidence: 'high',
        smartNameConfig: { excludeWords: ['bank'], separator: '_' },
      })?.suggestedOrig
    ).toBe('HDFC_Statements_May26');

    // User toggles (`includeParent`, `includeDetails`, `includePeriod`) control each slot directly
    expect(
      buildSuggestedFileStem({
        originalName: 'hdfc_savings_apr_2026',
        ext: '.pdf',
        pathNames: ['Bank', 'HDFC', 'Statements'],
        nodeName: 'Statements',
        confidence: 'high',
        smartNameConfig: {
          includeParent: false,
          includeDetails: false,
          includePeriod: true,
        },
      })?.suggestedOrig
    ).toBe('Statements-Apr26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1_nil_may26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1'],
        nodeName: 'GSTR-1',
        confidence: 'high',
        smartNameConfig: { includePeriod: false, separator: ' ' },
      })?.suggestedOrig
    ).toBe('GSTR-1 Nil');

    // Per-file overrides via `smartNameConfigByFileId` affect only targeted files, leaving workspace defaults intact
    const scopedSug = computeDeckRouteSuggestions(
      [
        makeStaged('f_sel', 'bank-hdfc-statement-may-2026', '.pdf'),
        makeStaged('f_other', 'bank-hdfc-statement-apr-2026', '.pdf'),
      ],
      ws.tree,
      '.',
      {
        smartNameConfig: { maxLength: 34, separator: '-' },
        smartNameConfigByFileId: {
          f_sel: { excludeWords: ['statements'], separator: '_', includePeriod: false },
        },
      }
    );
    expect(scopedSug.f_sel.suggestedOrig).toBe('HDFC');
    expect(scopedSug.f_other.suggestedOrig).toBe('Statements-HDFC-Apr26');
  });

  it('fixes erratic mixed-case words cleanly and handles glued, range, and dot periods in Smart Name', () => {
    expect(
      buildSuggestedFileStem({
        originalName: 'naMti-dRaft-fy 25-26',
        ext: '.pdf',
        pathNames: ['Tax', 'GST'],
        nodeName: 'GST',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GST-Namti-Draft-FY25-26');

    expect(
      buildSuggestedFileStem({
        originalName: 'naMti-reTurn-fy 25-26',
        ext: '.pdf',
        pathNames: ['Tax', 'GST'],
        nodeName: 'GST',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GST-Namti-FY25-26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1apr26',
        ext: '.json',
        pathNames: ['GSTR', 'GSTR-1'],
        nodeName: 'GSTR-1',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-Apr26');

    expect(
      buildSuggestedFileStem({
        originalName: "gstr1 apr'26 to mar'26",
        ext: '.pdf',
        pathNames: ['GSTR', 'GSTR-1'],
        nodeName: 'GSTR-1',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-Apr-Mar26');

    expect(
      buildSuggestedFileStem({
        originalName: 'gstr1-30.12.2025',
        ext: '.pdf',
        pathNames: ['GSTR', 'GSTR-1'],
        nodeName: 'GSTR-1',
        confidence: 'high',
      })?.suggestedOrig
    ).toBe('GSTR-1-Dec25');
  });
});
