import { parseArgs } from 'node:util';
import { onExit } from 'signal-exit';
import React from 'react';
import pkg from '../../../package.json' with { type: 'json' };
import { createTuiStore, loadActivity } from './core/store.ts';
import { findDaemonConnection } from './transport/connection.ts';
import type { DaemonStatus, TuiBackgroundRun } from './core/types.ts';

const help = `CrossNode · 全屏终端工作台

用法
  crossnode [--project <path>] [--conversation <id>]
  crossnode status | ps [--json]
  crossnode --help | -h
  crossnode --version | -v

退出后后台任务继续运行，再次运行 crossnode 即可接回。`;

export function formatStatus(host: DaemonStatus | null, runs: TuiBackgroundRun[], json = false) {
  if (json) return JSON.stringify({ running: !!host, host, runs }, null, 2);
  if (!host) return 'CrossNode Host 未运行';
  const summary = `CrossNode ${host.headless ? 'headless' : 'desktop'} · PID ${host.pid} · ${host.origin} · ${host.activeClients} 客户端 · ${host.hasActiveWork ? '运行中' : '空闲'}`;
  const rows = runs.map((r) =>
    [r.projectName, r.kind, r.title, r.status, r.id]
      .join('\t')
      .replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' '),
  );
  return [
    summary,
    rows.length ? '项目\t类型\t名称\t状态\tID' : '没有活跃会话或 Swarm',
    ...rows,
  ].join('\n');
}

export async function main(args = process.argv.slice(2)) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      project: { type: 'string' },
      conversation: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log(pkg.version);
  if (positionals.length === 1 && ['status', 'ps'].includes(positionals[0])) {
    const connection = await findDaemonConnection();
    try {
      const runs = connection ? (await loadActivity(connection.client)).backgroundRuns : [];
      console.log(formatStatus(connection?.status ?? null, runs, values.json));
    } finally {
      connection?.close();
    }
    return;
  }
  if (positionals.length || values.json) throw new Error(help);
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('请在交互终端运行 crossnode，或使用 crossnode status。');
  const [{ render }, { App }] = await Promise.all([
    import('./ui-engine.js'),
    import('./ui/App.js'),
  ]);
  const store = createTuiStore({ project: values.project, conversation: values.conversation });
  const remove = onExit(() => {
    process.stdin.setRawMode?.(false);
    process.stdout.write(
      '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[?1049l',
    );
  });
  try {
    const instance = await render(
      React.createElement(App, { store, onExit: () => instance.unmount() }),
      { exitOnCtrlC: false },
    );
    try {
      void store.start().catch((error) => store.actions.showToast(String(error), 'error'));
      await instance.waitUntilExit();
    } finally {
      instance.unmount();
    }
  } finally {
    await store.dispose();
    remove();
  }
  if (store.getExitSummary().hasActiveWork)
    console.log('后台任务继续运行，再次运行 crossnode 即可接回。');
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
