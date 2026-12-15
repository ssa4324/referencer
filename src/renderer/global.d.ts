/// <reference types="vite/client" />
import type { ReferencerApi } from '../../electron/preload';

declare global {
  const __APP_VERSION__: string | undefined;

  interface Window {
    referencerApi: ReferencerApi;
  }
}

export {};
