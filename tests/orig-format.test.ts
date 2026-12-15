import { describe, expect, it } from 'vitest';
import {
  addClassNode,
  createDefaultWorkspace,
  findNodePath,
} from '../src/core/hierarchy';
import { formatOriginalFileName } from '../src/core/origFormat';
import { extractExistingMaxSeq } from '../src/core/pattern';
import {
  renderFileNameFromSchema,
  renderSchemaPreviewTree,
} from '../src/core/schema';
import type { SchemaTemplate, StagedFile } from '../src/core/types';
import {
  createEmptyVirtualDraft,
  stageFilesIntoVirtualDraft,
  syncVirtualDraftWithTree,
} from '../src/core/virtualDraft';

describe('formatOriginalFileName & schema orig formatting', () => {
  it('fixes erratic casing like naMti-reTurn cleanly without splitting single words', () => {
    expect(
      formatOriginalFileName('naMti-reTurn', { format: 'smart', separator: 'preserve' })
    ).toBe('Namti-Return');
    expect(
      formatOriginalFileName('iNVOICE_april_2026', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('Invoice_April_2026');
    expect(
      formatOriginalFileName('  __naMti---reTurn__  ', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('Namti-Return');
    expect(
      formatOriginalFileName('naMti-reTurn', { format: 'smart', separator: 'space' })
    ).toBe('Namti Return');
    expect(
      formatOriginalFileName('naMti reTurn', { format: 'smart', separator: 'dash' })
    ).toBe('Namti-Return');
    expect(
      formatOriginalFileName('naMti-reTurn', {
        format: 'smart',
        separator: 'underscore',
      })
    ).toBe('Namti_Return');
  });

  it('preserves acronyms, codes, PAN/GSTIN, versions, ordinals, and middle connectors in smart mode', () => {
    expect(
      formatOriginalFileName('gst_return_of_march_2026', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('GST_Return_of_March_2026');
    expect(
      formatOriginalFileName('b2b_gstr1_fy26_q4', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('B2B_GSTR1_FY26_Q4');
    expect(
      formatOriginalFileName('pan_aabcu9603r_27aabcu9603r1zm', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('PAN_AABCU9603R_27AABCU9603R1ZM');
    expect(
      formatOriginalFileName('my_PDFs_and_ITRs_v1.2_1st_draft', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('My_PDFs_and_ITRs_v1.2_1st_Draft');
    expect(
      formatOriginalFileName('bankAccountStatement', {
        format: 'smart',
        separator: 'space',
      })
    ).toBe('Bank Account Statement');
    expect(
      formatOriginalFileName('msa_agreement', {
        format: 'smart',
        separator: 'preserve',
        learnedAcronyms: new Set(['msa']),
      })
    ).toBe('MSA_Agreement');
  });

  it('supports raw, title, sentence, lower, and upper format modes', () => {
    expect(formatOriginalFileName('naMti-reTurn')).toBe('naMti-reTurn');
    expect(formatOriginalFileName('naMti-reTurn', { format: 'raw' })).toBe(
      'naMti-reTurn'
    );
    expect(
      formatOriginalFileName('gst_return_of_march', { format: 'title' })
    ).toBe('Gst_Return_Of_March');
    expect(
      formatOriginalFileName('naMti-reTurn', { format: 'sentence' })
    ).toBe('Namti-return');
    expect(
      formatOriginalFileName('naMti-reTurn', { format: 'lower' })
    ).toBe('namti-return');
    expect(
      formatOriginalFileName('naMti-reTurn', { format: 'upper' })
    ).toBe('NAMTI-RETURN');
  });

  it('applies orig formatting in renderFileNameFromSchema, preview, and live syncVirtualDraftWithTree', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    const smartSchema: SchemaTemplate = {
      ...ws.schemas[0],
      id: 'schema-smart',
      name: 'Smart Schema',
      fileBlocks: [
        { id: 'n1', kind: 'number', padding: 1 },
        { id: 't1', kind: 'text', value: '_' },
        { id: 'o1', kind: 'orig', format: 'smart', separator: 'preserve' },
      ],
    };
    ws.schemas = [smartSchema];
    ws.defaultSchemaId = 'schema-smart';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'MSA Clients',
      schemaId: 'schema-smart',
      fieldValues: { name: 'MSA Clients' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const preview = renderSchemaPreviewTree(smartSchema, '.', 'naMti-reTurn');
    expect(preview.sampleFileName).toBe('1.1.1_Namti-Return.txt');

    const pathNodes = findNodePath(ws.tree, 'c1')!;
    const rendered = renderFileNameFromSchema(
      smartSchema,
      pathNodes,
      1,
      {
        originalName: 'msa_naMti-reTurn',
        ext: '.pdf',
        mtimeMs: Date.now(),
      },
      '.'
    );
    expect(rendered).toBe('1.1_MSA_Namti-Return.pdf');

    // Stage into draft and verify changing orig format re-renders draft paths dynamically
    const staged: StagedFile = {
      id: 'f1',
      sourcePath: 'C:\\Inbox\\naMti-reTurn.pdf',
      originalName: 'naMti-reTurn',
      ext: '.pdf',
      targetNodeId: 'c1',
      sizeBytes: 100,
      mtimeMs: Date.now(),
    };
    const draft1 = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [staged],
      'c1'
    ).nextState;
    expect(draft1.files[0].relPath).toBe('1. MSA Clients/1.1_Namti-Return.pdf');

    // Switch schema orig separator to space -> syncVirtualDraftWithTree updates filename immediately
    const spaceWs = {
      ...ws,
      schemas: [
        {
          ...smartSchema,
          fileBlocks: [
            { id: 'n1', kind: 'number' as const, padding: 1 },
            { id: 't1', kind: 'text' as const, value: '_' },
            {
              id: 'o1',
              kind: 'orig' as const,
              format: 'smart' as const,
              separator: 'space' as const,
            },
          ],
        },
      ],
    };
    const draft2 = syncVirtualDraftWithTree(draft1, spaceWs, {});
    expect(draft2.files[0].relPath).toBe('1. MSA Clients/1.1_Namti Return.pdf');
  });
});

describe('period separation & cohesive period formatting', () => {
  it('keeps FY and month-year periods intact as single tokens inside orig across separators and styles', () => {
    expect(
      formatOriginalFileName('naMti-reTurn-fy 25-26', {
        format: 'smart',
        separator: 'space',
      })
    ).toBe('Namti Return FY 25-26');

    expect(
      formatOriginalFileName('naMti-reTurn-fy 25-26', {
        format: 'smart',
        separator: 'space',
        periodStyle: 'dash',
      })
    ).toBe('Namti Return FY25-26');

    expect(
      formatOriginalFileName('naMti-reTurn-fy 25-26', {
        format: 'smart',
        separator: 'space',
        periodStyle: 'spaced-fy',
      })
    ).toBe('Namti Return FY 25-26');

    expect(
      formatOriginalFileName('naMti-reTurn-apr-26', {
        format: 'smart',
        separator: 'space',
        periodStyle: 'dash',
      })
    ).toBe('Namti Return Apr-26');

    expect(
      formatOriginalFileName('naMti-reTurn-apr-26', {
        format: 'smart',
        separator: 'space',
        periodStyle: 'apostrophe',
      })
    ).toBe("Namti Return Apr'26");

    expect(
      formatOriginalFileName("GSTR1-Return-Apr'26", {
        format: 'smart',
        separator: 'space',
        periodStyle: 'compact',
      })
    ).toBe('GSTR1 Return Apr26');

    expect(
      formatOriginalFileName('Report_FY25-26_Apr-26', {
        format: 'smart',
        separator: 'space',
        periodStyle: 'dash',
      })
    ).toBe('Report FY25-26 Apr-26');

    expect(
      formatOriginalFileName('naMti-reTurn-apr-26', {
        format: 'raw',
        separator: 'space',
      })
    ).toBe('naMti reTurn apr-26');
  });

  it('strips period spans cleanly when stripPeriod is enabled without dangling separators', () => {
    expect(
      formatOriginalFileName("GSTR1-Return-Apr'26", {
        format: 'raw',
        separator: 'preserve',
        stripPeriod: true,
      })
    ).toBe('GSTR1-Return');

    expect(
      formatOriginalFileName('naMti-reTurn-fy 25-26', {
        format: 'smart',
        separator: 'preserve',
        stripPeriod: true,
      })
    ).toBe('Namti-Return');

    expect(
      formatOriginalFileName('GSTR1_Apr-26_Final', {
        format: 'smart',
        separator: 'preserve',
        stripPeriod: true,
      })
    ).toBe('GSTR1_Final');

    expect(
      formatOriginalFileName("Apr'26", {
        format: 'smart',
        separator: 'preserve',
        stripPeriod: true,
      })
    ).toBe('');
  });

  it('extracts and formats Period blocks, collapses separators when absent, and preserves sequence detection', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    const makeSchema = (style: 'dash' | 'apostrophe' | 'spaced-fy' | 'compact'): SchemaTemplate => ({
      ...ws.schemas[0],
      id: `schema-${style}`,
      name: `Period (${style})`,
      fileBlocks: [
        { id: 'n1', kind: 'number', padding: 1 },
        { id: 't1', kind: 'text', value: '_' },
        { id: 'o1', kind: 'orig', format: 'smart', separator: 'preserve' },
        { id: 't2', kind: 'text', value: '-' },
        { id: 'p1', kind: 'period', style },
      ],
    });

    const nodePath = findNodePath(
      addClassNode(ws.tree, null, {
        id: 'gst',
        index: 1,
        name: 'GST',
        fieldValues: { name: 'GST' },
        folderPattern: null,
        filePattern: null,
        seqPadding: 1,
      }),
      'gst'
    )!;

    expect(
      renderFileNameFromSchema(
        makeSchema('apostrophe'),
        nodePath,
        1,
        { originalName: "GSTR1-Return-Apr'26", ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe("1.1_GSTR1-Return-Apr'26.pdf");

    expect(
      renderFileNameFromSchema(
        makeSchema('dash'),
        nodePath,
        2,
        { originalName: 'naMti-reTurn-apr-26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.2_Namti-Return-Apr-26.pdf');

    expect(
      renderFileNameFromSchema(
        makeSchema('spaced-fy'),
        nodePath,
        3,
        { originalName: 'naMti-reTurn-fy 25-26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.3_Namti-Return-FY 25-26.pdf');

    expect(
      renderFileNameFromSchema(
        makeSchema('compact'),
        nodePath,
        4,
        { originalName: 'GSTR1-Return-Apr-26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.4_GSTR1-Return-Apr26.pdf');

    // No period in original filename -> dangling `-` separator before Period block collapses
    expect(
      renderFileNameFromSchema(
        makeSchema('apostrophe'),
        nodePath,
        5,
        { originalName: 'naMti-reTurn', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.5_Namti-Return.pdf');

    const preview = renderSchemaPreviewTree(
      makeSchema('apostrophe'),
      '.',
      "GSTR1-Return-Apr'26"
    );
    expect(preview.sampleFileName).toBe("1.1.1_GSTR1-Return-Apr'26.txt");

    // Sequence extraction remains accurate even when `period` precedes `seq`
    const periodBeforeSeqBlocks = [
      { id: 'n1', kind: 'number' as const },
      { id: 't1', kind: 'text' as const, value: '_' },
      { id: 'p1', kind: 'period' as const, style: 'apostrophe' as const },
      { id: 't2', kind: 'text' as const, value: '-' },
      { id: 's1', kind: 'seq' as const, padding: 2 },
    ];
    expect(
      extractExistingMaxSeq(
        ["1_Apr'26-04.pdf", '1-07.pdf', 'other.pdf'],
        '1',
        periodBeforeSeqBlocks,
        '.'
      )
    ).toBe(7);

    const sameSepPeriodBlocks = [
      { id: 'n1', kind: 'number' as const },
      { id: 't1', kind: 'text' as const, value: '_' },
      { id: 'p1', kind: 'period' as const, style: 'dash' as const },
      { id: 't2', kind: 'text' as const, value: '_' },
      { id: 's1', kind: 'seq' as const, padding: 2 },
    ];
    expect(
      extractExistingMaxSeq(
        ['1_Apr-26_04.pdf', '1_09.pdf'],
        '1',
        sameSepPeriodBlocks,
        '.'
      )
    ).toBe(9);

    // Live virtual draft update across Period block style change
    const schemaDash = makeSchema('dash');
    const wsTree = addClassNode(ws.tree, null, {
      id: 'gst',
      index: 1,
      name: 'GST',
      schemaId: schemaDash.id,
      fieldValues: { name: 'GST' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const draftWs = {
      ...ws,
      tree: wsTree,
      schemas: [schemaDash],
      defaultSchemaId: schemaDash.id,
    };
    const staged: StagedFile = {
      id: 's-fy',
      sourcePath: 'C:\\Inbox\\naMti-reTurn-fy 25-26.pdf',
      originalName: 'naMti-reTurn-fy 25-26',
      ext: '.pdf',
      targetNodeId: 'gst',
      sizeBytes: 100,
      mtimeMs: Date.now(),
    };
    const d1 = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      draftWs,
      [staged],
      'gst'
    ).nextState;
    expect(d1.files[0].relPath).toBe('1. GST/1.1_Namti-Return-FY25-26.pdf');

    const schemaSpaced = {
      ...makeSchema('spaced-fy'),
      id: schemaDash.id,
    };
    const d2 = syncVirtualDraftWithTree(
      d1,
      { ...draftWs, schemas: [schemaSpaced] },
      {}
    );
    expect(d2.files[0].relPath).toBe('1. GST/1.1_Namti-Return-FY 25-26.pdf');
  });

  it('extracts unseparated glued periods, month ranges, and dot-dates while avoiding false positives', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    const schema: SchemaTemplate = {
      ...ws.schemas[0],
      id: 'schema-glued',
      name: 'Glued & Range Period',
      fileBlocks: [
        { id: 'n1', kind: 'number', padding: 1 },
        { id: 't1', kind: 'text', value: '_' },
        { id: 'o1', kind: 'orig', format: 'smart', separator: 'preserve' },
        { id: 't2', kind: 'text', value: '-' },
        { id: 'p1', kind: 'period', style: 'dash' },
      ],
    };
    const gstNode = addClassNode(ws.tree, null, {
      id: 'gst',
      index: 1,
      name: 'GST',
      fieldValues: { name: 'GST' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const nodePath = findNodePath(gstNode, 'gst')!;

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        1,
        { originalName: 'gstr1apr26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.1_GSTR1-Apr-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        2,
        { originalName: 'gstapr26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.2_GST-Apr-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        3,
        { originalName: 'gstr1fy25-26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.3_GSTR1-FY25-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        4,
        { originalName: 'gstfy25-26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.4_GST-FY25-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        5,
        { originalName: 'namtireturnmar26', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.5_Namtireturn-Mar-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        6,
        { originalName: 'gstr1apr26Final', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.6_GSTR1 Final-Apr-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        7,
        { originalName: "gstr1 apr'26 to mar'26", ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.7_GSTR1-Apr-Mar-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        8,
        { originalName: "gstr1 apr'25 to mar'26", ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.8_GSTR1-Apr-25-Mar-26.pdf');

    expect(
      renderFileNameFromSchema(
        schema,
        nodePath,
        9,
        { originalName: 'gstr1-30.12.2025', ext: '.pdf', mtimeMs: Date.now() },
        '.'
      )
    ).toBe('1.9_GSTR1-Dec-25.pdf');

    // Inline orig formatting without Period block keeps glued period clean & spaced
    expect(
      formatOriginalFileName('gstapr26', {
        format: 'smart',
        separator: 'preserve',
      })
    ).toBe('GST Apr26');

    expect(
      formatOriginalFileName('gstr1-30.12.2025', {
        format: 'smart',
        separator: 'space',
      })
    ).toBe('GSTR1 30.12.2025');

    // False-positive safety: client names & regular -fy/-ay words stay intact
    for (const safeStem of ['Kumar26', 'Arjun26', 'Rajan26', 'codec26', 'verify25-26', 'holiday25-26']) {
      expect(
        formatOriginalFileName(safeStem, {
          format: 'smart',
          separator: 'preserve',
          stripPeriod: true,
        })
      ).toBe(safeStem.charAt(0).toUpperCase() + safeStem.slice(1).toLowerCase());
    }
  });
});
