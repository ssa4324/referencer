import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';

const rootDir = process.cwd();
const isRelease =
  process.argv.includes('--release') || process.env.REFERENCER_RELEASE === '1';

async function buildElectron() {
  await fs.rm(path.join(rootDir, 'dist-electron'), {
    recursive: true,
    force: true,
  });

  const shared = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: !isRelease,
    minify: isRelease,
  };

  await Promise.all([
    build({
      ...shared,
      entryPoints: [path.join(rootDir, 'electron/main.ts')],
      outfile: path.join(rootDir, 'dist-electron/main.cjs'),
    }),
    build({
      ...shared,
      entryPoints: [path.join(rootDir, 'electron/preload.ts')],
      outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
    }),
    build({
      ...shared,
      entryPoints: [path.join(rootDir, 'electron/preview-worker.ts')],
      outfile: path.join(rootDir, 'dist-electron/preview-worker.cjs'),
    }),
  ]);
}

buildElectron().catch((err) => {
  console.error(err);
  process.exit(1);
});
