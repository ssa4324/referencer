import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertOpenableDirectory,
  isBlockedOpenExtension,
  isUncPath,
  toFsKey,
  WorkspaceAccessGuard,
} from '../electron/security';
import { createDefaultWorkspace } from '../src/core/hierarchy';
import { createEmptyVirtualDraft } from '../src/core/virtualDraft';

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

describe('electron security helpers', () => {
  it('blocks UNC paths and dangerous executable/script extensions', () => {
    expect(isUncPath('\\\\server\\share\\file.pdf')).toBe(true);
    expect(isUncPath('//server/share/file.pdf')).toBe(true);
    expect(isUncPath('C:\\Users\\demo\\file.pdf')).toBe(false);

    expect(isBlockedOpenExtension('C:\\temp\\run.bat')).toBe('.bat');
    expect(isBlockedOpenExtension('C:\\temp\\payload.PS1')).toBe('.ps1');
    expect(isBlockedOpenExtension('C:\\temp\\script.py')).toBe('.py');
    expect(isBlockedOpenExtension('C:\\temp\\invoice.pdf')).toBeNull();
  });

  it('normalizes filesystem keys consistently with platform casing', () => {
    const sample = path.join('C:', 'Test', 'Sub', '..', 'File.PDF');
    const key = toFsKey(sample);
    if (process.platform === 'win32') {
      expect(key).toBe(path.resolve(sample).toLowerCase());
    } else {
      expect(key).toBe(path.resolve(sample));
    }
  });

  it('authorizes workspace roots and rejects unauthorized or UNC roots', async () => {
    const guard = new WorkspaceAccessGuard();
    const rootDir = await makeTempDir('referencer-sec-root-');
    const otherDir = await makeTempDir('referencer-sec-other-');

    await expect(guard.assertAuthorizedRoot(rootDir)).rejects.toThrow(/Unauthorized/i);
    await expect(guard.assertAuthorizedRoot('\\\\nas\\share')).rejects.toThrow(
      /Invalid workspace root/i
    );

    guard.authorizeRoot(rootDir);
    await expect(guard.assertAuthorizedRoot(rootDir)).resolves.toBe(rootDir);

    // Hydrates from recents callback when not yet cached
    await expect(
      guard.assertAuthorizedRoot(otherDir, async () => [{ rootPath: otherDir }])
    ).resolves.toBe(otherDir);
  });

  it('prevents renderer draft payloads or statPaths from approving arbitrary files', async () => {
    const guard = new WorkspaceAccessGuard();
    const rootDir = await makeTempDir('referencer-sec-ws-');
    const outsideDir = await makeTempDir('referencer-sec-outside-');
    const insideFile = path.join(rootDir, 'Vault', 'doc.pdf');
    const outsideApproved = path.join(outsideDir, 'approved.pdf');
    const outsideSecret = path.join(outsideDir, 'secret.pdf');

    await fs.mkdir(path.dirname(insideFile), { recursive: true });
    await fs.writeFile(insideFile, 'inside');
    await fs.writeFile(outsideApproved, 'approved');
    await fs.writeFile(outsideSecret, 'secret');

    guard.authorizeRoot(rootDir);
    guard.approveDraftPaths([{ sourcePath: outsideApproved }]);

    const ws = createDefaultWorkspace(rootDir);
    ws.baseFolderName = 'Vault';

    await expect(
      guard.assertApprovedDraftSource(ws, outsideApproved)
    ).resolves.toBeUndefined();
    await expect(
      guard.assertApprovedDraftSource(ws, insideFile)
    ).resolves.toBeUndefined();
    await expect(
      guard.assertApprovedDraftSource(ws, outsideSecret)
    ).rejects.toThrow(/unapproved/i);

    // filterApprovedOrWorkspacePaths rejects unapproved outside files
    const allowedStatPaths = await guard.filterApprovedOrWorkspacePaths([
      outsideApproved,
      outsideSecret,
      insideFile,
      '\\\\evil\\share\\a.pdf',
    ]);
    expect(allowedStatPaths).toEqual([outsideApproved, insideFile]);

    // filterDraftToApprovedSources strips unapproved outside files and does not approve them
    const draft = createEmptyVirtualDraft();
    draft.files = [
      {
        id: '1',
        relPath: 'approved.pdf',
        sourcePath: outsideApproved,
        originalName: 'approved',
        ext: '.pdf',
        sizeBytes: 8,
        mtimeMs: 1,
      },
      {
        id: '2',
        relPath: 'secret.pdf',
        sourcePath: outsideSecret,
        originalName: 'secret',
        ext: '.pdf',
        sizeBytes: 6,
        mtimeMs: 1,
      },
    ];
    const filtered = await guard.filterDraftToApprovedSources(rootDir, draft);
    expect(filtered.files.map((f) => f.id)).toEqual(['1']);
    expect(guard.isApprovedDraftPath(outsideSecret)).toBe(false);
  });

  it('verifies openable directories exist and stay inside the authorized root', async () => {
    const rootDir = await makeTempDir('referencer-open-root-');
    const outsideDir = await makeTempDir('referencer-open-outside-');
    const baseDir = path.join(rootDir, 'Vault');
    await fs.mkdir(baseDir, { recursive: true });

    const real = await assertOpenableDirectory(rootDir, baseDir);
    expect(toFsKey(real)).toBe(toFsKey(await fs.realpath(baseDir)));

    await expect(
      assertOpenableDirectory(rootDir, path.join(rootDir, 'Missing'))
    ).rejects.toThrow(/does not exist/i);
    await expect(assertOpenableDirectory(rootDir, outsideDir)).rejects.toThrow(
      /outside Base Folder/i
    );
  });
});
