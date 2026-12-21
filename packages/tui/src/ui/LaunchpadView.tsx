import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import { BrandArt } from './BrandArt.js';
import { ModelEffortControls } from './ModelEffortControls.js';
import { PromptBox, type SlashCommandItem } from './PromptBox.js';
import { THEME, clampIndex, fitWidth, formatShortPath, isModifiedKey } from './theme.js';

export interface LaunchpadViewProps {
  state: TuiState;
  actions: TuiActions;
  commands: ReadonlyArray<SlashCommandItem>;
  vim?:boolean;
  draft: string;
  setDraft: (next: string | ((prev: string) => string)) => void;
  columns: number;
  rows: number;
  isActive: boolean;
  onRequestNewSession: (stagedText?: string) => void;
  onOpenModelPicker: () => void;
}

interface QuickLink {
  id: string;
  label: string;
  highlight?: boolean;
  warn?: boolean;
  run: () => void;
}

export function LaunchpadView({
  state,
  actions,
  commands,
  vim,
  draft,
  setDraft,
  columns,
  rows,
  isActive,
  onRequestNewSession,
  onOpenModelPicker,
}: LaunchpadViewProps): React.JSX.Element {
  const [focusZone, setFocusZone] = useState<'input' | 'links'>('input');
  const [linkIdx, setLinkIdx] = useState(0);

  const activeProfile =
    state.profiles.find(p => p.id === state.selectedProfileId) ?? state.profiles[0] ?? null;
  const modelName = state.selectedModel ?? activeProfile?.model ?? 'default';
  const effortName = state.selectedReasoningEffort ?? activeProfile?.reasoningEffort ?? 'standard';

  const latestConv = useMemo(() => {
    if (state.conversations.length > 0) return state.conversations[0] ?? null;
    const matchIds = new Set(state.cwdResolution.matchingProjects.map(p => p.id));
    if (matchIds.size > 0) {
      return state.allConversations.find(c => matchIds.has(c.projectId)) ?? null;
    }
    return state.allConversations[0] ?? null;
  }, [state.conversations, state.allConversations, state.cwdResolution.matchingProjects]);

  const version = state.daemonStatus?.version ?? '0.4.0';
  const enabledCount = state.profiles.filter(p => p.enabled !== false).length;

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
      id: 'new',
      label: '新建会话 /new',
      run: () => onRequestNewSession(undefined),
    });
    items.push({
      id: 'sessions',
      label: '会话 /sessions',
      run: () => actions.setOverlay('session_picker'),
    });
    items.push({
      id: 'projects',
      label: '项目 /projects',
      run: () => actions.setOverlay('project_manager'),
    });
    items.push({
      id: 'agents',
      label: enabledCount === 0 ? '注册成员 /agents' : `成员 /agents (${enabledCount})`,
      warn: enabledCount === 0,
      run: () => actions.setOverlay('agents_manager'),
    });
    items.push({
      id: 'swarm',
      label: activeSwarmWork > 0 ? `蜂群 · ${activeSwarmWork}运行中` : '蜂群 /swarm',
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
      label: '节点 /nodes',
      run: () => actions.setOverlay('node_picker'),
    });
    return items;
  }, [
    latestConv,
    onRequestNewSession,
    actions,
    enabledCount,
    activeSwarmWork,
    state.activeSwarmId,
    state.swarms,
  ]);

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
      // Esc ALWAYS handled before modifier checks
      if (key.escape || key.upArrow) {
        setFocusZone('input');
        return;
      }
      if (isModifiedKey(key)) return;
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
    // Preserve draft in staging and open Desktop-consistent Main Agent picker
    onRequestNewSession(trimmed);
  };

  const [expanded,setExpanded]=useState(false);
  const inputWidth = Math.max(1, Math.min(columns - 6, 76));
  const compactHero = columns < 62 || rows < 28 || (draft.length > 0 && rows < 36);
  const showTips = rows >= 22;
  const promptRows = rows - (compactHero ? 1 : 12) - (showTips ? 4 : 0) - 7;
  const cwdHintColor =
    state.cwdResolution.kind === 'exact_single'
      ? THEME.accent
      : state.cwdResolution.kind === 'ambiguous'
        ? THEME.amber
        : THEME.muted;
  const cwdHintDot =
    state.cwdResolution.kind === 'exact_single'
      ? '● '
      : state.cwdResolution.kind === 'ambiguous'
        ? '◐ '
        : '○ ';

  return (
    <Box flexDirection="column" flexGrow={1} flexBasis={0} width={columns}>
      {!expanded && <Box flexGrow={1} />}

      <Box flexDirection="column" alignItems="center" gap={rows < 22 ? 0 : 1}>
        {!expanded && <BrandArt variant={compactHero ? 'compact' : 'hero'} columns={columns} />}

        <Box flexDirection="column" alignItems="center">
          <PromptBox
            vim={vim}
            value={draft}
            onChange={setDraft}
            onCommandError={message=>actions.showToast(message,'warn')}
            allowFiles
            onSubmit={handleSubmitMessage}
            commands={commands}
            popupPosition="below"
            expanded={expanded}
            onExpand={setExpanded}
            width={expanded ? columns : inputWidth}
            maxRows={expanded ? rows : Math.max(3, promptRows)}
            placeholder="说点什么，或输入 / 看命令..."
            borderColor={THEME.border}
            isActive={isActive && focusZone === 'input'}
            onDownAtBottom={() => setFocusZone('links')}
          />

          {!expanded && <>
          <ModelEffortControls
            modelName={modelName}
            effortName={effortName}
            columns={columns}
            onOpenModelPicker={onOpenModelPicker}
            onCycleEffort={() => void actions.cycleReasoningEffort()}
          />

          <Box
            flexDirection="row"
            justifyContent="center"
            paddingX={2}
            onClick={() => actions.setOverlay('project_manager')}
          >
            <Text color={cwdHintColor}>{cwdHintDot}</Text>
            <Text dim={state.cwdResolution.kind === 'none'} color={state.cwdResolution.kind === 'none' ? undefined : cwdHintColor}>
              {fitWidth(state.cwdResolution.reason, Math.max(24, columns - 10))}
            </Text>
          </Box>
          </>}
        </Box>

        {!expanded && <>
        <Box
          flexDirection="row"
          justifyContent="center"
          flexWrap="wrap"
          columnGap={2}
          paddingX={2}
        >
          {quickLinks.map((item, idx) => {
            const focused = focusZone === 'links' && idx === safeLinkIdx;
            const color = focused
              ? THEME.accent
              : item.warn
                ? THEME.amber
                : item.highlight
                  ? THEME.emerald
                  : THEME.muted;
            const text = focused ? `▸ ${item.label}` : item.label;
            return (
              <Box key={item.id} onClick={item.run}>
                {focused || item.highlight || item.warn ? (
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

        {showTips && <Box flexDirection="row" justifyContent="center" paddingX={2}>
          <Text color={THEME.accent}>● </Text>
          <Text bold={true} color={THEME.accent}>
            Tips:{' '}
          </Text>
          <Text dim={true}>
            {fitWidth(
              '直接输入回车将暂存草稿并弹窗选择主 Agent 与模型；输入 / 查看全部命令（支持 /sessions /projects /agents）。',
              Math.max(24, columns - 12),
            )}
          </Text>
        </Box>}
        </>}
      </Box>

      {!expanded && <>
      <Box flexGrow={1} />

      <Box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="flex-end"
        paddingX={2}
        gap={1}
      >
        <Text dim={true} wrap="truncate-end">
          {fitWidth(formatShortPath(state.cwd), Math.max(16, Math.floor((columns - 6) * 0.48)))}
        </Text>
        <Box flexDirection="column" alignItems="flex-end">
          <Text dim={true}>crossnode v{version}</Text>
          <Box onClick={() => actions.setOverlay('agents_manager')}>
            <Text color={enabledCount === 0 ? THEME.amber : THEME.muted} wrap="truncate-end">
              {fitWidth(
                enabledCount === 0
                  ? '未注册成员 · /agents 扫描或添加'
                  : `已注册 ${enabledCount} 个成员 · /agents 管理`,
                Math.max(16, Math.floor((columns - 6) * 0.48)),
              )}
            </Text>
          </Box>
        </Box>
      </Box>
      </>}
    </Box>
  );
}
