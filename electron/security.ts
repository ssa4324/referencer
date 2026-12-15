import fs from 'node:fs/promises';
import path from 'node:path';
import type { VirtualDraftState, WorkspaceConfig } from '../src/core/types';
import { toFsKey } from './path-utils';
import { getFinalBaseDir } from './store';
import { assertRealPathInside } from './temp-explorer';

export { toFsKey };

export function isUncPath(targetPath: string): boolean {
  return /^(\\\\|\/\/)/.test(targetPath.trim());
}

export const BLOCKED_OPEN_EXTS = new Set([
  '.exe',
  '.msi',
  '.msix',
  '.msixbundle',
  '.appx',
  '.appxbundle',
  '.appref-ms',
  '.bat',
  '.cmd',
  '.ps1',
  '.psc1',
  '.psd1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.scr',
  '.com',
  '.pif',
  '.lnk',
  '.reg',
  '.hta',
  '.url',
  '.website',
  '.jar',
  '.py',
  '.chm',
  '.msc',
  '.cpl',
  '.scf',
  '.inf',
  '.dll',
  '.ocx',
  '.sys',
  '.application',
  '.settingcontent-ms',
  '.diagcab',
  '.library-ms',
  '.searchconnector-ms',
  '.gadget',
  '.sh',
  '.command',
  '.app',
  '.dmg',
  '.pkg',
  '.desktop',
]);

export function isBlockedOpenExtension(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return BLOCKED_OPEN_EXTS.has(ext) ? ext : null;
}

/**
 * Tracks authorized workspace roots and user-approved draft source files
 * so renderer IPC requests cannot read or open arbitrary filesystem paths.
 */
export class WorkspaceAccessGuard {
  private readonly authorizedRoots = new Map<string, string>();
  private readonly approvedDraftFileKeys = new Set<string>();

  authorizeRoot(rootPath: string): void {
    if (!rootPath || typeof rootPath !== 'string' || isUncPath(rootPath)) return;
    this.authorizedRoots.set(toFsKey(rootPath), path.resolve(rootPath));
  }

  unauthorizeRoot(rootPath: string): void {
    if (!rootPath || typeof rootPath !== 'string') return;
    this.authorizedRoots.delete(toFsKey(rootPath));
  }

  getAuthorizedRoots(): string[] {
    return [...this.authorizedRoots.values()];
  }

  async assertAuthorizedRoot(
    rootPath: string,
    loadRecents?: () => Promise<Array<{ rootPath: string }>>
  ): Promise<string> {
    if (!rootPath || typeof rootPath !== 'string' || isUncPath(rootPath)) {
      throw new Error('Invalid workspace root path.');
    }
    const key = toFsKey(rootPath);
    if (this.authorizedRoots.has(key)) {
      return rootPath;
    }
    if (loadRecents) {
      const recents = await loadRecents();
      for (const rw of recents) {
        if (rw.rootPath && !isUncPath(rw.rootPath)) {
          this.authorizeRoot(rw.rootPath);
        }
      }
    }
    if (!this.authorizedRoots.has(key)) {
      throw new Error('Unauthorized workspace directory.');
    }
    return rootPath;
  }

  approveDraftPaths(paths: Array<{ sourcePath?: string }>): void {
    for (const item of paths) {
      if (item && typeof item.sourcePath === 'string' && !isUncPath(item.sourcePath)) {
        this.approvedDraftFileKeys.add(toFsKey(item.sourcePath));
      }
    }
  }

  isApprovedDraftPath(sourcePath: string): boolean {
    if (!sourcePath || isUncPath(sourcePath)) return false;
    return this.approvedDraftFileKeys.has(toFsKey(sourcePath));
  }

  async isInsideAnyAuthorizedRoot(targetPath: string): Promise<string | null> {
    if (!targetPath || isUncPath(targetPath)) return null;
    const resolved = path.resolve(targetPath);
    for (const root of this.authorizedRoots.values()) {
      try {
        await assertRealPathInside(root, resolved);
        return root;
      } catch {
        // Check next authorized root
      }
    }
    return null;
  }

