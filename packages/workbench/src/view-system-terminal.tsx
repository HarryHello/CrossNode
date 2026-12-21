import { useState } from 'react';
import { client } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { t, useLocale } from './lib-i18n.ts';
import type { Tone } from './lib-labels.ts';
import { toast } from './lib-store.ts';
import { Button, ErrorNote, Loading, Notice, Pill, useAction } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';
import type {
  TerminalPathActionResult,
  TerminalPathState,
  TerminalPathStatus,
} from '../../client/src/types.ts';

function stateMeta(state: TerminalPathState): { label: string; tone: Tone } {
  switch (state) {
    case 'installed':
      return { label: t('已加入环境变量', 'Added to PATH'), tone: 'ended' };
    case 'needs_path_update':
      return { label: t('需要修复 PATH 配置', 'PATH configuration needs repair'), tone: 'wait' };
    case 'outdated':
      return { label: t('已安装但指向旧路径', 'Installed with outdated target'), tone: 'wait' };
    case 'conflict':
      return { label: t('存在同名冲突', 'Conflicting target'), tone: 'bad' };
    case 'runtime_unavailable':
      return { label: t('TUI 运行时不可用', 'TUI runtime unavailable'), tone: 'bad' };
    case 'not_installed':
    default:
      return { label: t('尚未加入环境变量', 'Not in PATH'), tone: 'muted' };
  }
}

function installLabel(state: TerminalPathState): string {
  if (state === 'needs_path_update') return t('修复 PATH 配置', 'Repair PATH configuration');
  if (state === 'outdated') return t('更新环境变量配置', 'Update PATH configuration');
  return t('加入环境变量', 'Add to PATH');
}

function stateDescription(current: TerminalPathStatus): string {
  switch (current.state) {
    case 'installed':
      return t(
        '新打开终端后运行 crossnode 即可启动 TUI。',
        'Open a new terminal and run crossnode to start the TUI.',
      );
    case 'needs_path_update':
      return t(
        '命令脚本已存在，但当前 Shell 或用户 PATH 尚未配置，请修复 PATH 配置。',
        'The command script exists, but the current shell or user PATH is not configured yet. Repair the PATH configuration.',
      );
    case 'outdated':
      return t(
        '已安装的命令仍指向旧路径：{0}。请更新为当前版本。',
        'The installed command still points to an older path: {0}. Update it to the current version.',
        { 0: current.existing_target_cli_path || current.existing_target_node_path || '—' },
      );
    case 'conflict':
      return t(
        '目标路径已存在非 CrossNode 管理的同名文件，不会自动覆盖。请先手动处理该文件，或使用下方手动命令运行。',
        'A non-CrossNode file already exists at the target path and will not be overwritten automatically. Resolve it manually or use the manual command below.',
      );
    case 'runtime_unavailable':
      return t(
        '缺少 TUI 打包产物，暂时无法加入环境变量。请安装完整应用或重新打包后刷新状态。',
        'The packaged TUI runtime is missing, so PATH integration is unavailable. Install the full app or rebuild the runtime, then refresh.',
      );
    case 'not_installed':
    default:
      return t(
        '尚未将 crossnode 加入环境变量。加入后即可在新终端中运行 crossnode。',
        'crossnode is not in PATH yet. Add it to run crossnode from new terminals.',
      );
  }
}

function PathList({ paths }: { paths: readonly string[] }) {
  if (paths.length === 0) return <span>—</span>;
  return (
    <div className="settings-tui-path-list">
      {paths.map((path, index) => (
        <span className="mono" key={`${path}:${index}`}>{path}</span>
      ))}
    </div>
  );
}

