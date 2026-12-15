import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { undoTransactionBatch } from '../electron/fs-executor';
import { PreviewBufferCache } from '../electron/preview-cache';
import { WorkspaceAccessGuard } from '../electron/security';
import {
  createBaseFolderProfile,
  deleteBaseFolderProfile,
  getFinalBaseDir,
  loadDraftState,
  loadHistory,
  saveDraftState,
  saveWorkspace,
  WorkspaceRootMissingError,
} from '../electron/store';
import {
  finalizeVirtualDraftToBase,
  readExplorerItemPreview,
} from '../electron/temp-explorer';
import {
  addClassNode,
  createDefaultWorkspace,
  resolveEffectivePatterns,
  resolveNodeFolderSegments,
} from '../src/core/hierarchy';
import {
  applyImportMergePlan,
  buildImportMergePlan,
  detectImportProgress,
  type ScannedImportDir,
  type ScannedImportFile,
  type ScannedImportTree,
} from '../src/core/importDetect';
import { formatOriginalFileName } from '../src/core/origFormat';
import { extractExistingMaxSeq, sanitizeWindowsName } from '../src/core/pattern';
import { extractPeriodFromText } from '../src/core/period';
import {
  buildSuggestedFileStem,
  computeDeckRouteSuggestions,
  stripNodeIndexPrefixFromOrig,
} from '../src/core/routing';
import type { SchemaBlock, StagedFile } from '../src/core/types';
import {
  createEmptyVirtualDraft,
  previewStagedRouteTargets,
} from '../src/core/virtualDraft';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mkScanFile(name: string, relPath: string, sourcePath: string): ScannedImportFile {
  const dotIdx = name.lastIndexOf('.');
  return {
    name,
    stem: dotIdx > 0 ? name.slice(0, dotIdx) : name,
    ext: dotIdx > 0 ? name.slice(dotIdx) : '',
    relPath,
    sourcePath,
    sizeBytes: 120,
    mtimeMs: 1_700_000_000_000,
  };
}

