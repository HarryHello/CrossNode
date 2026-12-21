import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiAgentProvider, TuiState } from '../core/types.js';
import { THEME, visibleRows, clampIndex, fitHeaderPair, fitWidth, formatShortPath, isModifiedKey } from './theme.js';
import { measureEndCaret, useInputCursor } from './input-cursor.ts';

const PROVIDERS: readonly TuiAgentProvider[] = [
  'claude',
  'codex',
  'antigravity',
  'minimax',
  'zcode',
  'grok',
  'pi',
  'dsh',
];

export interface AgentsManagerOverlayProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
  onClose: () => void;
}

export function AgentsManagerOverlay({
  state,
  actions,
  columns,
  rows,
  isActive,
  onClose,
}: AgentsManagerOverlayProps): React.JSX.Element {
  const [mode, setMode] = useState<'list' | 'discover' | 'add' | 'confirm_delete'>('list');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [discoverIdx, setDiscoverIdx] = useState(0);

  // Manual register form state
  const [providerIdx, setProviderIdx] = useState(0);
  const [fieldIdx, setFieldIdx] = useState(0); // 0: name, 1: executable, 2: model, 3: effort
  const [nameInput, setNameInput] = useState('');
  const [execInput, setExecInput] = useState('');
  const [modelInput, setModelInput] = useState('');
  const [effortInput, setEffortInput] = useState('');

  const safeIdx = clampIndex(selectedIdx, state.profiles.length);
  const selectedProfile = state.profiles[safeIdx] ?? null;
  const adoptableCandidates = useMemo(
    () => state.discoveredAgents.filter(c => c.supported || c.executable),
    [state.discoveredAgents],
  );
  const safeDiscIdx = clampIndex(discoverIdx, adoptableCandidates.length);
  const chosenProvider = PROVIDERS[providerIdx % PROVIDERS.length]!;

  const updateCurrentField = (updater: (prev: string) => string) => {
    if (fieldIdx === 0) setNameInput(updater);
    else if (fieldIdx === 1) setExecInput(updater);
    else if (fieldIdx === 2) setModelInput(updater);
    else setEffortInput(updater);
  };

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (mode === 'add' && input) {
          const clean = input.replace(/\r\n?/g, ' ').trim();
          updateCurrentField(prev => prev + clean);
        }
        return;
      }

      // Esc ALWAYS handled first!
      if (key.escape) {
        if (mode !== 'list') {
          setMode('list');
          return;
        }
        onClose();
        return;
      }

      if (isModifiedKey(key)) return;

      if (mode === 'confirm_delete') {
        if (input === 'y' || input === 'Y' || key.return) {
          const target = selectedProfile;
          setMode('list');
          if (target) {
            void actions.deleteAgentProfile(target.id).then(() => {
              actions.showToast(`已删除成员「${target.name}」`, 'success');
            });
          }
          return;
        }
        if (input === 'n' || input === 'N') {
          setMode('list');
        }
        return;
      }

      if (mode === 'discover') {
        if (input === 'r') {
          void actions.discoverAgents('local');
          return;
        }
        if (adoptableCandidates.length === 0) return;
        if (key.upArrow || input === 'k') {
          setDiscoverIdx(
            prev => (prev - 1 + adoptableCandidates.length) % adoptableCandidates.length,
          );
          return;
        }
        if (key.downArrow || input === 'j') {
          setDiscoverIdx(prev => (prev + 1) % adoptableCandidates.length);
          return;
        }
        if (key.return) {
          const cand = adoptableCandidates[safeDiscIdx];
          if (!cand) return;
          if (!cand.profileDraft) {
            actions.showToast(
              `「${cand.name}」需额外配置（${cand.requiresConfiguration.join(', ') || '请在桌面端完成初始配置'}）`,
              'warn',
            );
            return;
          }
          void actions
            .registerAgentProfile({
              name: cand.profileDraft.name,
              provider: cand.profileDraft.provider,
              nodeId: cand.profileDraft.node_id,
              executable: cand.profileDraft.executable,
              executableArgs: cand.profileDraft.executable_args,
              webSearch: cand.profileDraft.web_search,
            })
            .then(created => {
              actions.showToast(`已注册成员「${created.name}」`, 'success');
              setMode('list');
            });
        }
        return;
      }

      if (mode === 'add') {
        if (key.tab || key.downArrow) {
          setFieldIdx(prev => (prev + 1) % 4);
          return;
        }
        if (key.upArrow) {
          setFieldIdx(prev => (prev - 1 + 4) % 4);
          return;
        }
        if (key.leftArrow && fieldIdx === 0 && nameInput.length === 0) {
          setProviderIdx(prev => (prev - 1 + PROVIDERS.length) % PROVIDERS.length);
          return;
        }
        if (key.rightArrow && fieldIdx === 0 && nameInput.length === 0) {
          setProviderIdx(prev => (prev + 1) % PROVIDERS.length);
          return;
        }
        if (key.leftArrow && !input) {
          setProviderIdx(prev => (prev - 1 + PROVIDERS.length) % PROVIDERS.length);
          return;
        }
        if (key.rightArrow && !input) {
          setProviderIdx(prev => (prev + 1) % PROVIDERS.length);
          return;
        }
        if (key.return) {
          const finalName = nameInput.trim() || `${chosenProvider}-local`;
          if (chosenProvider === 'dsh') {
            actions.showToast('DSH 成员需配置受控 home 与 provider，请用 s 扫描或在桌面端配置', 'warn');
            return;
          }
          void actions
            .registerAgentProfile({
              name: finalName,
              provider: chosenProvider,
              nodeId: 'local',
              executable: execInput.trim() || undefined,
              model: modelInput.trim() || undefined,
              reasoningEffort: effortInput.trim() || undefined,
            })
            .then(created => {
              actions.showToast(`已注册成员「${created.name}」`, 'success');
              setNameInput('');
              setExecInput('');
              setModelInput('');
              setEffortInput('');
              setMode('list');
            });
          return;
        }
        if (key.backspace || key.delete) {
          updateCurrentField(prev => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (input) {
          updateCurrentField(prev => prev + input);
        }
        return;
      }

      // List mode
      if (input === 's') {
        setMode('discover');
        void actions.discoverAgents('local');
        return;
      }
      if (input === 'a' || input === 'n') {
        setFieldIdx(0);
        setNameInput('');
        setExecInput('');
        setModelInput('');
        setEffortInput('');
        setMode('add');
        return;
      }
      if (state.profiles.length === 0) return;
      if (key.upArrow || input === 'k') {
        setSelectedIdx(prev => (prev - 1 + state.profiles.length) % state.profiles.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setSelectedIdx(prev => (prev + 1) % state.profiles.length);
        return;
      }
      if (input === 't' && selectedProfile) {
        actions.showToast(`正在检测「${selectedProfile.name}」...`, 'info');
        void actions.probeAgentProfile(selectedProfile.id);
        return;
      }
      if (input === 'd' && selectedProfile) {
        setMode('confirm_delete');
      }
    },
    { isActive },
  );

  const boxWidth = Math.max(1, Math.min(columns - 6, 88));
  const innerWidth = Math.max(1, boxWidth - 4);
  const maxRows = Math.max(1, Math.min(12, rows - 12));
  const agentHeaderTitle =
    mode === 'discover'
      ? '成员管理 (/agents) · 自动扫描本机 CLI'
      : mode === 'add'
        ? '成员管理 (/agents) · 手动注册新成员'
        : '成员管理 (/agents · /members)';
  const agentHeader = fitHeaderPair(
    agentHeaderTitle,
    mode === 'list' ? 'Esc 关闭' : 'Esc 返回列表',
    innerWidth,
  );
  const discRightMax = Math.min(34, Math.floor(innerWidth * 0.46));
  const discLeftMax = Math.max(12, innerWidth - discRightMax - 2);
  const profRightMax = Math.min(38, Math.floor(innerWidth * 0.48));
  const profLeftMax = Math.max(12, innerWidth - profRightMax - 2);
  const fieldLabels = ['名称: ', '可执行文件(可选): ', '默认模型(可选): ', '思考力度(可选): '];
  const fieldValues = [nameInput, execInput, modelInput, effortInput];
  const fieldHints = [
    `${chosenProvider}-local (默认)`,
    '(自动探测)',
    '(留空使用默认)',
    '(low/medium/high/max)',
  ];
  const safeFieldIdx = Math.min(3, Math.max(0, fieldIdx));
  const agentsCaret = measureEndCaret(
    `▸ ${fieldLabels[safeFieldIdx]}${fieldValues[safeFieldIdx] || fieldHints[safeFieldIdx]}`,
    innerWidth,
  );
  const agentsCursorRef = useInputCursor(
    isActive && mode === 'add',
    agentsCaret.line,
    agentsCaret.column,
  );

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={2}
    >
      <Box
        width={boxWidth}
        borderStyle="round"
        borderColor={THEME.accent}
        flexDirection="column"
        paddingX={1}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.accent} wrap="truncate-end">
            {agentHeader.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {agentHeader.right}
          </Text>
        </Box>

        {mode === 'confirm_delete' && selectedProfile ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={THEME.coral}>
              确认删除成员「{selectedProfile.name}」（{selectedProfile.provider}）？
            </Text>
            <Text dim={true}>按 y / Enter 确认删除，按 n / Esc 取消。</Text>
          </Box>
        ) : mode === 'discover' ? (
          <Box flexDirection="column" marginTop={1}>
            {state.discoveringAgents ? (
              <Text color={THEME.amber}>正在扫描本机已安装的 Agent CLI...</Text>
            ) : adoptableCandidates.length === 0 ? (
              <Text dim={true}>未扫描到可直接导入的本机 CLI，按 r 重扫或 Esc 返回后按 a 手动注册。</Text>
            ) : (
              visibleRows(adoptableCandidates, safeDiscIdx, maxRows).map(({ item: cand, idx }) => {
                const selected = idx === safeDiscIdx;
                return (
                  <Box
                    key={cand.candidateId}
                    flexDirection="row"
                    justifyContent="space-between"
                  >
                    <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                      {fitWidth(`${selected ? '▸ ' : '  '}${cand.name} (${cand.provider})`, discLeftMax)}
                    </Text>
                    <Text
                      dim={!selected}
                      color={cand.profileDraft ? THEME.emerald : THEME.amber}
                      wrap="truncate-end"
                    >
                      {fitWidth(
                        `${cand.version ?? ''} ${cand.executable ?? ''}`.trim() || '需额外配置',
                        discRightMax,
                      )}
                    </Text>
                  </Box>
                );
              })
            )}
            <Box marginTop={1}>
              <Text dim={true}>↑↓ 选择 · Enter 一键注册 · r 重新扫描 · Esc 返回</Text>
            </Box>
          </Box>
        ) : mode === 'add' ? (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              <Text dim={true}>类型 (←→切换):</Text>
              {PROVIDERS.map((p, idx) => {
                const active = idx === providerIdx % PROVIDERS.length;
                return (
                  <Text key={p} bold={active} color={active ? THEME.accent : THEME.muted}>
                    {active ? `[${p}]` : p}
                  </Text>
                );
              })}
            </Box>
            <Box flexDirection="column" marginTop={1}>
              <Text ref={fieldIdx === 0 ? agentsCursorRef : undefined} color={fieldIdx === 0 ? THEME.accent : undefined}>
                {fieldIdx === 0 ? '▸ ' : '  '}名称: {nameInput || `${chosenProvider}-local (默认)`}
                {fieldIdx === 0 ? '▌' : ''}
              </Text>
              <Text ref={fieldIdx === 1 ? agentsCursorRef : undefined} color={fieldIdx === 1 ? THEME.accent : undefined}>
                {fieldIdx === 1 ? '▸ ' : '  '}可执行文件(可选): {execInput || '(自动探测)'}
                {fieldIdx === 1 ? '▌' : ''}
              </Text>
              <Text ref={fieldIdx === 2 ? agentsCursorRef : undefined} color={fieldIdx === 2 ? THEME.accent : undefined}>
                {fieldIdx === 2 ? '▸ ' : '  '}默认模型(可选): {modelInput || '(留空使用默认)'}
                {fieldIdx === 2 ? '▌' : ''}
              </Text>
              <Text ref={fieldIdx === 3 ? agentsCursorRef : undefined} color={fieldIdx === 3 ? THEME.accent : undefined}>
                {fieldIdx === 3 ? '▸ ' : '  '}思考力度(可选): {effortInput || '(low/medium/high/max)'}
                {fieldIdx === 3 ? '▌' : ''}
              </Text>
            </Box>
            <Box marginTop={1}>
              <Text dim={true}>←→ 切换厂商 · Tab/↑↓ 切字段 · Enter 确认注册 · Esc 取消</Text>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {state.profiles.length === 0 ? (
              <Text color={THEME.amber}>
                当前没有已注册的成员。按 s 自动扫描本机 CLI，或按 a 手动注册。
              </Text>
            ) : (
              visibleRows(state.profiles, safeIdx, maxRows).map(({ item: p, idx }) => {
                const selected = idx === safeIdx;
                return (
                  <Box
                    key={p.id}
                    flexDirection="row"
                    justifyContent="space-between"
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                      {fitWidth(`${selected ? '▸ ' : '  '}${p.name}`, profLeftMax)}
                    </Text>
                    <Text dim={!selected} color={selected ? THEME.cyan : undefined} wrap="truncate-end">
                      {fitWidth(
                        `${p.provider} · ${p.model ?? 'default'} · ${p.reasoningEffort ?? '-'} · ${p.nodeId ?? 'local'}`,
                        profRightMax,
                      )}
                    </Text>
                  </Box>
                );
              })
            )}
            <Box marginTop={1}>
              <Text dim={true}>
                s 扫描导入 · a 手动注册 · t 检测 CLI · d 删除 · CLI: crossnode agents list|discover|add · Esc 关闭
              </Text>
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
}

export interface ProjectManagerOverlayProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
  onClose: () => void;
}

