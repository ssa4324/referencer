import { describe, expect, it } from 'vitest';
import { addClassNode, createDefaultWorkspace } from '../src/core/hierarchy';
import {
  applyImportMergePlan,
  buildImportMergePlan,
  detectImportProgress,
  inspectBaseFolderClassCandidates,
  parseIndexedFolderName,
  type ScannedImportDir,
  type ScannedImportFile,
  type ScannedImportTree,
} from '../src/core/importDetect';
import {
  createEmptyVirtualDraft,
  stageFilesIntoVirtualDraft,
} from '../src/core/virtualDraft';

function mkFile(
  relPath: string,
  sourcePath = `L:\\ImportSrc\\${relPath.replace(/\//g, '\\')}`,
  sizeBytes = 1024,
  mtimeMs = 1700000000000
): ScannedImportFile {
  const parts = relPath.split('/');
  const name = parts[parts.length - 1];
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return {
    name,
    stem,
    ext,
    relPath,
    sourcePath,
    sizeBytes,
    mtimeMs,
  };
}

function mkDir(
  name: string,
  relPath: string,
  files: ScannedImportFile[] = [],
  subdirs: ScannedImportDir[] = [],
  absPath = `L:\\ImportSrc\\${relPath.replace(/\//g, '\\')}`
): ScannedImportDir {
  return { name, relPath, absPath, files, subdirs };
}