function mkScanDir(
  name: string,
  relPath: string,
  files: ScannedImportFile[] = [],
  subdirs: ScannedImportDir[] = []
): ScannedImportDir {
  return {
    name,
    relPath,
    absPath: relPath ? `L:\\Import\\${relPath.replace(/\//g, '\\')}` : 'L:\\Import',
    files,
    subdirs,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('comprehensive audit regressions — core engine', () => {
  it('handles prototype-keyed node names (constructor) in previewStagedRouteTargets and empty customFolderBlocks in hierarchy', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ctor-node',
      index: 1,
      name: 'constructor',
      schemaId: null,
      fieldValues: { name: 'constructor' },
      customFolderBlocks: [],
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree[0].customFolderBlocks = [];

    expect(resolveEffectivePatterns(ws, 'ctor-node').folderPattern).toBe(
      ws.defaultFolderPattern
    );
    expect(resolveNodeFolderSegments(ws, 'ctor-node')).toEqual(['1. constructor']);

    // Custom schema putting bare field `name` directly -> targetRelDir === "constructor"
    ws.schemas = [
      {
        ...ws.schemas[0],
        folderLevels: [
          {
            id: 'lvl-1',
            levelName: 'Category',
            blocks: [{ id: 'fld-1', kind: 'field', key: 'name', label: 'Name' }],
            sampleValues: { name: 'Category' },
          },
        ],
      },
    ];
    expect(resolveNodeFolderSegments(ws, 'ctor-node')).toEqual(['constructor']);

    const file: StagedFile = {
      id: 'f1',
      sourcePath: 'L:\\In\\report.pdf',
      originalName: 'report',
      ext: '.pdf',
      targetNodeId: 'ctor-node',
      sizeBytes: 100,
      mtimeMs: 1,
    };

    const preview = previewStagedRouteTargets(
      createEmptyVirtualDraft(),
      ws,
      [file],
      { f1: 'ctor-node' },
      { Constructor: ['1.1_existing.pdf'] }
    );
    expect(preview.f1.targetRelDir).toBe('constructor');
    expect(preview.f1.targetFileName).toBe('1.2_report.pdf');
  });

  it('enforces Windows reserved-name and length rules on sanitizeWindowsName fallback values', () => {
    expect(sanitizeWindowsName('   ', 'CON')).toBe('CON_');
    expect(sanitizeWindowsName('***', 'nul.txt')).toBe('---');
    expect(sanitizeWindowsName('...', 'nul.txt')).toBe('nul_.txt');
    expect(sanitizeWindowsName(`${'.'.repeat(245)}.txt`, 'PRN')).toBe('PRN_');
    const longFallback = `${'a'.repeat(260)}.pdf`;
    const sanitized = sanitizeWindowsName('   ', longFallback);
    expect(sanitized.length).toBeLessThanOrEqual(240);
    expect(sanitized.endsWith('.pdf')).toBe(true);
  });

  it('prevents blank optional slots before {seq} from capturing {orig} digits and falls back across delimiter switches', () => {
    const blocksWithOptField: SchemaBlock[] = [
      { id: 'n', kind: 'number', padding: 1 },
      { id: 't1', kind: 'text', value: '-' },
      { id: 'f', kind: 'field', key: 'tag', label: 'Tag' },
      { id: 't2', kind: 'text', value: '_' },
      { id: 's', kind: 'seq', padding: 2 },
      { id: 't3', kind: 'text', value: '_' },
      { id: 'o', kind: 'orig' },
    ];
    expect(
      extractExistingMaxSeq(['1_03_my_99_report.pdf'], '1', blocksWithOptField, '.')
    ).toBe(3);
    expect(
      extractExistingMaxSeq(['1_my_99_report.pdf'], '1', blocksWithOptField, '.')
    ).toBe(0);
    expect(
      extractExistingMaxSeq(['1-2026_03_my_99_report.pdf'], '1', blocksWithOptField, '.')
    ).toBe(3);

    const blocksWithPeriod: SchemaBlock[] = [
      { id: 'n', kind: 'number', padding: 1 },
      { id: 't1', kind: 'text', value: '_' },
      { id: 'p', kind: 'period', style: 'dash' },
      { id: 't2', kind: 'text', value: '_' },
      { id: 's', kind: 'seq', padding: 2 },
    ];
    expect(
      extractExistingMaxSeq(['1_Apr-26_04.pdf', '1_FY25-26_06.pdf'], '1', blocksWithPeriod, '.')
    ).toBe(6);

    const switchedDelimiterBlocks: SchemaBlock[] = [
      { id: 'n', kind: 'number', padding: 1 },
      { id: 't1', kind: 'text', value: '-' },
      { id: 'o', kind: 'orig' },
    ];
    expect(
      extractExistingMaxSeq(
        ['1.1_05_old.pdf', '1.1.7', '1.10.99_other.pdf'],
        '1.1',
        switchedDelimiterBlocks,
        '.'
      )
    ).toBe(7);
  });

  it('tightens period extraction boundaries, FY/H1/Quarter anchors, glued range guards, and po/so boundaries', () => {
    expect(extractPeriodFromText('shopify25-26')).toBeNull();
    expect(extractPeriodFromText('holiday25-26')).toBeNull();
    expect(extractPeriodFromText('alsomay26')).toBeNull();
    expect(formatOriginalFileName('alsomay26', { format: 'smart', stripPeriod: true })).toBe(
      'Alsomay26'
    );

    const gstFallback = extractPeriodFromText('gstfy26_01');
    expect(gstFallback?.token).toBe('FY26');
    expect(gstFallback?.spans).toEqual([[3, 7]]);

    const h1 = extractPeriodFromText('H1_2026_01');
    expect(h1?.token).toBe('H1-26');
    expect(h1?.spans).toEqual([[0, 7]]);

    const fy05 = extractPeriodFromText('Return_FY05_01');
    expect(fy05?.token).toBe('FY05');
    expect(fy05?.spans).toEqual([[7, 11]]);

    const qWrongCentury = extractPeriodFromText('Q1_FY2025-1926');
    expect(qWrongCentury?.parsed.kind).toBe('quarter');
    if (qWrongCentury?.parsed.kind === 'quarter') {
      expect(qWrongCentury.parsed.yy2).toBeUndefined();
    }

    const camelRange = extractPeriodFromText('Jan-Mar26Budget');
    expect(camelRange?.token).toBe('Jan-Mar26');
    expect(extractPeriodFromText('15-May-26pcs')).toBeNull();
    expect(extractPeriodFromText('May_26th')).toBeNull();
    expect(extractPeriodFromText('gstfy26pcs')).toBeNull();
  });

  it('keeps trailing DMY dates attached on indexed files and preserves short acronyms IT/CA in smart stems', () => {
    expect(stripNodeIndexPrefixFromOrig('1.1_15-05-2026_stmt', [1, 1])).toBe(
      '15-05-2026_stmt'
    );

    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'root-1',
      index: 1,
      name: 'Banking',
      schemaId: 'schema-default',
      fieldValues: { name: 'Banking' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'root-1', {
      id: 'leaf-1-1',
      index: 1,
      name: 'SBI',
      schemaId: null,
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'audits',
      index: 2,
      name: 'Audits',
      schemaId: 'schema-default',
      fieldValues: { name: 'Audits' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'certs',
      index: 3,
      name: 'Certificates',
      schemaId: 'schema-default',
      fieldValues: { name: 'Certificates' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const dmyIndexed: StagedFile = {
      id: 'dmy1',
      sourcePath: 'L:\\In\\1.1_15-05-2026_stmt.pdf',
      originalName: '1.1_15-05-2026_stmt',
      ext: '.pdf',
      targetNodeId: '',
      sizeBytes: 100,
      mtimeMs: 1,
    };
    const sug = computeDeckRouteSuggestions([dmyIndexed], ws.tree, '.');
    expect(sug.dmy1).toMatchObject({
      nodeId: 'leaf-1-1',
      parsedSeq: undefined,
      cleanedOrig: '15-05-2026_stmt',
    });

    const itStem = buildSuggestedFileStem({
      originalName: 'it_checklist_fy26',
      ext: '.pdf',
      pathNames: ['Audits'],
      nodeName: 'Audits',
      confidence: 'high',
    });
    expect(itStem?.suggestedOrig).toContain('IT');

    const caStem = buildSuggestedFileStem({
      originalName: 'ca_final_report',
      ext: '.pdf',
      pathNames: ['Certificates'],
      nodeName: 'Certificates',
      confidence: 'high',
    });
    expect(caStem?.suggestedOrig).toContain('CA');
  });

  it('keeps single-branch preview/apply IDs, unresolved child conflicts, missing targetParentId, mixed-sep promotion, and extensionless seq aligned', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    ws.codeSeparator = '.';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'import-node:__root__',
      index: 1,
      name: 'Existing Finance',
      schemaId: 'schema-default',
      fieldValues: { name: 'Existing Finance' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const singleScan: ScannedImportTree = {
      root: mkScanDir(
        '2. Operations',
        '',
        [],
        [
          mkScanDir('2.1 Fleet', '2.1 Fleet', [
            mkScanFile('2.1-1_mixed_sep.pdf', '2.1 Fleet/2.1-1_mixed_sep.pdf', 'L:\\Imp\\2.1 Fleet\\2.1-1_mixed_sep.pdf'),
            mkScanFile('2.1.2_trucks.pdf', '2.1 Fleet/2.1.2_trucks.pdf', 'L:\\Imp\\2.1 Fleet\\2.1.2_trucks.pdf'),
          ]),
          mkScanDir('2.1 Payroll', '2.1 Payroll', [
            mkScanFile('2.1.1_staff.pdf', '2.1 Payroll/2.1.1_staff.pdf', 'L:\\Imp\\2.1 Payroll\\2.1.1_staff.pdf'),
          ]),
        ]
      ),
      scanIssues: [],
    };

    const promoFileId = 'import-file:2.1 Fleet/2.1-1_mixed_sep.pdf';
    const detected = detectImportProgress(singleScan, {
      modeOverride: 'single-branch',
      promotedFileIds: [promoFileId],
    });
    const promotedRef = detected.referencedFiles.find((f) => f.id === promoFileId);
    expect(promotedRef?.hasMixedSeparator).toBe(true);

    // Missing targetParentId falls back cleanly to root in BOTH preview and apply,
    // and allocated child conflictId matches across preview and apply even though `import-node:__root__` already exists!
    const plan = buildImportMergePlan(detected, ws, createEmptyVirtualDraft(), {}, {
      targetParentId: 'deleted-parent-id',
      defaultClassResolution: 'reindex',
    });
    expect(plan.treePreview.some((n) => n.name === 'Operations')).toBe(true);
    expect(plan.classConflicts.length).toBeGreaterThanOrEqual(1);
    const intraChildConflict = plan.classConflicts.find(
      (c) => c.existingNode.name === 'Fleet' && c.importedNode.name === 'Payroll'
    );
    expect(intraChildConflict).toBeDefined();

    const appliedMixed = applyImportMergePlan(
      plan,
      {},
      ws,
      createEmptyVirtualDraft()
    );
    expect(
      appliedMixed.nextDraft.files.some(
        (f) => f.relPath === '2. Operations/2.1 Fleet/2.1.1_mixed_sep.pdf'
      )
    ).toBe(true);

    // Extensionless existing file '2.1' sequence extraction does not corrupt `.5` as an extension
    const wsExtLess = createDefaultWorkspace('L:\\Vault');
    wsExtLess.baseFolderName = 'Vault';
    wsExtLess.tree = addClassNode(wsExtLess.tree, null, {
      id: 'ops',
      index: 2,
      name: 'Operations',
      schemaId: 'schema-default',
      fieldValues: { name: 'Operations' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const extLessScan: ScannedImportTree = {
      root: mkScanDir('2. Operations', '', [
        mkScanFile('2.5_incoming.pdf', '2.5_incoming.pdf', 'L:\\Imp\\2.5_incoming.pdf'),
      ]),
      scanIssues: [],
    };
    const detExtLess = detectImportProgress(extLessScan, { modeOverride: 'single-branch' });
    const conflictPlan = buildImportMergePlan(
      detExtLess,
      wsExtLess,
      createEmptyVirtualDraft(),
      { '2. operations': [{ name: '2.5', absPath: 'L:\\Vault\\Vault\\2. Operations\\2.5', isDir: false }] }
    );
    expect(conflictPlan.fileConflicts).toHaveLength(1);
    const appliedExt = applyImportMergePlan(
      conflictPlan,
      { fileResolutions: { [conflictPlan.fileConflicts[0].conflictId]: 'resequence' } },
      wsExtLess,
      createEmptyVirtualDraft(),
      { '2. operations': [{ name: '2.5', absPath: 'L:\\Vault\\Vault\\2. Operations\\2.5', isDir: false }] }
    );
    expect(appliedExt.nextDraft.files[0].relPath).toBe('2. Operations/2.6_incoming.pdf');
  });
});

describe('comprehensive audit regressions — electron storage & security', () => {
  it('PreviewBufferCache.clear() prevents stale in-flight reads from deleting newer concurrent entries', async () => {
    const tmp = await makeTempDir('referencer-cache-clear-');
    const file = path.join(tmp, 'sample.pdf');
    await fs.writeFile(file, Buffer.from('first-payload'));
    const stat = await fs.stat(file);

    const cache = new PreviewBufferCache();
    let releaseFirstRead!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });

    const origReadFile = fs.readFile.bind(fs);
    let callIdx = 0;
    vi.spyOn(fs, 'readFile').mockImplementation(async (p, ...rest) => {
      callIdx += 1;
      if (callIdx === 1) {
        await gate;
      }
      return origReadFile(p, ...(rest as []));
    });

    const p1 = cache.getOrRead(file, stat.size, stat.mtimeMs);
    cache.clear();
    const p2 = cache.getOrRead(file, stat.size, stat.mtimeMs);
    releaseFirstRead();

    await Promise.all([p1, p2]);
    expect(cache.getCached(file, stat.size, stat.mtimeMs)?.toString()).toBe('first-payload');
  });

  it('rejects writes to missing workspace roots and unknown base folder profiles; revokes deleted roots in WorkspaceAccessGuard', async () => {
    const tmp = await makeTempDir('referencer-store-guard-');
    const missingRoot = path.join(tmp, 'GoneRoot');
    const wsMissing = createDefaultWorkspace(missingRoot);

    await expect(saveWorkspace(wsMissing)).rejects.toBeInstanceOf(
      WorkspaceRootMissingError
    );
    await expect(
      saveDraftState(missingRoot, createEmptyVirtualDraft())
    ).rejects.toBeInstanceOf(WorkspaceRootMissingError);
    await expect(fs.access(missingRoot)).rejects.toThrow();

    const realRoot = path.join(tmp, 'LiveRoot');
    await fs.mkdir(realRoot);
    const created = await createBaseFolderProfile(realRoot, 'Alpha');
    await expect(
      saveDraftState(realRoot, createEmptyVirtualDraft(), 'deleted-profile')
    ).rejects.toThrow(/not found/i);
    await expect(loadHistory(realRoot, 'deleted-profile')).rejects.toThrow(/not found/i);
    await expect(loadDraftState(realRoot, 'deleted-profile')).rejects.toThrow(/not found/i);

    await deleteBaseFolderProfile(realRoot, created.activeBaseId!);
    await expect(
      saveDraftState(realRoot, createEmptyVirtualDraft(), created.activeBaseId!)
    ).rejects.toThrow(/not found/i);

    const guard = new WorkspaceAccessGuard();
    guard.authorizeRoot(realRoot);
    await guard.assertAuthorizedRoot(realRoot);
    guard.unauthorizeRoot(realRoot);
    await expect(guard.assertAuthorizedRoot(realRoot)).rejects.toThrow(/Unauthorized/);
  });

  it('blocks unsafe Windows relative paths (ADS, reserved names), keeps canonical duplicate sources intact during finalize move, and blocks UNC ancestor restore in undo', async () => {
    const tmp = await makeTempDir('referencer-fs-audit-');
    const wsRoot = path.join(tmp, 'WsRoot');
    const inbox = path.join(tmp, 'Inbox');
    await fs.mkdir(wsRoot, { recursive: true });
    await fs.mkdir(inbox, { recursive: true });

    let ws = createDefaultWorkspace(wsRoot);
    ws.baseFolderName = 'Vault';
    await saveWorkspace(ws);
    await fs.mkdir(getFinalBaseDir(wsRoot, 'Vault'), { recursive: true });

    // Unsafe Windows relative paths in preview/resolveScopedPath are blocked before touching disk
    await expect(
      readExplorerItemPreview(ws, 'doc.txt::$DATA', 'finalized')
    ).rejects.toThrow(/Unsafe filename/);
    await expect(
      readExplorerItemPreview(ws, 'CON.txt', 'finalized')
    ).rejects.toThrow(/Reserved Windows/);

    // Duplicate aliases to the same source file during finalize(mode: 'move')
    const srcFile = path.join(inbox, 'shared.txt');
    await fs.writeFile(srcFile, 'important-data');
    const aliasPath = path.join(inbox, '..', 'Inbox', 'shared.txt');

    const res = await finalizeVirtualDraftToBase(ws, 'move', {
      dirs: ['1. Docs'],
      files: [
        {
          relPath: '1. Docs/1.1_copy1.txt',
          sourcePath: srcFile,
        },
        {
          relPath: '1. Docs/1.2_copy2.txt',
          sourcePath: aliasPath,
        },
      ],
    });
    expect(res.skipped).toEqual([]);
    expect(res.batch?.items.map((i) => i.mode)).toEqual(['copy', 'move']);
    await expect(fs.access(srcFile)).rejects.toThrow();

    // Inject an ancestor-UNC realpath response during undo and confirm undo refuses it safely
    const origRealpath = fs.realpath.bind(fs);
    vi.spyOn(fs, 'realpath').mockImplementation(async (p, ...rest) => {
      if (String(p).toLowerCase() === inbox.toLowerCase()) {
        return '\\\\evil-share\\share\\Inbox';
      }
      return origRealpath(p, ...(rest as []));
    });

    await expect(
      undoTransactionBatch(wsRoot, res.batch!.id, ws.activeBaseId)
    ).rejects.toThrow(/UNC/i);
  });
});
