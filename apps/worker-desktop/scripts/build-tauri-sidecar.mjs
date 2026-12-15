import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const arch = { arm64: ['aarch64', 'arm64'], x64: ['x86_64', 'x64'] };
if (process.platform !== 'darwin' || !Object.hasOwn(arch, process.arch)) {
  console.error('Build the Tauri app on a supported macOS host (arm64 or x64).');
  process.exit(1);
}
const [rustArch, bunArch] = arch[process.arch];
if (process.env.TAURI_ENV_TARGET_TRIPLE && process.env.TAURI_ENV_TARGET_TRIPLE !== `${rustArch}-apple-darwin`) {
  console.error('Cross-target or universal Tauri packaging is not supported; build natively.');
  process.exit(1);
}
const outDir = path.join(app, 'src-tauri', 'binaries');
mkdirSync(outDir, { recursive: true });
const result = spawnSync('bun', [
  '--no-env-file', 'build', path.join(app, 'src/main/tauri-sidecar.ts'), '--compile', `--target=bun-darwin-${bunArch}`,
  '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--compile-exec-argv=--smol',
  '--outfile', path.join(outDir, `openpick-worker-sidecar-${rustArch}-apple-darwin`),
], { cwd: app, stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
