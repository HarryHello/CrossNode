import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalEdit } from '../packages/tui/src/core/editor.ts';

test('external editor returns text and restores the terminal on success and failure', {
  skip: process.platform === 'win32',
}, () => {
  const events: string[] = [];
  const terminal = {
    enterAlternateScreen() { events.push('enter'); },
    exitAlternateScreen() { events.push('exit'); },
  };
  const draft = '原文 $(exit 1)';
  assert.equal(externalEdit(draft, terminal, "printf '追加' >>"), draft + '追加');
  assert.throws(() => externalEdit(draft, terminal, 'false'), /保留原草稿/);
  assert.deepEqual(events, ['enter', 'exit', 'enter', 'exit']);
});
