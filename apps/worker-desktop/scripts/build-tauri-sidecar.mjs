import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arch = { arm64: ['aarch64', 'arm64'], x64: ['x86_64', 'x64'] };
if (process.platform !== 'darwin' || !Object.hasOwn(arch, process.arch)) {
  console.error(
    'Build the Tauri app on a supported macOS host (arm64 or x64).',
  );
  process.exit(1);
}
const [rustArch, bunArch] = arch[process.arch];
if (
  process.env.TAURI_ENV_TARGET_TRIPLE &&
  process.env.TAURI_ENV_TARGET_TRIPLE !== `${rustArch}-apple-darwin`
) {
  console.error(
    'Cross-target or universal Tauri packaging is not supported; build natively.',
  );
  process.exit(1);
}

// Tauri invokes this script via `node`; re-exec under Bun so Bun.build can patch sharp's native loader.
if (typeof Bun === 'undefined') {
  const res = spawnSync(
    'bun',
    ['--no-env-file', 'run', fileURLToPath(import.meta.url)],
    { stdio: 'inherit' },
  );
  if (res.error) console.error(res.error.message);
  process.exit(res.status ?? 1);
}

function resolvePackageRoot(req, name) {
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

const app = fileURLToPath(new URL('..', import.meta.url));
const outDir = path.join(app, 'src-tauri', 'binaries');
mkdirSync(outDir, { recursive: true });

// Stage sharp's native addon + libvips dylib preserving the 2-level @rpath relative layout.
const workerCoreRequire = createRequire(
  path.resolve(app, '../../packages/worker-core/package.json'),
);
const sharpDir = resolvePackageRoot(workerCoreRequire, 'sharp');
const sharpRequire = createRequire(path.join(sharpDir, 'package.json'));
const sharpPkgName = `@img/sharp-darwin-${bunArch}`;
const libvipsPkgName = `@img/sharp-libvips-darwin-${bunArch}`;
const sharpNativeLibDir = path.join(
  resolvePackageRoot(sharpRequire, sharpPkgName),
  'lib',
);
const libvipsLibDir = path.join(
  resolvePackageRoot(sharpRequire, libvipsPkgName),
  'lib',
);
const sharpNodeFile = readdirSync(sharpNativeLibDir).find((f) =>
  f.endsWith('.node'),
);
if (!sharpNodeFile) {
  throw new Error(`Missing .node binary in ${sharpNativeLibDir}`);
}

const sharpResourcesDir = path.join(app, 'src-tauri', 'resources', 'sharp');
rmSync(sharpResourcesDir, { recursive: true, force: true });
cpSync(
  sharpNativeLibDir,
  path.join(sharpResourcesDir, `sharp-darwin-${bunArch}`, 'lib'),
  { recursive: true, dereference: true },
);
cpSync(
  libvipsLibDir,
  path.join(sharpResourcesDir, `sharp-libvips-darwin-${bunArch}`, 'lib'),
  { recursive: true, dereference: true },
);

const sharpNodeRelPaths = [
  `../Resources/sharp/sharp-darwin-${bunArch}/lib/${sharpNodeFile}`,
  `../resources/sharp/sharp-darwin-${bunArch}/lib/${sharpNodeFile}`,
];

const outfile = path.join(
  outDir,
  `openpick-worker-sidecar-${rustArch}-apple-darwin`,
);

const result = await Bun.build({
  entrypoints: [path.join(app, 'src/main/tauri-sidecar.ts')],
  target: 'bun',
  compile: {
    target: `bun-darwin-${bunArch}`,
    outfile,
    autoloadDotenv: false,
    autoloadBunfig: false,
    execArgv: ['--smol'],
  },
  plugins: [
    {
      name: 'sharp-native-from-resources',
      setup(build) {
        build.onLoad(
          { filter: /[/\\]sharp[/\\]dist[/\\]sharp\.mjs$/ },
          (args) => {
            const src = readFileSync(args.path, 'utf8');
            const injected = `import { existsSync as __sharpExists } from "node:fs";
import __sharpPath from "node:path";
const errors = [];
let sharp;
for (const __rel of ${JSON.stringify(sharpNodeRelPaths)}) {
  const __cand = __sharpPath.resolve(__sharpPath.dirname(process.execPath), __rel);
  if (__sharpExists(__cand)) { try { sharp = require(__cand); break; } catch (e) { errors.push(e); } }
}`;
            const patched = src
              .replace('const errors = [];\n', '')
              .replace('const errors = [];\r\n', '')
              .replace('let sharp;', injected);
            if (patched === src) {
              throw new Error(`Failed to patch sharp loader in ${args.path}`);
            }
            return { contents: patched, loader: 'js' };
          },
        );
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
