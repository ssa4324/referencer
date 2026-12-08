import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statFilesForStaging, undoTransactionBatch } from '../electron/fs-executor';
import {
  appendHistoryBatch,
  getFinalBaseDir,
  loadHistory,
  saveWorkspace,
} from '../electron/store';
import { finalizeVirtualDraftToBase } from '../electron/temp-explorer';
import { addClassNode, createDefaultWorkspace } from '../src/core/hierarchy';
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
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('fs-executor & undo integration', () => {
  it('moves files into schema hierarchical folders and cleanly undoes the batch', async () => {
    const rootDir = await makeTempDir('referencer-vault-');
    const inboxDir = await makeTempDir('referencer-inbox-');

    const src1 = path.join(inboxDir, 'file_a.pdf');
    const src2 = path.join(inboxDir, 'file_b.pdf');
    await fs.writeFile(src1, 'pdf-a');
    await fs.writeFile(src2, 'pdf-b');

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'cat',
      index: 2,
      name: 'Records',
      schemaId: 'schema-default',
      fieldValues: { name: 'Records' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'cat', {
      id: 'sub',
      index: 1,
      name: 'Group A',
      fieldValues: { name: 'Group A' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    await saveWorkspace(ws);

    const staged: StagedFile[] = [
      {
        id: '1',
        sourcePath: src1,
        originalName: 'file_a',
        ext: '.pdf',
        targetNodeId: 'sub',
        sizeBytes: 5,
        mtimeMs: Date.now(),
      },
      {
        id: '2',
        sourcePath: src2,
        originalName: 'file_b',
        ext: '.pdf',
        targetNodeId: 'sub',
        sizeBytes: 5,
        mtimeMs: Date.now(),
      },
    ];

    const { nextState } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      staged,
      'sub'
    );
    const result = await finalizeVirtualDraftToBase(
      ws,
      'move',
      buildFinalizePayload(nextState)
    );
    const batch = result.batch!;

    const finalBase = getFinalBaseDir(rootDir, 'Vault');
    const expected1 = path.join(finalBase, '2. Records', '2.1 Group A', '2.1.1_file_a.pdf');
    const expected2 = path.join(finalBase, '2. Records', '2.1 Group A', '2.1.2_file_b.pdf');

    expect(await fs.readFile(expected1, 'utf-8')).toBe('pdf-a');
    expect(await fs.readFile(expected2, 'utf-8')).toBe('pdf-b');
    await expect(fs.access(src1)).rejects.toThrow();

    // Verify undo restores original paths and removes empty auto-created dirs
    const updatedHistory = await undoTransactionBatch(rootDir, batch.id);
    expect(updatedHistory[0].reverted).toBe(true);
    expect(await fs.readFile(src1, 'utf-8')).toBe('pdf-a');
    expect(await fs.readFile(src2, 'utf-8')).toBe('pdf-b');
    await expect(fs.access(finalBase)).rejects.toThrow();

    const persistedHistory = await loadHistory(rootDir);
    expect(persistedHistory[0].reverted).toBe(true);
  });

  it('supports copy mode without deleting originals and deletes copies on undo', async () => {
    const rootDir = await makeTempDir('referencer-copy-vault-');
    const inboxDir = await makeTempDir('referencer-copy-inbox-');
    const src = path.join(inboxDir, 'receipt.png');
    await fs.writeFile(src, 'img-data');

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';
    ws.tree = addClassNode(ws.tree, null, {
      id: 'docs',
      index: 1,
      name: 'Docs',
      schemaId: 'schema-default',
      fieldValues: { name: 'Docs' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    await saveWorkspace(ws);

    const staged: StagedFile[] = [
      {
        id: 'c1',
        sourcePath: src,
        originalName: 'receipt',
        ext: '.png',
        targetNodeId: 'docs',
        sizeBytes: 8,
        mtimeMs: Date.now(),
      },
    ];

    const { nextState } = stageFilesIntoVirtualDraft(
      createEmptyVirtualDraft(),
      ws,
      staged,
      'docs'
    );
    const result = await finalizeVirtualDraftToBase(
      ws,
      'copy',
      buildFinalizePayload(nextState)
    );
    const batch = result.batch!;
    const dest = path.join(getFinalBaseDir(rootDir, 'Vault'), '1. Docs', '1.1_receipt.png');

    expect(await fs.readFile(dest, 'utf-8')).toBe('img-data');
    expect(await fs.readFile(src, 'utf-8')).toBe('img-data');

    await undoTransactionBatch(rootDir, batch.id);
    await expect(fs.access(dest)).rejects.toThrow();
    expect(await fs.readFile(src, 'utf-8')).toBe('img-data');
  });

  it('recursively collects all file types (zip, rar, pdf, etc.) from dropped folders', async () => {
    const folder = await makeTempDir('referencer-mixed-folder-');
    const nested = path.join(folder, 'nested');
    const metaDir = path.join(folder, '.referencer');
    await fs.mkdir(nested, { recursive: true });
    await fs.mkdir(metaDir, { recursive: true });

    await fs.writeFile(path.join(folder, 'archive.zip'), 'zip');
    await fs.writeFile(path.join(folder, 'backup.rar'), 'rar');
    await fs.writeFile(path.join(nested, 'report.pdf'), 'pdf');
    await fs.writeFile(path.join(nested, 'README'), 'readme');
    await fs.writeFile(path.join(metaDir, 'workspace.json'), '{}');

    const collected = await statFilesForStaging([folder]);
    const names = collected.map((c) => `${c.originalName}${c.ext}`);

    expect(names).toEqual(['archive.zip', 'backup.rar', 'README', 'report.pdf']);
  });

  it('allows undo when workspace root aliases resolve canonically and still blocks paths outside workspace', async () => {
    const baseTemp = await makeTempDir('referencer-alias-');
    const shortRoot = path.join(baseTemp, 'RUNNER~1_ws');
    const canonicalRoot = path.join(baseTemp, 'runneradmin_ws');
    const vaultDir = path.join(shortRoot, 'Vault');
    await fs.mkdir(vaultDir, { recursive: true });

    const ws = createDefaultWorkspace(shortRoot);
    ws.baseFolderName = 'Vault';
    await saveWorkspace(ws);

    const shortTarget = path.join(vaultDir, '1.1_doc.pdf');
    await fs.writeFile(shortTarget, 'alias-data');

    const origRealpath = fs.realpath.bind(fs);
    vi.spyOn(fs, 'realpath').mockImplementation(async (p) => {
      const s = path.resolve(String(p));
      if (s === shortRoot || s.startsWith(`${shortRoot}${path.sep}`)) {
        return canonicalRoot + s.slice(shortRoot.length);
      }
      return origRealpath(p);
    });

    await appendHistoryBatch(shortRoot, {
      id: 'alias-batch',
      timestampIso: new Date().toISOString(),
      mode: 'copy',
      summary: 'Alias path copy',
      createdDirs: [vaultDir],
      items: [
        {
          sourcePath: path.join(baseTemp, 'inbox', 'doc.pdf'),
          targetPath: shortTarget,
          mode: 'copy',
        },
      ],
      reverted: false,
    });

    const updated = await undoTransactionBatch(shortRoot, 'alias-batch');
    expect(updated.find((b) => b.id === 'alias-batch')?.reverted).toBe(true);
    await expect(fs.access(shortTarget)).rejects.toThrow();

    // Verify genuine out-of-workspace target paths are still rejected
    const outsideFile = path.join(baseTemp, 'outside.pdf');
    await fs.writeFile(outsideFile, 'outside');
    await appendHistoryBatch(shortRoot, {
      id: 'escape-batch',
      timestampIso: new Date().toISOString(),
      mode: 'copy',
      summary: 'Outside escape attempt',
      createdDirs: [],
      items: [
        {
          sourcePath: path.join(baseTemp, 'inbox', 'outside.pdf'),
          targetPath: outsideFile,
          mode: 'copy',
        },
      ],
      reverted: false,
    });

    await expect(undoTransactionBatch(shortRoot, 'escape-batch')).rejects.toThrow(
      /outside workspace/i
    );
    expect(await fs.readFile(outsideFile, 'utf-8')).toBe('outside');
  });
});
