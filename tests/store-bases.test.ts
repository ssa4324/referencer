import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { undoTransactionBatch } from '../electron/fs-executor';
import {
  appendHistoryBatch,
  createBaseFolderProfile,
  deleteBaseFolderProfile,
  getBaseMetaDir,
  getFinalBaseDir,
  getMetaDir,
  loadDraftState,
  loadHistory,
  loadWorkspace,
  saveDraftState,
  saveWorkspace,
  switchBaseFolderProfile,
} from '../electron/store';
import { finalizeVirtualDraftToBase } from '../electron/temp-explorer';
import { addClassNode } from '../src/core/hierarchy';
import type { StagedFile } from '../src/core/types';
import {
  buildFinalizePayload,
  createEmptyVirtualDraft,
  stageFilesIntoVirtualDraft,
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

describe('multi-base folder profiles', () => {
  it('supports legacy single-base workspaces and isolates config, drafts, finalize, and undo across profiles', async () => {
    const rootDir = await makeTempDir('referencer-multibase-');
    const inboxDir = await makeTempDir('referencer-multibase-inbox-');

    const srcA = path.join(inboxDir, 'doc_a.txt');
    const srcB = path.join(inboxDir, 'doc_b.txt');
    await fs.writeFile(srcA, 'alpha');
    await fs.writeFile(srcB, 'beta');

    // Initial load creates legacy default profile without writing bases.json yet
    const initialWs = await loadWorkspace(rootDir);
    expect(initialWs.activeBaseId).toBe('default');
    expect(initialWs.baseProfiles).toEqual([{ id: 'default' }]);

    const defaultWs = {
      ...initialWs,
      baseFolderName: 'Vault_Alpha',
      tree: addClassNode(initialWs.tree, null, {
        id: 'node-a',
        index: 1,
        name: 'AlphaDocs',
        schemaId: 'schema-default',
        fieldValues: { name: 'AlphaDocs' },
        folderPattern: null,
        filePattern: null,
        seqPadding: 1,
      }),
    };
    await saveWorkspace(defaultWs);
    await expect(
      fs.access(path.join(getMetaDir(rootDir), 'bases.json'))
    ).rejects.toThrow();

    // Stage and save a draft on the default profile
    const stagedA: StagedFile = {
      id: 'st-a',
      sourcePath: srcA,
      originalName: 'doc_a',
      ext: '.txt',
      targetNodeId: 'node-a',
      sizeBytes: 5,
      mtimeMs: Date.now(),
    };
    const { nextState: draftA } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      defaultWs,
      [stagedA],
      'node-a'
    );
    await saveDraftState(rootDir, { ...draftA, deckFiles: [] }, 'default');

    // Creating a second profile isolates workspace, draft, and history
    const profileB = await createBaseFolderProfile(rootDir, 'Vault_Beta');
    expect(profileB.activeBaseId).toBeTruthy();
    expect(profileB.activeBaseId).not.toBe('default');
    expect(profileB.baseFolderName).toBe('Vault_Beta');
    expect(profileB.tree).toEqual([]);
    expect(profileB.baseProfiles?.map((p) => p.baseFolderName)).toEqual([
      'Vault_Alpha',
      'Vault_Beta',
    ]);

    const betaId = profileB.activeBaseId!;
    expect((await loadDraftState(rootDir, betaId)).files).toEqual([]);
    expect(await loadHistory(rootDir, betaId)).toEqual([]);

    // Re-opening workspace remembers the active profile (Vault_Beta)
    const reopened = await loadWorkspace(rootDir);
    expect(reopened.activeBaseId).toBe(betaId);
    expect(reopened.baseFolderName).toBe('Vault_Beta');

    // Add tree, stage, finalize, and undo inside Vault_Beta without affecting Vault_Alpha
    const updatedBetaWs = {
      ...reopened,
      tree: addClassNode(reopened.tree, null, {
        id: 'node-b',
        index: 1,
        name: 'BetaDocs',
        schemaId: 'schema-default',
        fieldValues: { name: 'BetaDocs' },
        folderPattern: null,
        filePattern: null,
        seqPadding: 1,
      }),
    };
    await saveWorkspace(updatedBetaWs);

    // Transient profile fields must never be written into workspace.json on disk
    const persistedBetaRaw = JSON.parse(
      await fs.readFile(path.join(getBaseMetaDir(rootDir, betaId), 'workspace.json'), 'utf-8')
    ) as Record<string, unknown>;
    expect(persistedBetaRaw.activeBaseId).toBeUndefined();
    expect(persistedBetaRaw.baseProfiles).toBeUndefined();

    const stagedB: StagedFile = {
      id: 'st-b',
      sourcePath: srcB,
      originalName: 'doc_b',
      ext: '.txt',
      targetNodeId: 'node-b',
      sizeBytes: 4,
      mtimeMs: Date.now(),
    };
    const { nextState: draftB } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      updatedBetaWs,
      [stagedB],
      'node-b'
    );
    await saveDraftState(rootDir, draftB, betaId);

    const finalizeRes = await finalizeVirtualDraftToBase(
      updatedBetaWs,
      'move',
      buildFinalizePayload(draftB)
    );
    expect(finalizeRes.batch).not.toBeNull();
    expect(await fs.readFile(path.join(getFinalBaseDir(rootDir, 'Vault_Beta'), '1. BetaDocs', '1.1_doc_b.txt'), 'utf-8')).toBe('beta');

    // Default profile draft and history remain untouched
    expect((await loadDraftState(rootDir, 'default')).files).toHaveLength(1);
    expect(await loadHistory(rootDir, 'default')).toEqual([]);
    expect(await loadHistory(rootDir, betaId)).toHaveLength(1);

    // Undo in Vault_Beta only affects Vault_Beta's history
    const betaHistAfterUndo = await undoTransactionBatch(
      rootDir,
      finalizeRes.batch!.id,
      betaId
    );
    expect(betaHistAfterUndo[0].reverted).toBe(true);
    expect(await fs.readFile(srcB, 'utf-8')).toBe('beta');

    // Switch back to default profile and confirm its state
    const switchedBack = await switchBaseFolderProfile(rootDir, 'default');
    expect(switchedBack.activeBaseId).toBe('default');
    expect(switchedBack.baseFolderName).toBe('Vault_Alpha');
    expect(switchedBack.tree).toHaveLength(1);
  });

  it('validates base folder names, syncs renames to bases.json, and deletes profiles without removing finalized disk files', async () => {
    const rootDir = await makeTempDir('referencer-multibase-val-');
    const ws1 = await loadWorkspace(rootDir);
    await saveWorkspace({ ...ws1, baseFolderName: 'Main_Vault' });

    await expect(createBaseFolderProfile(rootDir, '   ')).rejects.toThrow(
      /valid Base Folder name/i
    );
    await expect(createBaseFolderProfile(rootDir, '...')).rejects.toThrow(
      /valid Base Folder name/i
    );
    await expect(createBaseFolderProfile(rootDir, '.referencer')).rejects.toThrow(
      /reserved/i
    );
    await expect(createBaseFolderProfile(rootDir, 'main_vault')).rejects.toThrow(
      /already exists/i
    );

    const ws2 = await createBaseFolderProfile(rootDir, 'Secondary_Vault');
    const secondId = ws2.activeBaseId!;

    // Renaming active profile to collide with another profile is rejected
    await expect(
      saveWorkspace({ ...ws2, baseFolderName: 'main_vault' })
    ).rejects.toThrow(/already exists/i);

    // Renaming active profile to a unique name updates bases.json
    await saveWorkspace({ ...ws2, baseFolderName: 'Renamed_Vault' });
    const reloaded = await loadWorkspace(rootDir);
    expect(reloaded.baseFolderName).toBe('Renamed_Vault');
    expect(reloaded.baseProfiles?.find((b) => b.id === secondId)?.baseFolderName).toBe(
      'Renamed_Vault'
    );

    // Finalized folder on disk must survive profile removal
    const diskDir = getFinalBaseDir(rootDir, 'Main_Vault');
    const keptFile = path.join(diskDir, 'kept.txt');
    await fs.mkdir(diskDir, { recursive: true });
    await fs.writeFile(keptFile, 'keep-me');
    await appendHistoryBatch(
      rootDir,
      {
        id: 'b-default',
        timestampIso: new Date().toISOString(),
        mode: 'copy',
        summary: 'test',
        createdDirs: [],
        items: [],
        reverted: false,
      },
      'default'
    );

    const afterDeleteDefault = await deleteBaseFolderProfile(rootDir, 'default');
    expect(afterDeleteDefault.activeBaseId).toBe(secondId);
    expect(afterDeleteDefault.baseProfiles).toEqual([
      { id: secondId, baseFolderName: 'Renamed_Vault' },
    ]);
    expect(await fs.readFile(keptFile, 'utf-8')).toBe('keep-me');
    await expect(
      fs.access(path.join(getMetaDir(rootDir), 'workspace.json'))
    ).rejects.toThrow();

    // Cannot remove the last remaining profile
    await expect(deleteBaseFolderProfile(rootDir, secondId)).rejects.toThrow(
      /last Base Folder profile/i
    );
  });
});
