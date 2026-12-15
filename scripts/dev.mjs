import { createServer } from 'vite';
import { context } from 'esbuild';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');
const rootDir = process.cwd();

async function startDev() {
  const server = await createServer({
    configFile: path.join(rootDir, 'vite.config.ts'),
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 5173;
  const devUrl = `http://localhost:${port}`;

  // Pre-warm main entry and dependency bundle before Electron requests the page
  server.warmupRequest('/src/renderer/main.tsx').catch(() => {});

  const [mainCtx, preloadCtx, workerCtx] = await Promise.all([
    context({
      entryPoints: [path.join(rootDir, 'electron/main.ts')],
      outfile: path.join(rootDir, 'dist-electron/main.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      sourcemap: true,
    }),
    context({
      entryPoints: [path.join(rootDir, 'electron/preload.ts')],
      outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      sourcemap: true,
    }),
    context({
      entryPoints: [path.join(rootDir, 'electron/preview-worker.ts')],
      outfile: path.join(rootDir, 'dist-electron/preview-worker.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      sourcemap: true,
    }),
  ]);

  await Promise.all([mainCtx.rebuild(), preloadCtx.rebuild(), workerCtx.rebuild()]);
  await Promise.all([mainCtx.watch(), preloadCtx.watch(), workerCtx.watch()]);

  const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronBinary, ['.'], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  const cleanup = async () => {
    await Promise.all([
      mainCtx.dispose(),
      preloadCtx.dispose(),
      workerCtx.dispose(),
      server.close(),
    ]);
  };

  child.on('exit', async (code) => {
    await cleanup();
    process.exit(code ?? 0);
  });

  process.on('SIGINT', async () => {
    child.kill();
    await cleanup();
    process.exit(0);
  });
}

startDev().catch((err) => {
  console.error(err);
  process.exit(1);
});