export function TerminalSettingsSection() {
  useLocale();
  const status = useResource<TerminalPathStatus>('settings-terminal-path', signal =>
    client.getTerminalPathStatus(signal),
  );
  const [snapshot, setSnapshot] = useState<TerminalPathStatus | null>(null);
  const [lastResult, setLastResult] = useState<TerminalPathActionResult | null>(null);
  const action = useAction();
  const current = snapshot ?? status.data ?? null;
  const meta = current ? stateMeta(current.state) : null;

  const refresh = () => {
    if (action.busy) return;
    setSnapshot(null);
    setLastResult(null);
    status.reload();
  };

  const runAction = async (kind: 'install' | 'remove') => {
    if (action.busy) return;
    const result = await action.run(kind, () => client.mutateTerminalPath(kind));
    if (!result) return;
    setSnapshot(result.status);
    setLastResult(result);
    if (result.status.state === 'conflict' || result.status.state === 'runtime_unavailable') {
      toast(
        result.status.state === 'conflict'
          ? t(
              '目标路径存在同名冲突，请手动处理后再试',
              'Target path conflicts with an existing file; resolve it before retrying',
            )
          : t(
              'TUI 运行时不可用，暂时无法修改环境变量',
              'TUI runtime is unavailable; PATH configuration cannot be changed',
            ),
        'bad',
      );
      return;
    }
    if (kind === 'install') {
      if (result.changed) {
        toast(t('已更新 crossnode 环境变量配置', 'Updated crossnode PATH configuration'), 'ok');
      } else if (result.status.state === 'installed') {
        toast(t('crossnode 环境变量配置已是最新', 'crossnode PATH configuration is already up to date'), 'info');
      } else {
        toast(t('未产生更改，请刷新状态后重试', 'No changes were made; refresh status and try again'), 'info');
      }
      return;
    }
    if (result.changed) {
      toast(t('已从环境变量移除 crossnode', 'Removed crossnode from PATH'), 'ok');
    } else if (result.status.state === 'not_installed') {
      toast(t('当前无需移除 crossnode', 'Nothing to remove'), 'info');
    } else {
      toast(t('未产生更改，请刷新状态后重试', 'No changes were made; refresh status and try again'), 'info');
    }
  };

  const copy = async (value: string, success: string) => {
    if (!value) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      toast(success, 'ok');
    } catch {
      toast(t('无法写入剪贴板，请手动复制。', 'Clipboard unavailable. Copy it manually.'), 'bad');
    }
  };

  const hasNotices = Boolean(
    current &&
      (current.state === 'runtime_unavailable' ||
        current.state === 'conflict' ||
        current.shadowed_by_other ||
        lastResult?.requires_new_shell),
  );
  const previousTargets = current
    ? [current.existing_target_cli_path, current.existing_target_node_path].filter(
        (value): value is string => Boolean(value),
      )
    : [];

  return (
    <div className="settings-stack">
      <section className="settings-card" aria-labelledby="settings-terminal-path">
        <div className="settings-card-head settings-card-head-border">
          <div>
            <h2 className="h2" id="settings-terminal-path">
              {t('将 crossnode 指令加入环境变量', 'Add crossnode to PATH')}
            </h2>
            <p>
              {t(
                '管理 Crossnode TUI 与命令行集成，让新打开的终端可直接运行 crossnode。',
                'Manage the Crossnode TUI and command-line integration so new terminals can run crossnode directly.',
              )}
            </p>
          </div>
          {meta ? <Pill tone={meta.tone}>{meta.label}</Pill> : null}
        </div>
        <div className="settings-card-body">
          <ErrorNote error={status.error} onRetry={refresh} />
          <ErrorNote error={action.error} />
          {!current && status.loading ? (
            <Loading label={t('正在读取终端环境状态', 'Loading terminal integration status')} />
          ) : null}
          {current ? (
            <>
              <div className="settings-tui-status">
                <p>{stateDescription(current)}</p>
              </div>
              {hasNotices ? (
                <div className="settings-tui-notices">
                  {current.state === 'runtime_unavailable' ? (
                    <Notice
                      tone="bad"
                      title={t('缺少 TUI 打包产物', 'Packaged TUI runtime unavailable')}
                      detail={
                        current.error_message ||
                        current.tui_bundle_path ||
                        t('未找到 TUI 运行时路径', 'No TUI runtime path found')
                      }
                    />
                  ) : null}
                  {current.state === 'conflict' ? (
                    <Notice
                      tone="bad"
                      title={t('同名冲突，不会自动覆盖', 'Conflicting file — not overwritten automatically')}
                      detail={current.shim_path || '—'}
                    />
                  ) : null}
                  {current.shadowed_by_other ? (
                    <Notice
                      tone="wait"
                      title={t('PATH 中存在优先级更高的同名命令', 'Another command shadows crossnode in PATH')}
                      detail={t(
                        '当前环境 PATH 优先命中 {0}。请同时检查 Shell 别名或函数，并运行核验命令确认。',
                        'PATH resolves to {0} first. Also check shell aliases or functions and run the verification command.',
                        { 0: current.host_path_first_hit || '—' },
                      )}
                    />
                  ) : null}
                  {lastResult?.requires_new_shell ? (
                    <Notice
                      tone="wait"
                      title={t('请重新打开终端使环境变量生效', 'Reopen your terminal to apply the PATH change')}
                      detail={t(
                        '当前已打开的终端不会自动更新环境变量。',
                        'Already-open terminals will not pick up the updated PATH automatically.',
                      )}
                    />
                  ) : null}
                </div>
              ) : null}
              <div className="settings-actions settings-tui-actions">
                {current.state === 'installed' ? (
                  <Button
                    variant="quiet"
                    small
                    icon="refresh"
                    busy={action.busy === 'install'}
                    disabled={!!action.busy}
                    onClick={() => void runAction('install')}
                  >
                    {t('重新同步', 'Resync')}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    small
                    busy={action.busy === 'install'}
                    disabled={
                      !!action.busy ||
                      current.state === 'runtime_unavailable' ||
                      current.state === 'conflict'
                    }
                    onClick={() => void runAction('install')}
                  >
                    {installLabel(current.state)}
                  </Button>
                )}
                {current.shim_managed || (current.managed_profile_files ?? []).length > 0 ? (
                  <Button
                    variant="danger"
                    small
                    busy={action.busy === 'remove'}
                    disabled={!!action.busy}
                    onClick={() => void runAction('remove')}
                  >
                    {t('从环境变量移除', 'Remove from PATH')}
                  </Button>
                ) : null}
                <Button
                  variant="quiet"
                  small
                  icon="refresh"
                  busy={status.loading}
                  disabled={!!action.busy}
                  onClick={refresh}
                >
                  {t('刷新状态', 'Refresh status')}
                </Button>
              </div>
              <div className="settings-tui-commands">
                <div className="settings-tui-command">
                  <div className="settings-tui-command-copy">
                    <span className="settings-tui-command-label">
                      {t('手动运行命令', 'Manual command')}
                    </span>
                    <code>{current.manual_command || '—'}</code>
                  </div>
                  <Button
                    small
                    variant="quiet"
                    icon="copy"
                    disabled={!current.manual_command}
                    onClick={() =>
                      void copy(current.manual_command, t('已复制手动运行命令', 'Copied manual command'))
                    }
                  >
                    {t('复制', 'Copy')}
                  </Button>
                </div>
                <div className="settings-tui-command">
                  <div className="settings-tui-command-copy">
                    <span className="settings-tui-command-label">
                      {t('终端核验命令', 'Verification command')}
                    </span>
                    <code>{current.verify_command || '—'}</code>
                  </div>
                  <Button
                    small
                    variant="quiet"
                    icon="copy"
                    disabled={!current.verify_command}
                    onClick={() =>
                      void copy(current.verify_command, t('已复制核验命令', 'Copied verification command'))
                    }
                  >
                    {t('复制', 'Copy')}
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>

      {current ? (
        <details className="settings-card settings-advanced">
          <summary>
            <span className="settings-advanced-title">
              <Icon name="terminal" size={16} />
              <b>{t('路径与配置详情', 'Paths & configuration details')}</b>
            </span>
            <span className="settings-advanced-right">
              <span className="settings-summary-hint">
                {t('指令、运行时与 Shell 配置', 'Command, runtime & shell profiles')}
              </span>
              <span className="settings-adv-chev" aria-hidden="true">
                <Icon name="chev" size={14} />
              </span>
            </span>
          </summary>
          <div className="settings-advanced-body">
            <dl className="settings-technical-kv">
              <div>
                <dt>{t('指令路径', 'Command path')}</dt>
                <dd className="mono">{current.shim_path || '—'}</dd>
              </div>
              <div>
                <dt>{t('Node 运行时', 'Node runtime')}</dt>
                <dd className="mono">{current.node_path || '—'}</dd>
              </div>
              <div>
                <dt>{t('CLI 入口', 'CLI entry')}</dt>
                <dd className="mono">{current.cli_entry_path || '—'}</dd>
              </div>
              {previousTargets.length > 0 ? (
                <div>
                  <dt>{t('旧目标路径', 'Previous target')}</dt>
                  <dd>
                    <PathList paths={previousTargets} />
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>{t('关联配置位置', 'Profile files')}</dt>
                <dd>
                  <PathList paths={current.profile_files ?? []} />
                </dd>
              </div>
              <div>
                <dt>{t('受管配置位置', 'Managed profile files')}</dt>
                <dd>
                  <PathList paths={current.managed_profile_files ?? []} />
                </dd>
              </div>
              {current.tui_bundle_path ? (
                <div>
                  <dt>{t('TUI 产物路径', 'TUI bundle path')}</dt>
                  <dd className="mono">{current.tui_bundle_path}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        </details>
      ) : null}
    </div>
  );
}
