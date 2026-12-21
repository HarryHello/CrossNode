import { build } from 'esbuild';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = process.env.CROSSNODE_BUILD_OUTPUT
  ? path.resolve(process.env.CROSSNODE_BUILD_OUTPUT, 'tui')
  : path.join(repoRoot, 'dist', 'tui');
const outfile = path.join(outputDir, 'crossnode-tui.mjs');

await fs.mkdir(outputDir, { recursive: true });

await build({
  entryPoints: [path.join(repoRoot, 'packages', 'tui', 'src', 'cli.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  jsx: 'automatic',
  minify: false,
  sourcemap: false,
  external: ['bufferutil', 'utf-8-validate', 'react-devtools-core', 'sharp'],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { createRequire as __crossnodeCreateRequire } from 'node:module';",
      'const require = __crossnodeCreateRequire(import.meta.url);',
    ].join('\n'),
  },
});

if (process.platform !== 'win32') {
  await fs.chmod(outfile, 0o755);
}

console.log(`Built CrossNode TUI bundle: ${outfile}`);
