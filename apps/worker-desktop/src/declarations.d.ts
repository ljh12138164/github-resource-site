import type { DesktopApi } from './shared/ipc.ts';

declare global {
  const __OPENPICK_BUNDLED_ENV__: Record<string, string>;
  const __OPENPICK_BUNDLED_ENV_META__: {
    bundledAt: string;
    sourceFound: boolean;
    keys: string[];
  };

  interface Window {
    openpickDesktop: DesktopApi;
  }
}

export {};