describe('importDetect engine', () => {
  it('parses folder prefixes with ., -, _, space delimiters, zero-padding, and rejects years/dates/mixed seps', () => {
    expect(parseIndexedFolderName('4. Finance accounts')).toEqual({
      segments: [4],
      segmentPaddings: [1],
      code: '4',
      codeSeparator: null,
      delimiterAfterCode: '. ',
      name: 'Finance accounts',
    });

    expect(parseIndexedFolderName('04_Finance')).toEqual({
      segments: [4],
      segmentPaddings: [2],
      code: '04',
      codeSeparator: null,
      delimiterAfterCode: '_',
      name: 'Finance',
    });

    expect(parseIndexedFolderName('4-1 Bank')).toEqual({
      segments: [4, 1],
      segmentPaddings: [1, 1],
      code: '4-1',
      codeSeparator: '-',
      delimiterAfterCode: ' ',
      name: 'Bank',
    });

    expect(parseIndexedFolderName('4.1.1 SBI')).toEqual({
      segments: [4, 1, 1],
      segmentPaddings: [1, 1, 1],
      code: '4.1.1',
      codeSeparator: '.',
      delimiterAfterCode: ' ',
      name: 'SBI',
    });

    // Reject 4-digit years, date-like prefixes, ordinal text, and mixed internal separators
    expect(parseIndexedFolderName('2026 Audits')).toBeNull();
    expect(parseIndexedFolderName('1999 Archive')).toBeNull();
    expect(parseIndexedFolderName('2025-26 GST')).toBeNull();
    expect(parseIndexedFolderName('2026-04-01')).toBeNull();
    expect(parseIndexedFolderName('4.1.2026 Audits')).toBeNull();
    expect(parseIndexedFolderName('4.1-2 Mixed')).toBeNull();
    expect(parseIndexedFolderName('4th Quarter')).toBeNull();
    expect(parseIndexedFolderName('To Sort')).toBeNull();
  });

  it('detects single-branch sparse hierarchy, untrusted subtrees, non-leaf files, leaf files, and misplaced hints', () => {
    const tree: ScannedImportTree = {
      root: mkDir(
        '4. Finance accounts',
        '',
        [
          mkFile('loose_in_non_leaf.pdf'),
          mkFile('4.3.2_misplaced_in_root.pdf'),
        ],
        [
          mkDir('4.1 Bank', '4.1 Bank', [
            mkFile('4.1/4.1.1_sbi_stmt.pdf'),
            mkFile('4.1/4.1.002_hdfc.pdf'),
            mkFile('4.1/4.1.3.pdf'),
            mkFile('4.1/4.1-4_mixed.pdf'),
            mkFile('4.1/4-1.5_mixed_prefix.pdf'),
            mkFile('4.1/4.1.2026_scan.pdf'),
            mkFile('4.1/4.3.1_wrong_leaf.pdf'),
            mkFile('4.1/unindexed_notes.txt'),
          ]),
          mkDir('4.3 Tax', '4.3 Tax', [
            mkFile('4.3/4.3.1_gst_return.pdf'),
          ]),
          // Untrusted subtrees:
          mkDir('To Sort', 'To Sort', [mkFile('To Sort/random.pdf')], [
            mkDir('4.9 NestedInsideUntrusted', 'To Sort/4.9 NestedInsideUntrusted', [
              mkFile('To Sort/4.9 NestedInsideUntrusted/4.1.9_misplaced.pdf'),
            ]),
          ]),
          mkDir('1. Bank', '1. Bank', [mkFile('1. Bank/1.1_wrong_prefix.pdf')]),
          mkDir('4.1.2 DeepSkip', '4.1.2 DeepSkip', [
            mkFile('4.1.2 DeepSkip/4.1.2.1_skipped.pdf'),
          ]),
          mkDir('4-2 MixedSep', '4-2 MixedSep', [
            mkFile('4-2 MixedSep/4-2-1_dash.pdf'),
          ]),
          mkDir('2026 Audits', '2026 Audits', [
            mkFile('2026 Audits/audit.pdf'),
          ]),
        ]
      ),
      scanIssues: [],
    };

    const result = detectImportProgress(tree);

    expect(result.mode).toBe('single-branch');
    expect(result.rootNodes).toHaveLength(1);
    expect(result.rootNodes[0].index).toBe(4);
    expect(result.rootNodes[0].name).toBe('Finance accounts');
    // Sparse children 4.1 and 4.3 preserved
    expect(result.rootNodes[0].children.map((c) => `${c.code}:${c.name}`)).toEqual([
      '4.1:Bank',
      '4.3:Tax',
    ]);
    expect(result.untrustedSubtrees).toHaveLength(5);

    // Referenced files: 4.1.1, 4.1.002, 4.1.3 (borderline), 4.3.1
    expect(result.referencedFiles.map((f) => f.name).sort()).toEqual([
      '4.1.002_hdfc.pdf',
      '4.1.1_sbi_stmt.pdf',
      '4.1.3.pdf',
      '4.3.1_gst_return.pdf',
    ]);
    const noOrig = result.referencedFiles.find((f) => f.name === '4.1.3.pdf')!;
    expect(noOrig.isBorderline).toBe(true);
    expect(noOrig.borderlineReason).toBe('missing-original-name');

    // Deck classification reasons
    const deckByName = new Map(result.deckFiles.map((f) => [f.name, f]));
    expect(deckByName.get('loose_in_non_leaf.pdf')?.reason).toBe('non-leaf-folder');
    expect(deckByName.get('4.3.2_misplaced_in_root.pdf')?.reason).toBe('misplaced');
    expect(deckByName.get('4.3.2_misplaced_in_root.pdf')?.suggestedNodeCode).toBe('4.3');
    expect(deckByName.get('4.1-4_mixed.pdf')?.reason).toBe('mixed-separator');
    expect(deckByName.get('4-1.5_mixed_prefix.pdf')?.reason).toBe('mixed-separator');
    expect(deckByName.get('4.1.2026_scan.pdf')?.reason).toBe('date-like-prefix');
    expect(deckByName.get('4.3.1_wrong_leaf.pdf')?.reason).toBe('misplaced');
    expect(deckByName.get('4.3.1_wrong_leaf.pdf')?.suggestedNodeCode).toBe('4.3');
    expect(deckByName.get('unindexed_notes.txt')?.reason).toBe('unindexed-name');
    expect(deckByName.get('random.pdf')?.reason).toBe('untrusted-subfolder');
    expect(deckByName.get('4.1.9_misplaced.pdf')?.reason).toBe('untrusted-subfolder');
    expect(deckByName.get('4.1.9_misplaced.pdf')?.suggestedNodeCode).toBe('4.1');
    expect(deckByName.get('1.1_wrong_prefix.pdf')?.reason).toBe('untrusted-subfolder');
    expect(deckByName.get('4.1.2.1_skipped.pdf')?.reason).toBe('untrusted-subfolder');
    expect(deckByName.get('4-2-1_dash.pdf')?.reason).toBe('untrusted-subfolder');
    expect(deckByName.get('audit.pdf')?.reason).toBe('untrusted-subfolder');
  });

  it('supports org-root mode, rootIndexOverride, demotions, and leaf promotions cleanly', () => {
    const tree: ScannedImportTree = {
      root: mkDir(
        'OrgVault',
        '',
        [mkFile('vault_readme.txt')],
        [
          mkDir('01_Legal', '01_Legal', [
            mkFile('01_Legal/1.01-contract.pdf'),
            mkFile('01_Legal/1.02-nda.pdf'),
            mkFile('01_Legal/1-03-mixed.pdf'),
          ]),
          mkDir('04_Finance', '04_Finance', [
            mkFile('04_Finance/4.01-ledger.pdf'),
          ]),
          mkDir('Archive', 'Archive', [mkFile('Archive/old.pdf')]),
        ]
      ),
      scanIssues: [],
    };

    const initial = detectImportProgress(tree);
    expect(initial.mode).toBe('org-root');
    expect(initial.rootNodes.map((n) => `${n.index}:${n.name}`)).toEqual([
      '1:Legal',
      '4:Finance',
    ]);
    expect(initial.inferredSchema.fileBlocks).toEqual([
      expect.objectContaining({ kind: 'number', padding: 1 }),
      expect.objectContaining({ kind: 'text', value: '-' }),
      expect.objectContaining({ kind: 'orig' }),
    ]);

    const mixedFile = initial.deckFiles.find((f) => f.name === '1-03-mixed.pdf')!;
    const ndaFile = initial.referencedFiles.find((f) => f.name === '1.02-nda.pdf')!;
    const financeNode = initial.rootNodes.find((n) => n.name === 'Finance')!;
    expect(mixedFile.promotable).toBe(true);

    // Re-evaluate with promoted leaf file, demoted file, and demoted class node
    const overridden = detectImportProgress(tree, {
      promotedFileIds: [mixedFile.id],
      demotedFileIds: [ndaFile.id],
      demotedNodeIds: [financeNode.id],
    });

    expect(overridden.rootNodes.map((n) => n.name)).toEqual(['Legal']);
    expect(overridden.referencedFiles.map((f) => f.name).sort()).toEqual([
      '1-03-mixed.pdf',
      '1.01-contract.pdf',
    ]);
    const promotedRef = overridden.referencedFiles.find(
      (f) => f.name === '1-03-mixed.pdf'
    )!;
    expect(promotedRef.promotedByUser).toBe(true);

    const demotedFiles = overridden.deckFiles.filter(
      (f) => f.reason === 'demoted-by-user'
    );
    expect(demotedFiles.map((f) => f.name).sort()).toEqual([
      '1.02-nda.pdf',
      '4.01-ledger.pdf',
    ]);

    // Single-branch rootIndexOverride + targetParentId
    const singleBranch: ScannedImportTree = {
      root: mkDir('4.1 Bank', '', [mkFile('4.1.1_stmt.pdf')]),
      scanIssues: [],
    };
    const retargeted = detectImportProgress(singleBranch, {
      rootIndexOverride: 7,
      targetParentId: 'ws-parent',
    });
    expect(retargeted.targetParentId).toBe('ws-parent');
    expect(retargeted.rootNodes[0].index).toBe(7);
    expect(retargeted.rootNodes[0].code).toBe('7');
    expect(retargeted.referencedFiles[0].diskNodeCode).toBe('4.1');
    expect(retargeted.referencedFiles[0].seq).toBe(1);
  });

  it('plans and applies Git-like merges, class/file conflicts, self-skips, deck dedupe, and maxSeq+1 continuation', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    // Existing: 1. Legal (no conflict), 4. Operations (conflicts with 4. Finance),
    // and 2. HR -> 2.1 Payroll (merges with 2. HR -> 2.1 Payroll)
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-1',
      index: 1,
      name: 'Legal',
      schemaId: 'schema-default',
      fieldValues: { name: 'Legal' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-2',
      index: 2,
      name: 'HR',
      schemaId: 'schema-default',
      fieldValues: { name: 'HR' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'ws-2', {
      id: 'ws-2-1',
      index: 1,
      name: 'Payroll',
      fieldValues: { name: 'Payroll' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-4',
      index: 4,
      name: 'Operations',
      schemaId: 'schema-default',
      fieldValues: { name: 'Operations' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const draft = createEmptyVirtualDraft();
    draft.files.push({
      id: 'existing-draft-1',
      relPath: '2. HR/2.1 Payroll/2.1.1_existing.pdf',
      sourcePath: 'L:\\Inbox\\existing.pdf',
      targetNodeId: 'ws-2-1',
      originalName: 'existing',
      ext: '.pdf',
      sizeBytes: 100,
      mtimeMs: 1700000000000,
      manuallyEdited: false,
    });

    const finalizedEntriesByDir = {
      '2. HR/2.1 Payroll': [
        {
          name: '2.1.2_already_finalized.pdf',
          absPath: 'L:\\Vault\\Base\\2. HR\\2.1 Payroll\\2.1.2_already_finalized.pdf',
        },
      ],
    };

    const scanned: ScannedImportTree = {
      root: mkDir('OrgVault', '', [], [
        mkDir('2. HR', '2. HR', [], [
          mkDir('2.1 Payroll', '2. HR/2.1 Payroll', [
            // Collides seq=1 with draft file -> resequence
            mkFile('2. HR/2.1 Payroll/2.1.1_new_collide.pdf', 'L:\\Src\\collide1.pdf'),
            // Already finalized at exact disk path -> self-skip
            mkFile(
              '2. HR/2.1 Payroll/2.1.2_already_finalized.pdf',
              'L:\\Vault\\Base\\2. HR\\2.1 Payroll\\2.1.2_already_finalized.pdf'
            ),
            // Clean new file at seq=05 -> preserved with manuallyEdited=true
            mkFile('2. HR/2.1 Payroll/2.1.05_bonus.pdf', 'L:\\Src\\bonus.pdf'),
            // Unindexed -> deck (one will be duplicate of existingDeckPaths)
            mkFile('2. HR/2.1 Payroll/loose_deck.pdf', 'L:\\Src\\loose_deck.pdf'),
            mkFile('2. HR/2.1 Payroll/dup_deck.pdf', 'L:\\Src\\dup_deck.pdf'),
          ]),
        ]),
        // Class conflict with 4. Operations
        mkDir('4. Finance', '4. Finance', [
          mkFile('4. Finance/4.01_budget.pdf', 'L:\\Src\\budget.pdf'),
        ]),
      ]),
      scanIssues: [],
    };

    const detection = detectImportProgress(scanned);
    const plan = buildImportMergePlan(
      detection,
      ws,
      draft,
      finalizedEntriesByDir
    );

    expect(plan.treePreview.map((n) => `${n.index}:${n.status}:${n.name}`)).toEqual([
      '1:existing:Legal',
      '2:merge:HR',
      '4:conflict:Operations',
    ]);
    expect(plan.classConflicts).toHaveLength(1);
    expect(plan.classConflicts[0].suggestedReindex).toBe(5);
    expect(plan.fileConflicts).toHaveLength(1);
    expect(plan.fileConflicts[0].reason).toBe('seq-collision');
    expect(plan.alreadyFinalizedSkipCount).toBe(1);
    expect(plan.unresolvedConflictCount).toBe(2);

    // Apply with reindex for class 4 -> 5. Finance, and resequence for colliding 2.1.1
    const applied = applyImportMergePlan(
      plan,
      {
        classResolutions: { [plan.classConflicts[0].conflictId]: 'reindex' },
        fileResolutions: { [plan.fileConflicts[0].conflictId]: 'resequence' },
      },
      ws,
      draft,
      finalizedEntriesByDir,
      ['L:\\Src\\dup_deck.pdf']
    );

    expect(applied.appliedSummary.reindexedClassCount).toBe(1);
    expect(applied.appliedSummary.skippedAlreadyFinalizedCount).toBe(1);
    expect(applied.appliedSummary.resequencedFileCount).toBe(1);
    expect(applied.appliedSummary.duplicateDeckFileCount).toBe(1);
    expect(applied.postIssues).toEqual([
      { path: 'L:\\Src\\dup_deck.pdf', reason: 'duplicate-in-deck' },
    ]);

    // Inferred schema attached ONLY to newly created imported root (5. Finance), NOT workspace.defaultSchemaId
    expect(applied.nextWorkspace.defaultSchemaId).toBe(ws.defaultSchemaId);
    const financeNode = applied.nextWorkspace.tree.find((n) => n.index === 5)!;
    expect(financeNode.name).toBe('Finance');
    expect(financeNode.schemaId).toBe(detection.inferredSchema.id);
    const existingLegal = applied.nextWorkspace.tree.find((n) => n.index === 1)!;
    expect(existingLegal.schemaId).toBe('schema-default');

    // Staged files normalize leading zeros (2.1.05_bonus.pdf -> 2.1.5_bonus.pdf) while keeping value seq=5;
    // colliding 2.1.1_new_collide.pdf resequences to 2.1.6 (max of kept seqs + 1),
    // so staging a fresh file into 2.1 Payroll continues at maxSeq + 1 = 7!
    const bonusFile = applied.nextDraft.files.find((f) =>
      f.relPath.endsWith('2.1.5_bonus.pdf')
    )!;
    expect(bonusFile).toBeDefined();
    expect(bonusFile.manuallyEdited).toBe(true);

    const nextStaged = stageFilesIntoVirtualDraft(
      applied.nextDraft,
      applied.nextWorkspace,
      [
        {
          id: 'new-stage-1',
          sourcePath: 'L:\\Inbox\\fresh.pdf',
          originalName: 'fresh',
          ext: '.pdf',
          targetNodeId: 'ws-2-1',
          sizeBytes: 50,
          mtimeMs: 1700000000000,
        },
      ],
      'ws-2-1',
      ['2.1.2_already_finalized.pdf']
    );
    const stagedFresh = nextStaged.nextState.files.find(
      (f) => f.id === 'new-stage-1'
    )!;
    expect(stagedFresh.relPath).toBe('2. HR/2.1 Payroll/2.1.7_fresh.pdf');
    expect(applied.addedDeckFiles.map((d) => d.originalName)).toEqual(['loose_deck']);
  });

  it('handles class replace/merge/to-deck, file skip/to-deck, and separator mismatch convert/switch-workspace', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.codeSeparator = '.';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-4',
      index: 4,
      name: 'OldName',
      schemaId: 'schema-default',
      fieldValues: { name: 'OldName' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const scanned: ScannedImportTree = {
      root: mkDir('4. Finance', '', [], [
        mkDir('4-1 Bank', '4-1 Bank', [
          mkFile('4-1 Bank/4-1-1_stmt.pdf', 'L:\\Src\\s1.pdf'),
          mkFile('4-1 Bank/4-1-2_stmt.pdf', 'L:\\Src\\s2.pdf'),
        ]),
      ]),
      scanIssues: [],
    };

    const detection = detectImportProgress(scanned);
    expect(detection.inferredCodeSeparator).toBe('-');

    const draft = createEmptyVirtualDraft();
    const plan = buildImportMergePlan(
      detection,
      ws,
      draft,
      {
        '4. Finance/4.1 Bank': ['4.1.1_existing.pdf'],
      },
      { defaultClassResolution: 'replace' }
    );

    expect(plan.separatorMismatch).toEqual({
      workspaceSeparator: '.',
      importedSeparator: '-',
      resolution: 'convert',
    });

    // Replace 4. OldName -> 4. Finance, convert '-' -> '.', send colliding 4-1-1 to deck
    const conflictClassId = plan.classConflicts[0].conflictId;
    const planReplaced = buildImportMergePlan(
      detection,
      ws,
      draft,
      { '4. Finance/4.1 Bank': ['4.1.1_existing.pdf'] },
      {
        resolutions: {
          classResolutions: { [conflictClassId]: 'replace' },
          separatorResolution: 'convert',
        },
      }
    );
    expect(planReplaced.fileConflicts).toHaveLength(1);
    const conflictFileId = planReplaced.fileConflicts[0].conflictId;

    const convertedResult = applyImportMergePlan(
      planReplaced,
      {
        classResolutions: { [conflictClassId]: 'replace' },
        fileResolutions: { [conflictFileId]: 'to-deck' },
        separatorResolution: 'convert',
      },
      ws,
      draft,
      { '4. Finance/4.1 Bank': ['4.1.1_existing.pdf'] }
    );
    expect(convertedResult.nextWorkspace.codeSeparator).toBe('.');
    expect(convertedResult.nextWorkspace.tree[0].name).toBe('Finance');
    expect(convertedResult.nextDraft.files.map((f) => f.relPath)).toEqual([
      '4. Finance/4.1 Bank/4.1.2_stmt.pdf',
    ]);
    expect(convertedResult.addedDeckFiles).toHaveLength(1);

    // Test 'to-deck' on class conflict + 'switch-workspace'
    const toDeckResult = applyImportMergePlan(
      plan,
      {
        classResolutions: { [conflictClassId]: 'to-deck' },
        separatorResolution: 'switch-workspace',
      },
      ws,
      draft
    );
    expect(toDeckResult.nextWorkspace.codeSeparator).toBe('-');
    expect(toDeckResult.nextWorkspace.tree[0].name).toBe('OldName');
    expect(toDeckResult.nextDraft.files).toHaveLength(0);
    expect(toDeckResult.addedDeckFiles).toHaveLength(2);
    expect(toDeckResult.appliedSummary.demotedClassCount).toBe(2);

    // Test 'skip' on file conflict
    const skippedFileRes = applyImportMergePlan(
      planReplaced,
      {
        classResolutions: { [conflictClassId]: 'replace' },
        fileResolutions: { [conflictFileId]: 'skip' },
        separatorResolution: 'convert',
      },
      ws,
      draft,
      { '4. Finance/4.1 Bank': ['4.1.1_existing.pdf'] }
    );
    expect(skippedFileRes.appliedSummary.skippedConflictFileCount).toBe(1);
    expect(skippedFileRes.nextDraft.files).toHaveLength(1);
  });

  it('completes detection, merge planning, and apply on 3,000 files / 150 classes well under 250ms', () => {
    // Build 10 root classes x 15 leaf subclasses = 150 leaf classes, 20 files each = 3,000 files
    const rootSubdirs: ScannedImportDir[] = [];
    for (let r = 1; r <= 10; r++) {
      const children: ScannedImportDir[] = [];
      for (let c = 1; c <= 15; c++) {
        const subName = `${r}.${c} SubClass_${c}`;
        const subRel = `${r}. Root_${r}/${subName}`;
        const files: ScannedImportFile[] = [];
        for (let f = 1; f <= 20; f++) {
          const fname =
            f <= 16
              ? `${r}.${c}.${f}_doc_${f}.pdf`
              : f === 17
                ? `${r}.${c}-99_mixed.pdf`
                : `${r}.${c === 15 ? 1 : c + 1}.${f}_misplaced_${f}.pdf`;
          files.push(mkFile(`${subRel}/${fname}`));
        }
        children.push(mkDir(subName, subRel, files));
      }
      rootSubdirs.push(mkDir(`${r}. Root_${r}`, `${r}. Root_${r}`, [], children));
    }

    const scanned: ScannedImportTree = {
      root: mkDir('BigVault', '', [], rootSubdirs),
      scanIssues: [],
    };
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    const draft = createEmptyVirtualDraft();

    const startMs = performance.now();
    const detected = detectImportProgress(scanned);
    const plan = buildImportMergePlan(detected, ws, draft, {});
    const applied = applyImportMergePlan(plan, {}, ws, draft, {});
    const elapsedMs = performance.now() - startMs;

    expect(detected.stats.classCount).toBe(160);
    expect(detected.stats.leafClassCount).toBe(150);
    expect(detected.stats.totalScannedFiles).toBe(3000);
    expect(applied.appliedSummary.stagedFileCount).toBe(2400);
    expect(applied.appliedSummary.addedDeckFileCount).toBe(600);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('rewrites file prefixes on reindex/rootIndexOverride, prevents sibling collisions, and keeps resequence non-cascading', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.codeSeparator = '.';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-4',
      index: 4,
      name: 'ExistingFour',
      schemaId: 'schema-default',
      fieldValues: { name: 'ExistingFour' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Org root with BOTH 4. Finance (collides with ws-4) and 5. HR (already takes slot 5)
    // Plus a 4. Finance/4.1_a.pdf + non-colliding 4.2_b.pdf + 4.3_c.pdf when re-indexed vs draft
    const scanned: ScannedImportTree = {
      root: mkDir('Vault', '', [], [
        mkDir('4. Finance', '4. Finance', [
          mkFile('4. Finance/4.1_alpha.pdf', 'L:\\Src\\a.pdf'),
          mkFile('4. Finance/4.2_beta.pdf', 'L:\\Src\\b.pdf'),
          mkFile('4. Finance/4.3_gamma.pdf', 'L:\\Src\\c.pdf'),
        ]),
        mkDir('5. HR', '5. HR', [
          mkFile('5. HR/5.1_handbook.pdf', 'L:\\Src\\h.pdf'),
        ]),
      ]),
      scanIssues: [],
    };

    const detection = detectImportProgress(scanned);
    const plan = buildImportMergePlan(
      detection,
      ws,
      createEmptyVirtualDraft(),
      {},
      { defaultClassResolution: 'reindex' }
    );
    expect(plan.classConflicts).toHaveLength(1);
    const conflictId = plan.classConflicts[0].conflictId;
    // Must suggest 6 (skipping existing 4 AND imported sibling 5!)
    expect(plan.classConflicts[0].suggestedReindex).toBe(6);

    // Check treePreview updates on reindex
    const previewReindexed = buildImportMergePlan(
      detection,
      ws,
      createEmptyVirtualDraft(),
      {},
      { resolutions: { classResolutions: { [conflictId]: 'reindex' } } }
    );
    const previewNode6 = previewReindexed.treePreview.find(
      (n) => n.name === 'Finance'
    );
    expect(previewNode6?.code).toBe('6');
    expect(previewNode6?.status).toBe('new');

    const appliedReindex = applyImportMergePlan(
      plan,
      { classResolutions: { [conflictId]: 'reindex' } },
      ws,
      createEmptyVirtualDraft()
    );
    expect(appliedReindex.nextWorkspace.tree.map((n) => `${n.index}:${n.name}`)).toEqual([
      '4:ExistingFour',
      '5:HR',
      '6:Finance',
    ]);
    // Referenced file prefixes MUST rewrite from 4.* to 6.* even though separator stayed '.'
    expect(
      appliedReindex.nextDraft.files.map((f) => f.relPath).sort()
    ).toEqual([
      '5. HR/5.1_handbook.pdf',
      '6. Finance/6.1_alpha.pdf',
      '6. Finance/6.2_beta.pdf',
      '6. Finance/6.3_gamma.pdf',
    ]);

    // Check non-cascading two-pass resequence: seq 1 collides with existing, seq 2 & 3 stay 2 & 3, seq 1 moves to 4
    const wsClean = createDefaultWorkspace('L:\\Vault');
    wsClean.codeSeparator = '.';
    wsClean.tree = addClassNode(wsClean.tree, null, {
      id: 'ws-4',
      index: 4,
      name: 'Finance',
      schemaId: 'schema-default',
      fieldValues: { name: 'Finance' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const draftWithSeq1 = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      wsClean,
      [
        {
          id: 'existing-s1',
          sourcePath: 'L:\\Src\\existing.pdf',
          originalName: 'existing',
          ext: '.pdf',
          targetNodeId: 'ws-4',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'ws-4'
    ).nextState;

    const singleFinance: ScannedImportTree = {
      root: mkDir('4. Finance', '', [
        mkFile('4.1_alpha.pdf', 'L:\\Src\\a.pdf'),
        mkFile('4.2_beta.pdf', 'L:\\Src\\b.pdf'),
        mkFile('4.3_gamma.pdf', 'L:\\Src\\c.pdf'),
      ]),
      scanIssues: [],
    };
    const detectedSingle = detectImportProgress(singleFinance, { rootIndexOverride: 7 });
    // rootIndexOverride rewrites 4.1 -> 7.1 cleanly in detection/apply
    const appliedOverride = applyImportMergePlan(
      buildImportMergePlan(detectedSingle, wsClean, createEmptyVirtualDraft()),
      {},
      wsClean,
      createEmptyVirtualDraft()
    );
    expect(appliedOverride.nextDraft.files.map((f) => f.relPath)).toEqual([
      '7. Finance/7.1_alpha.pdf',
      '7. Finance/7.2_beta.pdf',
      '7. Finance/7.3_gamma.pdf',
    ]);

    const detectedMerge = detectImportProgress(singleFinance);
    const mergePlan = buildImportMergePlan(
      detectedMerge,
      wsClean,
      draftWithSeq1,
      {},
      { defaultClassResolution: 'merge', defaultFileResolution: 'resequence' }
    );
    // Same index + same name auto-merges with no classConflict; file conflict on seq=1 remains
    expect(mergePlan.classConflicts).toHaveLength(0);
    expect(mergePlan.fileConflicts).toHaveLength(1);
    const fileConflictId = mergePlan.fileConflicts[0].conflictId;
    const appliedReseq = applyImportMergePlan(
      mergePlan,
      {
        fileResolutions: { [fileConflictId]: 'resequence' },
      },
      wsClean,
      draftWithSeq1
    );
    // Pass 1 keeps beta (seq 2) and gamma (seq 3); Pass 2 moves colliding alpha (seq 1) to seq 4!
    expect(appliedReseq.nextDraft.files.map((f) => f.relPath).sort()).toEqual([
      '4. Finance/4.1_existing.pdf',
      '4. Finance/4.2_beta.pdf',
      '4. Finance/4.3_gamma.pdf',
      '4. Finance/4.4_alpha.pdf',
    ]);
  });

  it('supports switch-workspace draft collision checks, clears demoted suggestions, and honors modeOverride', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    ws.codeSeparator = '.';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-4',
      index: 4,
      name: 'Finance',
      schemaId: 'schema-default',
      fieldValues: { name: 'Finance' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'ws-4', {
      id: 'ws-4-1',
      index: 1,
      name: 'Bank',
      schemaId: null,
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const existingDraft = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'd1',
          sourcePath: 'L:\\Src\\d1.pdf',
          originalName: 'stmt',
          ext: '.pdf',
          targetNodeId: 'ws-4-1',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'ws-4-1'
    ).nextState;
    expect(existingDraft.files[0].relPath).toBe('4. Finance/4.1 Bank/4.1.1_stmt.pdf');

    const scannedDash: ScannedImportTree = {
      root: mkDir('4. Finance', '', [], [
        mkDir('4-1 Bank', '4-1 Bank', [
          mkFile('4-1 Bank/4-1-1_stmt.pdf', 'L:\\Src\\n1.pdf'),
        ]),
      ]),
      scanIssues: [],
    };
    const detectedDash = detectImportProgress(scannedDash);
    expect(detectedDash.inferredCodeSeparator).toBe('-');
    const switchPlan = buildImportMergePlan(detectedDash, ws, existingDraft, {}, {
      resolutions: {
        classResolutions: {},
        separatorResolution: 'switch-workspace',
      },
      defaultClassResolution: 'merge',
    });
    // Under switch-workspace ('.' -> '-'), existing '4.1.1_stmt.pdf' syncs to '4-1-1_stmt.pdf', colliding by both relPath and seq with imported '4-1-1_stmt.pdf'
    expect(switchPlan.separatorMismatch?.resolution).toBe('switch-workspace');
    expect(switchPlan.fileConflicts).toHaveLength(1);
    expect(switchPlan.fileConflicts[0].reason).toBe('both');
    expect(switchPlan.fileConflicts[0].existingSeq).toBe(1);
    expect(switchPlan.fileConflicts[0].existingCollidingName).toBe('4-1-1_stmt.pdf');

    // Demoted branch clears suggestedNodeCode/suggestedNodeName on misplaced deck files targeting it
    const wsConflict = createDefaultWorkspace('L:\\Vault2');
    wsConflict.codeSeparator = '.';
    wsConflict.tree = addClassNode(wsConflict.tree, null, {
      id: 'ws-4-old',
      index: 4,
      name: 'ExistingOps',
      schemaId: 'schema-default',
      fieldValues: { name: 'ExistingOps' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    const scannedOrgDemote: ScannedImportTree = {
      root: mkDir('Org', '', [], [
        mkDir('4. Finance', '4. Finance', [
          mkFile('4. Finance/4.1_budget.pdf', 'L:\\Src\\b1.pdf'),
        ]),
        mkDir('5. HR', '5. HR', [
          // Misplaced into 5. HR but coded 4.1 -> suggests 4. Finance, unless 4. Finance is demoted to-deck
          mkFile('5. HR/4.1_misplaced_from_4.pdf', 'L:\\Src\\m1.pdf'),
        ]),
      ]),
      scanIssues: [],
    };
    const demotedDetect = detectImportProgress(scannedOrgDemote);
    const demotedPlan = buildImportMergePlan(
      demotedDetect,
      wsConflict,
      createEmptyVirtualDraft(),
      {},
      { defaultClassResolution: 'to-deck' }
    );
    const demotedApplied = applyImportMergePlan(
      demotedPlan,
      {},
      wsConflict,
      createEmptyVirtualDraft()
    );
    expect(demotedApplied.addedDeckFiles).toHaveLength(2);
    const misplacedDeck = demotedApplied.addedDeckFiles.find(
      (d) => d.originalName === '4.1_misplaced_from_4'
    )!;
    expect(misplacedDeck).toBeDefined();
    expect(misplacedDeck.targetNodeId).toBe('');
    expect(misplacedDeck.suggestedNodeCode).toBeUndefined();
    expect(misplacedDeck.suggestedNodeName).toBeUndefined();

    // modeOverride: 'org-root' forces numbered root directory to be treated as org container
    const numberedOrg: ScannedImportTree = {
      root: mkDir('1. Client Vault', '', [], [
        mkDir('1. Legal', '1. Legal', [mkFile('1. Legal/1.1_contract.pdf')]),
        mkDir('2. Tax', '2. Tax', [mkFile('2. Tax/2.1_return.pdf')]),
      ]),
      scanIssues: [],
    };
    const autoDetect = detectImportProgress(numberedOrg);
    expect(autoDetect.mode).toBe('single-branch');
    const forcedOrg = detectImportProgress(numberedOrg, { modeOverride: 'org-root' });
    expect(forcedOrg.mode).toBe('org-root');
    expect(forcedOrg.rootNodes.map((n) => `${n.index}:${n.name}`)).toEqual([
      '1:Legal',
      '2:Tax',
    ]);
  });

  it('recursively discovers indexed branches inside unindexed org-root wrappers while keeping strict inside-branch boundaries, surfaces intra-scan conflicts, and strips leading zeros', () => {
    const scanned: ScannedImportTree = {
      root: mkDir('SelectedRoot', '', [mkFile('root_loose.txt', 'L:\\Src\\rl.txt')], [
        mkDir('4. Finance', '4. Finance', [], [
          mkDir('4.01 Budgets', '4. Finance/4.01 Budgets', [
            mkFile('4. Finance/4.01 Budgets/4.1.05_forecast.pdf', 'L:\\Src\\f05.pdf'),
            mkFile('4. Finance/4.01 Budgets/4.1.5_actuals.pdf', 'L:\\Src\\f5.pdf'),
          ]),
          // Unindexed folder INSIDE indexed branch 4. Finance must still block nested 9. Hidden
          mkDir('Old Receipts', '4. Finance/Old Receipts', [], [
            mkDir('9. Hidden', '4. Finance/Old Receipts/9. Hidden', [
              mkFile('4. Finance/Old Receipts/9. Hidden/9.1_ignored.pdf', 'L:\\Src\\ign.pdf'),
            ]),
          ]),
          // Normalized sibling index collision: 4.05 vs 4.5 both normalize to 5
          mkDir('4.05 Payroll Zero', '4. Finance/4.05 Payroll Zero', [
            mkFile('4. Finance/4.05 Payroll Zero/4.5.1_pay.pdf', 'L:\\Src\\p05.pdf'),
          ]),
          mkDir('4.5 Payroll Plain', '4. Finance/4.5 Payroll Plain', [
            mkFile('4. Finance/4.5 Payroll Plain/4.5.2_pay.pdf', 'L:\\Src\\p5.pdf'),
          ]),
        ]),
        // Unindexed wrapper at org-root SHOULD be traversed to discover 2., 4., 7.
        mkDir('Client Vault', 'Client Vault', [
          mkFile('Client Vault/vault_notes.txt', 'L:\\Src\\vn.txt'),
        ], [
          mkDir('2. HR', 'Client Vault/2. HR', [
            mkFile('Client Vault/2. HR/2.1_staff.pdf', 'L:\\Src\\s.pdf'),
          ]),
          mkDir('4. Legal', 'Client Vault/4. Legal', [
            mkFile('Client Vault/4. Legal/4.1_nda.pdf', 'L:\\Src\\nda.pdf'),
          ]),
          mkDir('7. Research', 'Client Vault/7. Research', [
            mkFile('Client Vault/7. Research/7.1_paper.pdf', 'L:\\Src\\pap.pdf'),
          ]),
          mkDir('Empty Dump', 'Client Vault/Empty Dump', [
            mkFile('Client Vault/Empty Dump/dump.txt', 'L:\\Src\\dump.txt'),
          ]),
        ]),
        // Purely unindexed root subtree with no indexed branches sweeps cleanly to Deck
        mkDir('Misc Archive', 'Misc Archive', [
          mkFile('Misc Archive/misc.txt', 'L:\\Src\\misc.txt'),
        ]),
      ]),
      scanIssues: [],
    };

    const detected = detectImportProgress(scanned);
    expect(detected.mode).toBe('org-root');
    // 2. HR, 4. Finance, 4. Legal, 7. Research discovered (9. Hidden stays excluded inside 4. Finance/Old Receipts)
    expect(detected.rootNodes.map((n) => `${n.index}:${n.name}`)).toEqual([
      '2:HR',
      '4:Finance',
      '4:Legal',
      '7:Research',
    ]);
    // Untrusted subtrees include Old Receipts (inside branch), Empty Dump (inside wrapper), Misc Archive (unindexed), NOT Client Vault
    expect(detected.untrustedSubtrees.map((u) => u.name).sort()).toEqual([
      'Empty Dump',
      'Misc Archive',
      'Old Receipts',
    ]);
    // Leading zeros stripped from inferred folder/file padding & forecast file flagged wasZeroPadded
    expect(detected.inferredSchema.fileBlocks[0]).toMatchObject({ kind: 'number', padding: 1 });
    const forecastRef = detected.referencedFiles.find((f) => f.name === '4.1.05_forecast.pdf')!;
    expect(forecastRef.seq).toBe(5);
    expect(forecastRef.wasZeroPadded).toBe(true);

    // Build merge plan against an empty workspace -> surfaces:
    //  1) Intra-scan root index #4 collision (4. Finance vs 4. Legal)
    //  2) Normalized sibling index #5 collision (4.05 Payroll Zero vs 4.5 Payroll Plain) -> auto-merges or conflicts since names differ
    //  3) Normalized seq #5 file collision inside 4.1 Budgets (4.1.05_forecast.pdf vs 4.1.5_actuals.pdf)
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    const plan = buildImportMergePlan(detected, ws, createEmptyVirtualDraft());
    expect(plan.classConflicts.length).toBe(2);
    expect(plan.classConflicts.some((c) => c.importedNode.name === 'Legal' && c.suggestedReindex === 8)).toBe(true);
    expect(plan.classConflicts.some((c) => c.importedNode.name === 'Payroll Zero')).toBe(true);
    expect(plan.fileConflicts.some((f) => f.existingSeq === 5)).toBe(true);

    // Resolve all conflicts with reindex + resequence and apply
    const classResolutions = Object.fromEntries(
      plan.classConflicts.map((c) => [c.conflictId, 'reindex' as const])
    );
    const fileResolutions = Object.fromEntries(
      plan.fileConflicts.map((f) => [f.conflictId, 'resequence' as const])
    );
    const applied = applyImportMergePlan(
      plan,
      { classResolutions, fileResolutions },
      ws,
      createEmptyVirtualDraft()
    );

    expect(applied.nextWorkspace.tree.map((n) => `${n.index}:${n.name}`)).toEqual([
      '2:HR',
      '4:Finance',
      '7:Research',
      '8:Legal',
    ]);
    // Verify 4.01 Budgets -> 4.1 Budgets and 4.1.05_forecast.pdf stripped zero -> 4.1.5_forecast.pdf, while colliding 4.1.5_actuals.pdf resequenced to 6
    const budgetRels = applied.nextDraft.files
      .filter((f) => f.relPath.includes('4.1 Budgets/'))
      .map((f) => f.relPath)
      .sort();
    expect(budgetRels).toEqual([
      '4. Finance/4.1 Budgets/4.1.5_forecast.pdf',
      '4. Finance/4.1 Budgets/4.1.6_actuals.pdf',
    ]);
    // Ignored 9. Hidden file, vault_notes.txt, dump.txt, misc.txt swept to Deck
    expect(applied.addedDeckFiles.map((d) => d.originalName).sort()).toEqual([
      '9.1_ignored',
      'dump',
      'misc',
      'root_loose',
      'vault_notes',
    ]);
  });

  it('syncs existing draft files on replace, avoids over-reserving reindex slots in preview, ignores date prefixes in misplaced hints, and converts mixed 1-level separators', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Base';
    ws.codeSeparator = '.';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-1',
      index: 1,
      name: 'OldOps',
      schemaId: 'schema-default',
      fieldValues: { name: 'OldOps' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'ws-2',
      index: 2,
      name: 'OldHR',
      schemaId: 'schema-default',
      fieldValues: { name: 'OldHR' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const draft = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      [
        {
          id: 'd1',
          sourcePath: 'L:\\Src\\existing_ops.pdf',
          originalName: 'existing_ops',
          ext: '.pdf',
          targetNodeId: 'ws-1',
          sizeBytes: 10,
          mtimeMs: 1,
        },
      ],
      'ws-1'
    ).nextState;
    expect(draft.files[0].relPath).toBe('1. OldOps/1.1_existing_ops.pdf');

    const scanned: ScannedImportTree = {
      root: mkDir('Org', '', [], [
        // 1-level branch using '-' while 2. HR uses '.' -> tie defaults to '.'
        mkDir('1. Finance', '1. Finance', [
          mkFile('1. Finance/1-1_new_collide.pdf', 'L:\\Src\\f1.pdf'),
        ]),
        mkDir('2. HR', '2. HR', [
          mkFile('2. HR/2.1_hr.pdf', 'L:\\Src\\h1.pdf'),
          mkFile('2. HR/01-01-2026_Receipt.pdf', 'L:\\Src\\date_receipt.pdf'),
        ]),
      ]),
      scanIssues: [],
    };

    const detected = detectImportProgress(scanned);
    // Date-like 01-01-2026_Receipt.pdf must NOT be flagged as misplaced into class 1
    const dateDeck = detected.deckFiles.find((d) => d.name === '01-01-2026_Receipt.pdf')!;
    expect(dateDeck.reason).toBe('unindexed-name');
    expect(dateDeck.suggestedNodeId).toBeUndefined();

    // First conflict (1. Finance vs 1. OldOps) = 'replace', second (2. HR vs 2. OldHR) = 'reindex'
    const basePlan = buildImportMergePlan(detected, ws, draft);
    expect(basePlan.classConflicts).toHaveLength(2);
    const c1 = basePlan.classConflicts[0].conflictId;
    const c2 = basePlan.classConflicts[1].conflictId;

    const resolvedPlan = buildImportMergePlan(detected, ws, draft, {}, {
      resolutions: {
        classResolutions: { [c1]: 'replace', [c2]: 'reindex' },
      },
    });
    // Replacing c1 must not reserve index 3, so c2 gets suggestedReindex = 3 AND existing 1.1_existing_ops collides!
    expect(resolvedPlan.classConflicts[1].suggestedReindex).toBe(3);
    expect(resolvedPlan.fileConflicts).toHaveLength(1);
    expect(resolvedPlan.fileConflicts[0].targetRelDir).toBe('1. Finance');

    const applied = applyImportMergePlan(
      resolvedPlan,
      {
        classResolutions: { [c1]: 'replace', [c2]: 'reindex' },
        fileResolutions: { [resolvedPlan.fileConflicts[0].conflictId]: 'resequence' },
      },
      ws,
      draft
    );
    expect(applied.nextWorkspace.tree.map((n) => `${n.index}:${n.name}`)).toEqual([
      '1:Finance',
      '2:OldHR',
      '3:HR',
    ]);
    // Existing draft file moved to 1. Finance/ and colliding 1-1_new_collide.pdf converted to '.' and resequenced to 1.2
    expect(applied.nextDraft.files.map((f) => f.relPath).sort()).toEqual([
      '1. Finance/1.1_existing_ops.pdf',
      '1. Finance/1.2_new_collide.pdf',
      '3. HR/3.1_hr.pdf',
    ]);
    expect(applied.nextDraft.syncedClassDirs['ws-1']).toBe('1. Finance');
  });

  it('supports Import Folder as Class on an unindexed folder with rootIndexOverride while preserving internal rules', () => {
    const scanned: ScannedImportTree = {
      root: mkDir(
        'Acme Client',
        '',
        [mkFile('loose.pdf', 'L:\\Acme\\loose.pdf')],
        [
          mkDir('5.1 Banking', '5.1 Banking', [
            mkFile('5.1 Banking/5.1.1_stmt.pdf', 'L:\\Acme\\s1.pdf'),
            mkFile('5.1 Banking/unindexed.pdf', 'L:\\Acme\\u1.pdf'),
          ]),
          // Mismatched prefix & unindexed subfolder must remain rejected by existing rules
          mkDir('1. WrongPrefix', '1. WrongPrefix', [
            mkFile('1. WrongPrefix/1.1_bad.pdf', 'L:\\Acme\\bad.pdf'),
          ]),
          mkDir('Receipts', 'Receipts', [
            mkFile('Receipts/r1.pdf', 'L:\\Acme\\r1.pdf'),
          ]),
        ]
      ),
      scanIssues: [],
    };

    // Without rootIndexOverride, single-branch stays empty until prompted
    const awaitingIndex = detectImportProgress(scanned, {
      modeOverride: 'single-branch',
    });
    expect(awaitingIndex.mode).toBe('single-branch');
    expect(awaitingIndex.rootNodes).toEqual([]);

    // With user-assigned index 5, Acme Client becomes class 5 and internal rules remain unchanged
    const detected = detectImportProgress(scanned, {
      modeOverride: 'single-branch',
      rootIndexOverride: 5,
    });
    expect(detected.mode).toBe('single-branch');
    expect(detected.rootNodes.map((n) => `${n.index}:${n.name}`)).toEqual(['5:Acme Client']);
    expect(detected.rootNodes[0].children.map((c) => `${c.code}:${c.name}`)).toEqual([
      '5.1:Banking',
    ]);
    expect(detected.untrustedSubtrees.map((u) => u.name).sort()).toEqual([
      '1. WrongPrefix',
      'Receipts',
    ]);
    expect(detected.referencedFiles.map((f) => f.name)).toEqual(['5.1.1_stmt.pdf']);
    expect(detected.deckFiles.map((f) => f.name).sort()).toEqual([
      '1.1_bad.pdf',
      'loose.pdf',
      'r1.pdf',
      'unindexed.pdf',
    ]);

    const ws = createDefaultWorkspace('L:\\Vault');
    ws.baseFolderName = 'Vault';
    const plan = buildImportMergePlan(detected, ws, createEmptyVirtualDraft());
    const applied = applyImportMergePlan(plan, {}, ws, createEmptyVirtualDraft());
    expect(applied.nextWorkspace.tree.map((n) => `${n.index}:${n.name}`)).toEqual([
      '5:Acme Client',
    ]);
    expect(applied.nextDraft.files.map((f) => f.relPath)).toEqual([
      '5. Acme Client/5.1 Banking/5.1.1_stmt.pdf',
    ]);
  });

  it('inspects Base Folder class candidates and supports folderIndexOverrides while preserving internal & wrapper rules', () => {
    const scanned: ScannedImportTree = {
      root: mkDir(
        'LegacyVault',
        '',
        [mkFile('readme.txt', 'L:\\Legacy\\readme.txt')],
        [
          mkDir('1. Finance', '1. Finance', [
            mkFile('1. Finance/1.1_ledger.pdf', 'L:\\Legacy\\ledger.pdf'),
          ]),
          mkDir('Invoices', 'Invoices', [], [
            mkDir('2.1 Q1', 'Invoices/2.1 Q1', [
              mkFile('Invoices/2.1 Q1/2.1.1_q1.pdf', 'L:\\Legacy\\q1.pdf'),
            ]),
            mkDir('Misc', 'Invoices/Misc', [
              mkFile('Invoices/Misc/note.txt', 'L:\\Legacy\\note.txt'),
            ]),
          ]),
          mkDir('2026 Taxes', '2026 Taxes', [
            mkFile('2026 Taxes/return.pdf', 'L:\\Legacy\\return.pdf'),
          ]),
          mkDir('Client Wrapper', 'Client Wrapper', [], [
            mkDir('4. Legal', 'Client Wrapper/4. Legal', [
              mkFile('Client Wrapper/4. Legal/4.1_nda.pdf', 'L:\\Legacy\\nda.pdf'),
            ]),
          ]),
        ]
      ),
      scanIssues: [],
    };

    const candidates = inspectBaseFolderClassCandidates(scanned);
    expect(
      candidates.map((c) => ({
        name: c.name,
        alreadyIndexed: c.alreadyIndexed,
        parsedIndex: c.parsedIndex,
        containsIndexedBranches: c.containsIndexedBranches,
      }))
    ).toEqual([
      {
        name: '1. Finance',
        alreadyIndexed: true,
        parsedIndex: 1,
        containsIndexedBranches: false,
      },
      {
        name: 'Invoices',
        alreadyIndexed: false,
        parsedIndex: null,
        containsIndexedBranches: false,
      },
      {
        name: '2026 Taxes',
        alreadyIndexed: false,
        parsedIndex: null,
        containsIndexedBranches: false,
      },
      {
        name: 'Client Wrapper',
        alreadyIndexed: false,
        parsedIndex: null,
        containsIndexedBranches: true,
      },
    ]);

    const detected = detectImportProgress(scanned, {
      modeOverride: 'org-root',
      folderIndexOverrides: {
        invoices: 2,
        '2026 taxes': 3,
      },
    });
    expect(detected.mode).toBe('org-root');
    expect(detected.rootNodes.map((n) => `${n.index}:${n.name}`)).toEqual([
      '1:Finance',
      '2:Invoices',
      '3:2026 Taxes',
      '4:Legal',
    ]);
    const invoicesNode = detected.rootNodes.find((n) => n.name === 'Invoices')!;
    expect(invoicesNode.children.map((c) => `${c.code}:${c.name}`)).toEqual(['2.1:Q1']);
    expect(detected.untrustedSubtrees.map((u) => u.name)).toEqual(['Misc']);
    expect(detected.referencedFiles.map((f) => f.name).sort()).toEqual([
      '1.1_ledger.pdf',
      '2.1.1_q1.pdf',
      '4.1_nda.pdf',
    ]);
    expect(detected.deckFiles.map((f) => f.name).sort()).toEqual([
      'note.txt',
      'readme.txt',
      'return.pdf',
    ]);
  });
});
