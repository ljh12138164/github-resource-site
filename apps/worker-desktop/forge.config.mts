import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

function resolvePackageRoot(req: NodeRequire, name: string): string {
  for (const subpath of [
    `${name}/package.json`,
    `${name}/package`,
    `${name}/versions`,
    name,
  ]) {
    try {
      let dir = path.dirname(req.resolve(subpath));
      while (dir !== path.dirname(dir)) {
        const pkgJson = path.join(dir, 'package.json');
        if (
          existsSync(pkgJson) &&
          JSON.parse(readFileSync(pkgJson, 'utf8')).name === name
        ) {
          return dir;
        }
        dir = path.dirname(dir);
      }
    } catch {
      // Try next export subpath.
    }
  }
  throw new Error(`Cannot locate runtime package for ${name}`);
}

async function copySharpRuntimeDeps(
  buildPath: string,
  platform: string,
  arch: string,
): Promise<void> {
  const workerCoreRequire = createRequire(
    path.resolve(
      import.meta.dirname,
      '../../packages/worker-core/package.json',
    ),
  );
  const sharpDir = resolvePackageRoot(workerCoreRequire, 'sharp');
  const sharpRequire = createRequire(path.join(sharpDir, 'package.json'));

  const packages: Array<{ name: string; dir: string }> = [
    { name: 'sharp', dir: sharpDir },
  ];
  for (const name of ['@img/colour', 'detect-libc', 'semver']) {
    packages.push({ name, dir: resolvePackageRoot(sharpRequire, name) });
  }

  const suffixes =
    platform === 'linux'
      ? [`linux-${arch}`, `linuxmusl-${arch}`]
      : [`${platform}-${arch}`];
  for (const suffix of suffixes) {
    for (const prefix of ['@img/sharp-', '@img/sharp-libvips-']) {
      const name = `${prefix}${suffix}`;
      try {
        packages.push({ name, dir: resolvePackageRoot(sharpRequire, name) });
      } catch {
        // Only the host/target optional binary packages are installed by pnpm.
      }
    }
  }

  for (const { name, dir } of packages) {
    const dest = path.join(buildPath, 'node_modules', ...name.split('/'));
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(dir, dest, { recursive: true, dereference: true });
  }
}

const config: ForgeConfig = {
  packagerConfig: {
    name: 'OpenPick Worker',
    executableName: 'OpenPick Worker',
    icon: path.resolve(import.meta.dirname, 'assets/icon'),
    appBundleId: 'cn.ljhboard.openpick.worker',
    appCategoryType: 'public.app-category.developer-tools',
    asar: {
      unpack: '**/{*.node,*.dylib,*.so,*.so.*,*.dll}',
    },
    extendInfo: {
      LSBackgroundOnly: false,
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
      },
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ['darwin']),
    new MakerRpm({}),
    new MakerDeb({}),
  ],
  hooks: {
    packageAfterPrune: async (
      _forgeConfig,
      buildPath,
      _electronVersion,
      platform,
      arch,
    ) => {
      await copySharpRuntimeDeps(buildPath, platform, arch);
    },
  },
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