  async filterApprovedOrWorkspacePaths(paths: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '' || isUncPath(candidate)) {
        continue;
      }
      if (this.isApprovedDraftPath(candidate)) {
        out.push(candidate);
        continue;
      }
      const insideRoot = await this.isInsideAnyAuthorizedRoot(candidate);
      if (insideRoot) {
        this.approvedDraftFileKeys.add(toFsKey(candidate));
        out.push(candidate);
      }
    }
    return out;
  }

  async assertApprovedDraftSource(
    workspace: WorkspaceConfig,
    sourcePath?: string
  ): Promise<void> {
    if (!sourcePath || typeof sourcePath !== 'string' || sourcePath.trim() === '' || isUncPath(sourcePath)) {
      throw new Error('Invalid draft file path.');
    }
    const linkTarget = await fs.readlink(sourcePath).catch(() => null);
    if (linkTarget && isUncPath(linkTarget)) {
      throw new Error('Remote network paths are blocked.');
    }
    const realTarget = await fs.realpath(sourcePath).catch(() => null);
    if (realTarget && isUncPath(realTarget)) {
      throw new Error('Remote network paths are blocked.');
    }
    if (this.approvedDraftFileKeys.has(toFsKey(sourcePath))) {
      return;
    }
    if (workspace.baseFolderName) {
      const finalBase = getFinalBaseDir(workspace.rootPath, workspace.baseFolderName);
      try {
        await assertRealPathInside(finalBase, sourcePath);
        this.approvedDraftFileKeys.add(toFsKey(sourcePath));
        return;
      } catch {
        // Not inside Base Folder
      }
    }
    throw new Error('Refusing to access unapproved draft file path.');
  }

  /**
   * Ensures a renderer-submitted draft payload never introduces unapproved source paths
   * outside the authorized workspace root (without elevating new paths to approved).
   */
  async filterDraftToApprovedSources(
    rootPath: string,
    draft: VirtualDraftState
  ): Promise<VirtualDraftState> {
    const isAllowedSource = async (sourcePath: unknown): Promise<boolean> => {
      if (typeof sourcePath !== 'string' || sourcePath.trim() === '' || isUncPath(sourcePath)) {
        return false;
      }
      if (this.approvedDraftFileKeys.has(toFsKey(sourcePath))) {
        return true;
      }
      try {
        await assertRealPathInside(rootPath, sourcePath);
        return true;
      } catch {
        return false;
      }
    };

    const rawFiles = Array.isArray(draft.files) ? draft.files : [];
    const safeFiles = (
      await Promise.all(
        rawFiles.map(async (f) => ((await isAllowedSource(f?.sourcePath)) ? f : null))
      )
    ).filter((f): f is NonNullable<typeof f> => f !== null);

    let safeDeckFiles = draft.deckFiles;
    if (Array.isArray(draft.deckFiles)) {
      safeDeckFiles = (
        await Promise.all(
          draft.deckFiles.map(async (f) => ((await isAllowedSource(f?.sourcePath)) ? f : null))
        )
      ).filter((f): f is NonNullable<typeof f> => f !== null);
    }

    return {
      ...draft,
      files: safeFiles,
      ...(safeDeckFiles !== undefined ? { deckFiles: safeDeckFiles } : {}),
    };
  }
}

export async function assertOpenableDirectory(
  allowedRoot: string,
  targetDir: string
): Promise<string> {
  const resolved = path.resolve(targetDir);
  await assertRealPathInside(allowedRoot, resolved);
  const realDir = await fs.realpath(resolved).catch(() => null);
  if (!realDir) {
    throw new Error('Folder does not exist on disk yet — finalize files first.');
  }
  await assertRealPathInside(allowedRoot, realDir);
  const stat = await fs.stat(realDir).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error('Folder does not exist on disk yet — finalize files first.');
  }
  return realDir;
}
