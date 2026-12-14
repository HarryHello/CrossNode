import React, { useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import { BrandArt } from './BrandArt.js';
import { PromptBox, type SlashCommandItem } from './PromptBox.js';
import { THEME, clampIndex, fitWidth, formatShortPath } from './theme.js';

export interface LaunchpadViewProps {
  state: TuiState;
  actions: TuiActions;
  commands: ReadonlyArray<SlashCommandItem>;
  draft: string;
  setDraft: (next: string | ((prev: string) => string)) => void;
  columns: number;
  rows: number;
  isActive: boolean;
  onOpenModelPicker: (memberName?: string) => void;
  onStartFailed?: (submittedText: string) => void;
}

interface QuickLink {
  id: string;
  label: string;
  highlight?: boolean;
  run: () => void;
}

export function LaunchpadView({
  state,
  actions,
  commands,
  draft,
  setDraft,
  columns,
  rows,
  isActive,
  onOpenModelPicker,
  onStartFailed,
}: LaunchpadViewProps): React.JSX.Element {
  const [focusZone, setFocusZone] = useState<'input' | 'links'>('input');
  const [linkIdx, setLinkIdx] = useState(0);
  const submittingRef = useRef(false);

  const activeProfile = useMemo(
    () =>
      state.profiles.find(p => p.id === state.selectedProfileId) ??
      state.profiles[0] ??
      null,
    [state.profiles, state.selectedProfileId],
  );
  const activeProject = useMemo(
    () =>
      state.projects.find(p => p.id === state.activeProjectId) ??
      state.projects.find(p => state.cwd === p.root || state.cwd.startsWith(p.root + '/')) ??
      null,
    [state.projects, state.activeProjectId, state.cwd],
  );
  const activeNode = useMemo(
    () => state.nodes.find(n => n.id === activeProject?.nodeId) ?? state.nodes[0] ?? null,
    [state.nodes, activeProject],
  );
  const latestConv = state.conversations[0] ?? null;

  const modelName = state.selectedModel ?? activeProfile?.model ?? activeProfile?.provider ?? 'default';
  const effortName = state.selectedReasoningEffort ?? activeProfile?.reasoningEffort ?? 'standard';
  const nodeName = activeNode?.name ?? '本机';
  const version = state.daemonStatus?.version ?? '0.4.0';

  const activeSwarmWork = useMemo(
    () => state.swarms.reduce((sum, s) => sum + s.workingCount + s.waitingCount, 0),
    [state.swarms],
  );

  const quickLinks = useMemo<QuickLink[]>(() => {
    const items: QuickLink[] = [];
    if (latestConv) {
      items.push({
        id: 'continue',
        label: `继续「${fitWidth(latestConv.title || latestConv.id, 14)}」`,
        run: () => void actions.selectConversation(latestConv.id, { targetView: 'chat' }),
      });
    }
    items.push({
      id: 'sessions',
      label: '会话与项目',
      run: () => actions.setOverlay('session_picker'),
    });
    items.push({
      id: 'swarm',
      label: activeSwarmWork > 0 ? `蜂群 Swarm · ${activeSwarmWork}运行中` : '蜂群 Swarm',
      highlight: activeSwarmWork > 0,
      run: () => {
        if (!state.activeSwarmId && state.swarms[0]) {
          void actions.refreshSwarm(state.swarms[0].id);
        }
        actions.setView('swarm_overview');
      },
    });
    items.push({
      id: 'nodes',
      label: `节点 · ${fitWidth(nodeName, 12)}`,
      run: () => actions.setOverlay('node_picker'),
    });
    items.push({
      id: 'agent',
      label: `内核 · ${fitWidth(activeProfile?.name ?? '未配置', 12)}`,
      run: () => actions.setOverlay('agent_picker'),
    });
    items.push({
      id: 'quota',
      label: '额度',
      run: () => {
        actions.setOverlay('quota_dashboard');
        void actions.refreshDashboard(false);
      },
    });
    return items;
  }, [latestConv, activeSwarmWork, nodeName, activeProfile, actions, state.activeSwarmId, state.swarms]);

  const safeLinkIdx = clampIndex(linkIdx, quickLinks.length);

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (input) {
          const normalized = input.replace(/\r\n?/g, '\n');
          setFocusZone('input');
          setDraft(prev => prev + normalized);
        }
        return;
      }
      if (key.ctrl || key.meta) return;
      if (key.shift && key.tab) return;
      if (key.upArrow || key.escape) {
        setFocusZone('input');
        return;
      }
      if (key.leftArrow) {
        if (quickLinks.length > 0) {
          setLinkIdx(prev => (prev - 1 + quickLinks.length) % quickLinks.length);
        }
        return;
      }
      if (key.rightArrow) {
        if (quickLinks.length > 0) {
          setLinkIdx(prev => (prev + 1) % quickLinks.length);
        }
        return;
      }
      if (key.return) {
        const picked = quickLinks[safeLinkIdx];
        if (picked) picked.run();
        return;
      }
      if (input && input.length > 0) {
        setFocusZone('input');
        setDraft(prev => prev + input);
      }
    },
    { isActive: isActive && focusZone === 'links' },
  );

  const handleSubmitMessage = (trimmed: string) => {
    if (submittingRef.current || state.isSending) return;
    const submittedText = draft;
    submittingRef.current = true;
    void actions
      .startChatWithMessage(trimmed)
      .then(() => {
        setDraft(prev => (prev === submittedText ? '' : prev));
      })
      .catch(() => {
        onStartFailed?.(submittedText);
      })
      .finally(() => {
        submittingRef.current = false;
      });
  };

  const inputWidth = Math.max(30, Math.min(columns - 6, 76));
  const compactHero = columns < 62 || rows < 24;
  const bottomProfiles = state.profiles.slice(0, 4);

  return (
    <Box flexDirection="column" flexGrow={1} width="100%">
      <Box flexGrow={1} />

      <Box flexDirection="column" alignItems="center" width="100%" gap={1}>
        <BrandArt variant={compactHero ? 'compact' : 'hero'} columns={columns} />

        <Box flexDirection="column" alignItems="center" width="100%">
          <PromptBox
            value={draft}
            onChange={setDraft}
            onSubmit={handleSubmitMessage}
            commands={commands}
            popupPosition="below"
            width={inputWidth}
            maxWidthColumns={inputWidth}
            placeholder="说点什么，或输入 / 看命令..."
            borderColor={THEME.border}
            isActive={isActive && focusZone === 'input'}
            onDownAtBottom={() => setFocusZone('links')}
          />

          <Box flexDirection="row" justifyContent="center" gap={1}>
            <Box onClick={() => onOpenModelPicker(undefined)}>
              <Text bold={true} color={THEME.accentSoft}>
                {modelName}
              </Text>
            </Box>
            <Text dim={true}>·</Text>
            <Box onClick={() => void actions.cycleReasoningEffort()}>
              <Text>{effortName}</Text>
            </Box>
            <Text dim={true}>·</Text>
            <Box onClick={() => actions.setOverlay('node_picker')}>
              <Text>{nodeName}</Text>
            </Box>
            <Text dim={true}>· 工作区读写</Text>
            {state.isSending ? (
              <Text color={THEME.amber}>· 正在创建会话...</Text>
            ) : null}
          </Box>
        </Box>

        <Box
          flexDirection="row"
          justifyContent="center"
          flexWrap="wrap"
          gap={2}
          paddingX={2}
        >
          {quickLinks.map((item, idx) => {
            const focused = focusZone === 'links' && idx === safeLinkIdx;
            const color = focused ? THEME.accent : item.highlight ? THEME.emerald : THEME.muted;
            const text = focused ? `▸ ${item.label}` : item.label;
            return (
              <Box key={item.id} onClick={item.run}>
                {focused || item.highlight ? (
                  <Text bold color={color}>
                    {text}
                  </Text>
                ) : (
                  <Text color={color}>{text}</Text>
                )}
              </Box>
            );
          })}
        </Box>

        <Box flexDirection="row" justifyContent="center" paddingX={2}>
          <Text color={THEME.amber}>● </Text>
          <Text bold={true} color={THEME.amber}>
            Tips:{' '}
          </Text>
          <Text dim={true}>
            {fitWidth(
              '直接输入回车即开聊，输入 / 打开命令菜单，Shift+Tab 切换思考力度，/swarm 管理蜂群。',
              Math.max(24, columns - 12),
            )}
          </Text>
        </Box>
      </Box>

      <Box flexGrow={1} />

      <Box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="flex-end"
        paddingX={2}
        width="100%"
      >
        <Text dim={true}>
          {fitWidth(formatShortPath(state.cwd), Math.max(16, Math.floor(columns * 0.45)))}
        </Text>
        <Box flexDirection="column" alignItems="flex-end">
          <Text dim={true}>crossnode v{version}</Text>
          {bottomProfiles.map(p => {
            const selected = activeProfile?.id === p.id;
            const summary = `${p.name} · ${p.model ?? p.provider}`;
            return (
              <Box key={p.id} onClick={() => void actions.selectAgentProfile(p.id)}>
                <Text color={selected ? THEME.cyan : THEME.muted}>
                  {selected ? `▸ ${summary}` : `  ${summary}`}
                </Text>
              </Box>
            );
          })}
        </Box>
      </Box>
    </Box>
  );
}
