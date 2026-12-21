import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Terminal {
  enterAlternateScreen(): void;
  exitAlternateScreen(): void;
}

export function externalEdit(
  text: string,
  terminal?: Terminal,
  editor = process.env.VISUAL || process.env.EDITOR,
) {
  if (!editor) throw Error('请先设置 VISUAL 或 EDITOR，例如 vim 或 code --wait');
  const dir = mkdtempSync(join(tmpdir(), 'crossnode-edit-'));
  const file = join(dir, 'draft.md');
  try {
    writeFileSync(file, text, { mode: 0o600 });
    terminal?.enterAlternateScreen();
    try {
      // Only the user's editor command is shell syntax. Never interpolate the draft or its path.
      const child =
        process.platform === 'win32'
          ? spawnSync(
              process.env.ComSpec || 'cmd.exe',
              ['/d', '/s', '/c', editor + ' "%CROSSNODE_DRAFT%"'],
              { stdio: 'inherit', env: { ...process.env, CROSSNODE_DRAFT: file } },
            )
          : spawnSync('/bin/sh', ['-c', editor + ' "$1"', 'editor', file], { stdio: 'inherit' });
      if (child.error) throw child.error;
      if (child.status !== 0) throw Error('编辑器异常退出，已保留原草稿');
      return readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
    } finally {
      terminal?.exitAlternateScreen();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
