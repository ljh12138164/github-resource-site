import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';
import { loadBundledEnvForBuild } from './env-loader.mts';

const bundledEnv = loadBundledEnvForBuild(import.meta.dirname);

const externals = Array.from(
  new Set([
    'electron',
    'sharp',
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
    'node:sqlite',
    'bun:sqlite',
  ]),
);

// https://vitejs.dev/config
export default defineConfig({
  define: {
    __OPENPICK_BUNDLED_ENV__: JSON.stringify(bundledEnv.values),
    __OPENPICK_BUNDLED_ENV_META__: JSON.stringify(bundledEnv.meta),
  },
  resolve: {
    conditions: ['node', 'import', 'module', 'default'],
  },
  build: {
    rollupOptions: {
      external: externals,
    },
  },
});
