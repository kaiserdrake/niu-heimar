// Writes the standalone SDK archive that installed plugins depend on.
// The workspace package points at the TypeScript sources; the archive ships compiled files.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(process.argv[2] ?? join(root, 'dist'));
const stage = mkdtempSync(join(tmpdir(), '9hub-sdk-'));

try {
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json'), '--outDir', join(stage, 'dist/lib')],
    { cwd: root, stdio: 'inherit' });
  for (const entry of ['src', 'README.md']) cpSync(join(root, entry), join(stage, entry), { recursive: true });

  const { devDependencies, scripts, ...manifest } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  writeFileSync(join(stage, 'package.json'), JSON.stringify(
    { ...manifest, main: './dist/lib/index.js', types: './dist/lib/index.d.ts' }, null, 2) + '\n');

  mkdirSync(out, { recursive: true });
  const npm = process.env.npm_execpath;
  execFileSync(npm ? process.execPath : 'npm', [...npm ? [npm] : [], 'pack', '--pack-destination', out],
    { cwd: stage, stdio: 'inherit' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
