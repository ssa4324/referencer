import type { Dirent, Stats } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectScannedFileSources,
  scanFolderForImport,
} from '../electron/import-scanner';
import { WorkspaceAccessGuard } from '../electron/security';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeDirent(
  name: string,
  kind: 'file' | 'dir' | 'symlink'
): Dirent {
  return {
    name,
    parentPath: '',
    path: '',
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'dir',
    isSymbolicLink: () => kind === 'symlink',
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
  } as unknown as Dirent;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe('import-scanner', () => {
  it('scans nested hierarchies, normalizes POSIX relPaths, sorts deterministically, and skips .referencer', async () => {
    const rootDir = await makeTempDir('referencer-import-scan-');

    await fs.mkdir(path.join(rootDir, '.referencer', 'nested'), { recursive: true });
    await fs.writeFile(path.join(rootDir, '.referencer', 'workspace.json'), '{"ok":true}');
    await fs.writeFile(path.join(rootDir, '.referencer', 'nested', 'draft.json'), '{}');

    await fs.mkdir(path.join(rootDir, '10. Ten'), { recursive: true });
    await fs.mkdir(path.join(rootDir, '2. Beta'), { recursive: true });
    await fs.mkdir(path.join(rootDir, '1. Alpha', '1.1 Intro'), { recursive: true });

    await fs.writeFile(path.join(rootDir, 'README'), 'root readme');
    await fs.writeFile(path.join(rootDir, '.gitignore'), 'node_modules');
    await fs.writeFile(path.join(rootDir, '1. Alpha', 'file_10.pdf'), 'ten');
    await fs.writeFile(path.join(rootDir, '1. Alpha', 'file_2.pdf'), 'two');
    await fs.writeFile(
      path.join(rootDir, '1. Alpha', '1.1 Intro', 'archive.tar.gz'),
      'gzipped'
    );

    const realpathSpy = vi.spyOn(fs, 'realpath');
    const tree = await scanFolderForImport(rootDir);

    // Non-symlink traversal only calls realpath once for the root directory
    expect(realpathSpy).toHaveBeenCalledTimes(1);

    expect(tree.scanIssues).toEqual([]);
    expect(tree.root.name).toBe(path.basename(rootDir));
    expect(tree.root.relPath).toBe('');
    expect(tree.root.absPath).toBe(path.resolve(rootDir));

    expect(tree.root.files.map((f) => f.name)).toEqual(['.gitignore', 'README']);
    expect(tree.root.files[0]).toMatchObject({
      name: '.gitignore',
      stem: '.gitignore',
      ext: '',
      relPath: '.gitignore',
      sourcePath: path.join(rootDir, '.gitignore'),
    });

    // .referencer skipped; subdirs sorted naturally
    expect(tree.root.subdirs.map((d) => d.name)).toEqual([
      '1. Alpha',
      '2. Beta',
      '10. Ten',
    ]);

    const alpha = tree.root.subdirs[0];
    expect(alpha.relPath).toBe('1. Alpha');
    expect(alpha.files.map((f) => f.name)).toEqual(['file_2.pdf', 'file_10.pdf']);
    expect(alpha.files[0]).toMatchObject({
      name: 'file_2.pdf',
      stem: 'file_2',
      ext: '.pdf',
      relPath: '1. Alpha/file_2.pdf',
      sourcePath: path.join(rootDir, '1. Alpha', 'file_2.pdf'),
      sizeBytes: 3,
    });
    expect(alpha.files[0].mtimeMs).toBeGreaterThan(0);

    const intro = alpha.subdirs[0];
    expect(intro.relPath).toBe('1. Alpha/1.1 Intro');
    expect(intro.files[0]).toMatchObject({
      name: 'archive.tar.gz',
      stem: 'archive.tar',
      ext: '.gz',
      relPath: '1. Alpha/1.1 Intro/archive.tar.gz',
    });

    // collectScannedFileSources returns all non-.referencer files and integrates with accessGuard
    const sources = collectScannedFileSources(tree.root);
    expect(sources).toHaveLength(5);
    const guard = new WorkspaceAccessGuard();
    guard.approveDraftPaths(sources);
    expect(guard.isApprovedDraftPath(path.join(rootDir, '1. Alpha', 'file_2.pdf'))).toBe(true);
    expect(guard.isApprovedDraftPath(path.join(rootDir, '.referencer', 'workspace.json'))).toBe(
      false
    );
  });

  it('validates rootDirPath against UNC paths, missing folders, and non-directory paths', async () => {
    await expect(scanFolderForImport('')).rejects.toThrow(/Invalid folder path/i);
    await expect(scanFolderForImport('\\\\server\\share\\folder')).rejects.toThrow(/UNC/i);
    await expect(scanFolderForImport('//server/share/folder')).rejects.toThrow(/UNC/i);

    const tempDir = await makeTempDir('referencer-invalid-scan-');
    await expect(scanFolderForImport(path.join(tempDir, 'does-not-exist'))).rejects.toThrow(
      /does not exist/i
    );

    const filePath = path.join(tempDir, 'single-file.txt');
    await fs.writeFile(filePath, 'hello');
    await expect(scanFolderForImport(filePath)).rejects.toThrow(/not a directory/i);
  });

  it('records scanIssues on symlink cycles, broken symlinks, and unreadable entries without failing silently', async () => {
    const rootDir = await makeTempDir('referencer-issues-scan-');
    const docsDir = path.join(rootDir, '1. Docs');
    const lockedDir = path.join(rootDir, '2. Locked');
    await fs.mkdir(docsDir, { recursive: true });
    await fs.mkdir(lockedDir, { recursive: true });
    const goodFile = path.join(docsDir, 'notes.txt');
    const unreadableFile = path.join(docsDir, 'secret.pdf');
    await fs.writeFile(goodFile, 'ok');
    await fs.writeFile(unreadableFile, 'secret');

    const cycleLink = path.join(docsDir, 'loop-back');
    const brokenLink = path.join(rootDir, 'broken-link');

    const origReaddir = fs.readdir.bind(fs);
    const origStat = fs.stat.bind(fs);
    const origRealpath = fs.realpath.bind(fs);
    const realRoot = await origRealpath(rootDir);

    vi.spyOn(fs, 'readdir').mockImplementation((async (
      targetPath: Parameters<typeof fs.readdir>[0],
      options?: Parameters<typeof fs.readdir>[1]
    ) => {
      const targetStr = String(targetPath);
      if (targetStr === lockedDir) {
        const err = new Error('permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      const realEntries = await origReaddir(targetPath, options as { withFileTypes: true });
      if (targetStr === rootDir) {
        return [...realEntries, makeFakeDirent('broken-link', 'symlink')];
      }
      if (targetStr === docsDir) {
        return [...realEntries, makeFakeDirent('loop-back', 'symlink')];
      }
      return realEntries;
    }) as unknown as typeof fs.readdir);

    vi.spyOn(fs, 'stat').mockImplementation(async (targetPath) => {
      const targetStr = String(targetPath);
      if (targetStr === brokenLink) {
        const err = new Error('no such file or directory') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      if (targetStr === unreadableFile) {
        const err = new Error('permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      if (targetStr === cycleLink) {
        return {
          isDirectory: () => true,
          isFile: () => false,
          size: 0,
          mtimeMs: 1,
        } as Stats;
      }
      return origStat(targetPath);
    });

    vi.spyOn(fs, 'realpath').mockImplementation(async (targetPath) => {
      if (String(targetPath) === cycleLink) {
        return realRoot;
      }
      return origRealpath(targetPath);
    });

    const tree = await scanFolderForImport(rootDir);

    expect(collectScannedFileSources(tree.root)).toEqual([{ sourcePath: goodFile }]);
    expect(tree.scanIssues).toHaveLength(4);
    expect(tree.scanIssues.some((i) => i.path === cycleLink && /cycle/i.test(i.reason))).toBe(
      true
    );
    expect(
      tree.scanIssues.some(
        (i) => i.path === brokenLink && /broken|unreadable/i.test(i.reason)
      )
    ).toBe(true);
    expect(
      tree.scanIssues.some(
        (i) => i.path === unreadableFile && /Unable to read file/i.test(i.reason)
      )
    ).toBe(true);
    expect(
      tree.scanIssues.some(
        (i) => i.path === lockedDir && /Unable to read directory/i.test(i.reason)
      )
    ).toBe(true);
  });

  it('never modifies scanned source files, contents, or mtimes on disk', async () => {
    const rootDir = await makeTempDir('referencer-readonly-scan-');
    const fileA = path.join(rootDir, 'contract.txt');
    const nestedDir = path.join(rootDir, '1. Legal');
    const fileB = path.join(nestedDir, 'addendum.md');

    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(fileA, 'original-content-a');
    await fs.writeFile(fileB, 'original-content-b');

    const fixedTime = new Date('2024-01-15T10:30:00.000Z');
    await fs.utimes(fileA, fixedTime, fixedTime);
    await fs.utimes(fileB, fixedTime, fixedTime);

    const beforeStatA = await fs.stat(fileA);
    const beforeStatB = await fs.stat(fileB);

    const tree = await scanFolderForImport(rootDir);
    expect(collectScannedFileSources(tree.root)).toHaveLength(2);

    const afterStatA = await fs.stat(fileA);
    const afterStatB = await fs.stat(fileB);
    expect(afterStatA.mtimeMs).toBe(beforeStatA.mtimeMs);
    expect(afterStatB.mtimeMs).toBe(beforeStatB.mtimeMs);
    expect(await fs.readFile(fileA, 'utf-8')).toBe('original-content-a');
    expect(await fs.readFile(fileB, 'utf-8')).toBe('original-content-b');
  });

  it('efficiently scans a 1,000+ file directory tree within budget', async () => {
    const rootDir = await makeTempDir('referencer-perf-scan-');
    const dirCount = 24;
    const filesPerDir = 50; // 1,200 files total

    await Promise.all(
      Array.from({ length: dirCount }, async (_, dIdx) => {
        const dirPath = path.join(rootDir, `${dIdx + 1}. Folder ${dIdx + 1}`);
        await fs.mkdir(dirPath, { recursive: true });
        await Promise.all(
          Array.from({ length: filesPerDir }, (_, fIdx) =>
            fs.writeFile(
              path.join(dirPath, `item_${fIdx + 1}.txt`),
              `content-${dIdx}-${fIdx}`
            )
          )
        );
      })
    );

    const startMs = performance.now();
    const tree = await scanFolderForImport(rootDir);
    const elapsedMs = performance.now() - startMs;

    const sources = collectScannedFileSources(tree.root);
    expect(sources).toHaveLength(dirCount * filesPerDir);
    expect(tree.scanIssues).toEqual([]);
    expect(elapsedMs).toBeLessThan(10_000);
  });

  it('blocks symlinks targeting remote UNC paths before following or statting them', async () => {
    const rootDir = await makeTempDir('referencer-unc-symlink-scan-');
    const localFile = path.join(rootDir, '1.1_local.pdf');
    await fs.writeFile(localFile, 'ok');

    const origReaddir = fs.readdir.bind(fs);
    const origStat = fs.stat.bind(fs);
    const origReadlink = fs.readlink.bind(fs);

    const uncSymlinkPath = path.join(rootDir, 'remote-unc-link');
    const statSpy = vi.spyOn(fs, 'stat').mockImplementation(async (targetPath) => {
      return origStat(targetPath);
    });
    vi.spyOn(fs, 'readdir').mockImplementation((async (
      targetPath: Parameters<typeof fs.readdir>[0],
      options?: Parameters<typeof fs.readdir>[1]
    ) => {
      const realEntries = await origReaddir(targetPath, options as { withFileTypes: true });
      if (String(targetPath) === rootDir) {
        return [...realEntries, makeFakeDirent('remote-unc-link', 'symlink')];
      }
      return realEntries;
    }) as unknown as typeof fs.readdir);
    vi.spyOn(fs, 'readlink').mockImplementation(async (targetPath) => {
      if (String(targetPath) === uncSymlinkPath) {
        return '\\\\fileserver\\share\\secret.pdf';
      }
      return origReadlink(targetPath);
    });

    const tree = await scanFolderForImport(rootDir);

    expect(collectScannedFileSources(tree.root)).toEqual([{ sourcePath: localFile }]);
    expect(
      tree.scanIssues.some(
        (i) => i.path === uncSymlinkPath && /UNC/i.test(i.reason)
      )
    ).toBe(true);
    expect(statSpy).not.toHaveBeenCalledWith(uncSymlinkPath);
  });
});
