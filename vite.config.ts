import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

const pkgJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8')
) as { version?: string };
const appVersion = pkgJson.version || '1.0.0';

const PRODUCTION_CSP = [
  "default-src 'self' blob:",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: referencer-preview:",
  "frame-src 'self' referencer-preview: blob:",
  "connect-src 'self' referencer-preview:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function copyPdfJsAssetsPlugin(): Plugin {
  return {
    name: 'referencer-copy-pdfjs-assets',
    apply: 'build',
    async writeBundle() {
      const srcRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
      const destRoot = path.resolve(__dirname, 'dist/pdfjs');
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        const srcDir = path.join(srcRoot, dir);
        const destDir = path.join(destRoot, dir);
        if (fs.existsSync(srcDir)) {
          await fs.promises.cp(srcDir, destDir, { recursive: true, force: true });
        }
      }
    },
  };
}

function productionCspPlugin(): Plugin {
  return {
    name: 'referencer-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const metaTag = `    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />\n`;
      return html.replace('<head>', `<head>\n${metaTag}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), productionCspPlugin(), copyPdfJsAssetsPlugin()],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'lucide-react'],
  },
  server: {
    warmup: {
      clientFiles: ['./src/renderer/main.tsx', './src/renderer/App.tsx'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@core': path.resolve(__dirname, 'src/core'),
    },
  },
});