export function ProjectManagerOverlay({
  state,
  actions,
  columns,
  rows,
  isActive,
  onClose,
}: ProjectManagerOverlayProps): React.JSX.Element {
  const [mode, setMode] = useState<'list' | 'add_path' | 'confirm_remove'>('list');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [pathInput, setPathInput] = useState(state.cwd);

  const safeIdx = clampIndex(selectedIdx, state.projects.length);
  const selectedProj = state.projects[safeIdx] ?? null;

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (mode === 'add_path' && input) {
          setPathInput(prev => prev + input.replace(/\r\n?/g, ''));
        }
        return;
      }

      if (key.escape) {
        if (mode !== 'list') {
          setMode('list');
          return;
        }
        onClose();
        return;
      }

      if (isModifiedKey(key)) return;

      if (mode === 'confirm_remove') {
        if (input === 'y' || input === 'Y' || key.return) {
          const target = selectedProj;
          setMode('list');
          if (target) {
            void actions.removeProject(target.id).then(() => {
              actions.showToast(`已移除项目「${target.name}」`, 'success');
            });
          }
          return;
        }
        if (input === 'n' || input === 'N') setMode('list');
        return;
      }

      if (mode === 'add_path') {
        if (key.return) {
          const trimmed = pathInput.trim();
          if (trimmed) {
            void actions.registerProject(trimmed).then(() => {
              actions.showToast(`已注册项目: ${formatShortPath(trimmed)}`, 'success');
              setMode('list');
            });
          }
          return;
        }
        if (key.backspace || key.delete) {
          setPathInput(prev => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (input) setPathInput(prev => prev + input);
        return;
      }

      // List mode
      if (input === 'r') {
        void actions.registerCwdProject().then(() => {
          actions.showToast('已注册当前目录为项目', 'success');
        });
        return;
      }
      if (input === 'a') {
        setPathInput(state.cwd);
        setMode('add_path');
        return;
      }
      if (input === 's') {
        void actions.ensureNoFolderProject().then(() => {
          actions.showToast('已切换到内置 No folder 项目', 'info');
          onClose();
        });
        return;
      }
      if (state.projects.length === 0) return;
      if (key.upArrow || input === 'k') {
        setSelectedIdx(prev => (prev - 1 + state.projects.length) % state.projects.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setSelectedIdx(prev => (prev + 1) % state.projects.length);
        return;
      }
      if (key.return && selectedProj) {
        onClose();
        void actions.selectProject(selectedProj.id, { openLatestConversation: false });
        actions.showToast(`当前项目: ${selectedProj.name}`, 'info');
        return;
      }
      if (input === 'd' && selectedProj) {
        setMode('confirm_remove');
      }
    },
    { isActive },
  );

  const boxWidth = Math.max(1, Math.min(columns - 6, 88));
  const innerWidth = Math.max(1, boxWidth - 4);
  const maxRows = Math.max(1, Math.min(12, rows - 12));
  const projHeader = fitHeaderPair(
    '项目管理 (/projects)',
    mode === 'list' ? 'Esc 关闭' : 'Esc 返回列表',
    innerWidth,
  );
  const projRightMax = Math.min(30, Math.floor(innerWidth * 0.44));
  const projLeftMax = Math.max(12, innerWidth - projRightMax - 2);
  const projectCaret = measureEndCaret(`❯ ${pathInput}`, innerWidth);
  const projectCursorRef = useInputCursor(
    isActive && mode === 'add_path',
    projectCaret.line,
    projectCaret.column,
  );

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={2}
    >
      <Box
        width={boxWidth}
        borderStyle="round"
        borderColor={THEME.accent}
        flexDirection="column"
        paddingX={1}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.accent} wrap="truncate-end">
            {projHeader.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {projHeader.right}
          </Text>
        </Box>

        <Text dim={true}>{fitWidth(state.cwdResolution.reason, innerWidth)}</Text>

        {mode === 'confirm_remove' && selectedProj ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={THEME.coral}>
              确认从 CrossNode 移除项目「{selectedProj.name}」（不删除磁盘文件）？
            </Text>
            <Text dim={true}>按 y / Enter 确认，按 n / Esc 取消。</Text>
          </Box>
        ) : mode === 'add_path' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={THEME.accent}>输入目录绝对路径:</Text>
            <Text ref={projectCursorRef}>
              ❯ {pathInput}▌
            </Text>
            <Box marginTop={1}>
              <Text dim={true}>Enter 注册并打开 · Esc 返回</Text>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {state.projects.length === 0 ? (
              <Text dim={true}>暂无已注册项目。按 r 注册当前目录，按 a 指定路径，或按 s 使用 No folder。</Text>
            ) : (
              visibleRows(state.projects, safeIdx, maxRows).map(({ item: p, idx }) => {
                const selected = idx === safeIdx;
                const isActiveProj = p.id === state.activeProjectId;
                const isCwdMatch = state.cwdResolution.matchingProjects.some(m => m.id === p.id);
                const tags = [
                  isActiveProj ? '当前' : '',
                  isCwdMatch ? '匹配cwd' : '',
                  p.noFolder ? '无目录' : '',
                  (p.activeWorktreeCount ?? 0) > 0 ? `${p.activeWorktreeCount}工作区` : '',
                ]
                  .filter(Boolean)
                  .join('·');
                return (
                  <Box
                    key={p.id}
                    flexDirection="row"
                    justifyContent="space-between"
                    onClick={() => {
                      onClose();
                      void actions.selectProject(p.id, { openLatestConversation: false });
                    }}
                  >
                    <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                      {fitWidth(`${selected ? '▸ ' : '  '}${tags ? `${p.name} [${tags}]` : p.name}`, projLeftMax)}
                    </Text>
                    <Text dim={true} wrap="truncate-end">
                      {fitWidth(formatShortPath(p.root), projRightMax)}
                    </Text>
                  </Box>
                );
              })
            )}
            <Box marginTop={1}>
              <Text dim={true}>
                Enter 切换 · r 注册当前目录 · a 添加路径 · s No folder · d 移除 · CLI: crossnode projects · Esc 关闭
              </Text>
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
}
