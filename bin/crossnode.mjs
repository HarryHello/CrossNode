#!/usr/bin/env node
import { existsSync } from 'node:fs';

if (!existsSync(new URL('../dist/tui/crossnode-tui.mjs', import.meta.url))) {
  console.error('找不到 CrossNode TUI，请先运行 npm run build:tui。');
  process.exitCode = 1;
} else {
  try {
    const { main } = await import('../dist/tui/crossnode-tui.mjs');
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
