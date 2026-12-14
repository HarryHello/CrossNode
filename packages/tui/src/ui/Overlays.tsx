import React, { useEffect, useMemo, useState } from 'react';
import { Ansi, Box, ScrollBox, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import type { SlashCommandItem } from './PromptBox.js';
import { renderMarkdownAnsi } from './markdown.js';
import {
  THEME,
  clampIndex,
  fitWidth,
  formatClock,
  formatShortPath,
  progressBar,
  statusDot,
  statusToneColor,
} from './theme.js';

export interface OverlaysProps {
  state: TuiState;
  actions: TuiActions;
  commands: ReadonlyArray<SlashCommandItem>;
  columns: number;
  rows: number;
  modelPickerTargetMember: string | null;
}

interface PaletteEntry {
  id: string;
  label: string;
  detail: string;
  run: () => void;
}

export function Overlays({
  state,
  actions,
  commands,
  columns,
  rows,
  modelPickerTargetMember,
}: OverlaysProps): React.JSX.Element | null {
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIdx, setPaletteIdx] = useState(0);
  const [sessionTab, setSessionTab] = useState<'conversations' | 'projects'>('conversations');
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionIdx, setSessionIdx] = useState(0);
  const [agentIdx, setAgentIdx] = useState(0);
  const [bgIdx, setBgIdx] = useState(0);
  const [memQuery, setMemQuery] = useState('');
  const [memFocus, setMemFocus] = useState<'input' | 'list'>('input');
  const [memIdx, setMemIdx] = useState(0);
  const [modelIdx, setModelIdx] = useState(0);
  const [effortIdx, setEffortIdx] = useState(0);
  const [nodeIdx, setNodeIdx] = useState(0);

  const overlay = state.overlay;
  const panelWidth = Math.max(40, Math.min(columns - 4, 96));
  const innerWidth = Math.max(28, panelWidth - 4);
  const listHeight = Math.max(6, rows - 12);

  const activeConv = useMemo(
    () => state.conversations.find(c => c.id === state.activeConversationId) ?? null,
    [state.conversations, state.activeConversationId],
  );
  const activeProfileId =
    activeConv?.agentProfileId ?? state.selectedProfileId ?? state.profiles[0]?.id ?? null;

  const targetMember = useMemo(
    () =>
      modelPickerTargetMember
        ? state.swarmSnapshot?.members.find(m => m.name === modelPickerTargetMember) ?? null
        : null,
    [modelPickerTargetMember, state.swarmSnapshot],
  );
  const targetProfile = useMemo(() => {
    if (targetMember) {
      return state.profiles.find(p => p.provider === targetMember.provider) ?? state.profiles[0] ?? null;
    }
    if (activeConv) {
      return state.profiles.find(p => p.id === activeConv.agentProfileId) ?? state.profiles[0] ?? null;
    }
    return state.profiles.find(p => p.id === state.selectedProfileId) ?? state.profiles[0] ?? null;
  }, [targetMember, activeConv, state.profiles, state.selectedProfileId]);

  const modelOptions = useMemo(
    () => (targetProfile ? (state.modelsByProfile[targetProfile.id] ?? []) : []),
    [targetProfile, state.modelsByProfile],
  );

  useEffect(() => {
    if (overlay === 'model_picker' && targetProfile && !state.modelsByProfile[targetProfile.id]) {
      void actions.loadProfileModels(targetProfile.id, false);
    }
  }, [overlay, targetProfile, state.modelsByProfile, actions]);

  useEffect(() => {
    if (overlay === 'command_palette') {
      setPaletteQuery('');
      setPaletteIdx(0);
    } else if (overlay === 'session_picker') {
      setSessionQuery('');
      setSessionIdx(0);
    } else if (overlay === 'agent_picker') {
      const curIdx = state.profiles.findIndex(p => p.id === activeProfileId);
      setAgentIdx(curIdx >= 0 ? curIdx : 0);
    }
  }, [overlay, activeProfileId, state.profiles]);

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    const entries: PaletteEntry[] = commands.map(c => ({
      id: `cmd:${c.cmd}`,
      label: `${c.cmd} — ${c.desc}`,
      detail: '命令',
      run: c.run,
    }));
    for (const p of state.projects) {
      entries.push({
        id: `proj:${p.id}`,
        label: `项目: ${p.name}`,
        detail: formatShortPath(p.root),
        run: () => {
          actions.setOverlay(null);
          void actions.selectProject(p.id, { openLatestConversation: true });
        },
      });
    }
    for (const c of state.conversations) {
      entries.push({
        id: `conv:${c.id}`,
        label: `会话: ${c.title || c.id}`,
        detail: `${c.provider ?? 'agent'}/${c.model ?? 'default'} · ${c.status}`,
        run: () => {
          actions.setOverlay(null);
          void actions.selectConversation(c.id, { targetView: 'chat' });
        },
      });
    }
    for (const sw of state.swarms) {
      entries.push({
        id: `swarm:${sw.id}`,
        label: `Swarm: ${sw.title || sw.id}`,
        detail: `${sw.workingCount}运行 · ${sw.waitingCount}等待 · ${sw.failedCount}失败`,
        run: () => {
          actions.setOverlay(null);
          void actions.refreshSwarm(sw.id);
          actions.setView('swarm_overview');
        },
      });
    }
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      e => e.label.toLowerCase().includes(q) || e.detail.toLowerCase().includes(q),
    );
  }, [commands, paletteQuery, state.projects, state.conversations, state.swarms, actions]);

  const filteredConversations = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return state.conversations;
    return state.conversations.filter(
      c =>
        (c.title || c.id).toLowerCase().includes(q) ||
        (c.model ?? '').toLowerCase().includes(q) ||
        (c.provider ?? '').toLowerCase().includes(q),
    );
  }, [state.conversations, sessionQuery]);

  const filteredProjects = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return state.projects;
    return state.projects.filter(
      p => p.name.toLowerCase().includes(q) || p.root.toLowerCase().includes(q),
    );
  }, [state.projects, sessionQuery]);

  const combinedMemoryItems = useMemo(() => {
    const items: Array<
      | { kind: 'memory'; id: string; title: string; sub: string; scopeKind: 'project' | 'profile' | 'global'; slug: string }
      | { kind: 'history'; id: string; title: string; sub: string; docId: string }
    > = [];
    for (const m of state.memories) {
      items.push({
        kind: 'memory',
        id: `mem:${m.scopeKind}:${m.slug}`,
        title: `[${m.scopeKind}] ${m.title}`,
        sub: m.summary,
        scopeKind: m.scopeKind,
        slug: m.slug,
      });
    }
    for (const h of state.historyHits) {
      items.push({
        kind: 'history',
        id: `hist:${h.docId}`,
        title: h.title || h.docId,
        sub: h.snippet,
        docId: h.docId,
      });
    }
    return items;
  }, [state.memories, state.historyHits]);

  const safePaletteIdx = clampIndex(paletteIdx, paletteEntries.length);
  const safeSessionIdx = clampIndex(
    sessionIdx,
    sessionTab === 'conversations' ? filteredConversations.length : filteredProjects.length,
  );
  const safeAgentIdx = clampIndex(agentIdx, state.profiles.length);
  const safeBgIdx = clampIndex(bgIdx, state.backgroundRuns.length);
  const safeMemIdx = clampIndex(memIdx, combinedMemoryItems.length);
  const safeModelIdx = clampIndex(modelIdx, modelOptions.length);
  const selectedModelOption = modelOptions[safeModelIdx] ?? null;
  const availableEfforts = selectedModelOption?.reasoningEfforts ?? [];
  const safeEffortIdx = clampIndex(effortIdx, availableEfforts.length);
  const safeNodeIdx = clampIndex(nodeIdx, state.nodes.length);

  // Command palette input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (input) {
          setPaletteQuery(prev => prev + input.replace(/\r\n?/g, ' '));
          setPaletteIdx(0);
        }
        return;
      }
      if (key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (key.upArrow) {
        if (paletteEntries.length > 0) {
          setPaletteIdx(prev => (prev - 1 + paletteEntries.length) % paletteEntries.length);
        }
        return;
      }
      if (key.downArrow) {
        if (paletteEntries.length > 0) {
          setPaletteIdx(prev => (prev + 1) % paletteEntries.length);
        }
        return;
      }
      if (key.return) {
        const entry = paletteEntries[safePaletteIdx];
        if (entry) entry.run();
        return;
      }
      if (key.backspace || key.delete) {
        setPaletteQuery(prev => {
          const chars = Array.from(prev);
          chars.pop();
          return chars.join('');
        });
        setPaletteIdx(0);
        return;
      }
      if (input) {
        setPaletteQuery(prev => prev + input);
        setPaletteIdx(0);
      }
    },
    { isActive: overlay === 'command_palette' },
  );

  // Session & Project picker input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (input) {
          setSessionQuery(prev => prev + input.replace(/\r\n?/g, ' '));
          setSessionIdx(0);
        }
        return;
      }
      if (key.ctrl && !key.meta) {
        if (input === 'n') {
          actions.setOverlay(null);
          void actions.createConversation();
          return;
        }
        if (input === 'r') {
          void actions.registerCwdProject();
          return;
        }
        return;
      }
      if (key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (key.tab || key.leftArrow || key.rightArrow) {
        setSessionTab(prev => (prev === 'conversations' ? 'projects' : 'conversations'));
        setSessionIdx(0);
        return;
      }
      if (key.upArrow) {
        const len = sessionTab === 'conversations' ? filteredConversations.length : filteredProjects.length;
        if (len > 0) setSessionIdx(prev => (prev - 1 + len) % len);
        return;
      }
      if (key.downArrow) {
        const len = sessionTab === 'conversations' ? filteredConversations.length : filteredProjects.length;
        if (len > 0) setSessionIdx(prev => (prev + 1) % len);
        return;
      }
      if (key.return) {
        if (sessionTab === 'conversations') {
          const conv = filteredConversations[safeSessionIdx];
          if (conv) {
            actions.setOverlay(null);
            void actions.selectConversation(conv.id, { targetView: 'chat' });
          }
        } else {
          const proj = filteredProjects[safeSessionIdx];
          if (proj) {
            actions.setOverlay(null);
            void actions.selectProject(proj.id, { openLatestConversation: true });
          }
        }
        return;
      }
      if (key.backspace || key.delete) {
        setSessionQuery(prev => {
          const chars = Array.from(prev);
          chars.pop();
          return chars.join('');
        });
        setSessionIdx(0);
        return;
      }
      if (input) {
        setSessionQuery(prev => prev + input);
        setSessionIdx(0);
      }
    },
    { isActive: overlay === 'session_picker' },
  );

  // Agent picker input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (state.profiles.length === 0) return;
      if (key.upArrow || input === 'k') {
        setAgentIdx(prev => (prev - 1 + state.profiles.length) % state.profiles.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setAgentIdx(prev => (prev + 1) % state.profiles.length);
        return;
      }
      if (key.return) {
        const profile = state.profiles[safeAgentIdx];
        if (profile) {
          actions.setOverlay(null);
          void actions.selectAgentProfile(profile.id);
        }
      }
    },
    { isActive: overlay === 'agent_picker' },
  );

  // Background supervisor input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (input === 'r') {
        void actions.refreshDashboard(false);
        return;
      }
      if (state.backgroundRuns.length === 0) return;
      if (key.upArrow || input === 'k') {
        setBgIdx(prev => (prev - 1 + state.backgroundRuns.length) % state.backgroundRuns.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setBgIdx(prev => (prev + 1) % state.backgroundRuns.length);
        return;
      }
      if (key.return) {
        const run = state.backgroundRuns[safeBgIdx];
        if (run) {
          actions.setOverlay(null);
          void actions.jumpToBackgroundRun(run);
        }
      }
    },
    { isActive: overlay === 'background_supervisor' },
  );

  // Quota dashboard input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape || input === 'q') {
        actions.setOverlay(null);
        return;
      }
      if (input === 'r') {
        void actions.refreshDashboard(true);
      }
    },
    { isActive: overlay === 'quota_dashboard' },
  );

  // Memory & History input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (memFocus === 'input' && input) {
          setMemQuery(prev => prev + input.replace(/\r\n?/g, ' '));
        }
        return;
      }
      if (key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (key.tab) {
        setMemFocus(prev => (prev === 'input' ? 'list' : 'input'));
        return;
      }
      if (memFocus === 'input') {
        if (key.return) {
          void actions.searchMemoryAndHistory(memQuery.trim());
          setMemIdx(0);
          if (combinedMemoryItems.length > 0) setMemFocus('list');
          return;
        }
        if (key.backspace || key.delete) {
          setMemQuery(prev => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (key.downArrow && combinedMemoryItems.length > 0) {
          setMemFocus('list');
          return;
        }
        if (input) {
          setMemQuery(prev => prev + input);
        }
        return;
      }
      if (combinedMemoryItems.length === 0) return;
      if (key.upArrow || input === 'k') {
        setMemIdx(prev => (prev - 1 + combinedMemoryItems.length) % combinedMemoryItems.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setMemIdx(prev => (prev + 1) % combinedMemoryItems.length);
        return;
      }
      if (key.return) {
        const item = combinedMemoryItems[safeMemIdx];
        if (item?.kind === 'memory') {
          void actions.readMemory(item.scopeKind, item.slug);
        } else if (item?.kind === 'history') {
          void actions.readHistory(item.docId);
        }
      }
    },
    { isActive: overlay === 'memory_history' },
  );

  // Model picker input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (input === 'r' && targetProfile) {
        void actions.loadProfileModels(targetProfile.id, true);
        return;
      }
      if (modelOptions.length === 0) return;
      if (key.upArrow || input === 'k') {
        setModelIdx(prev => (prev - 1 + modelOptions.length) % modelOptions.length);
        setEffortIdx(0);
        return;
      }
      if (key.downArrow || input === 'j') {
        setModelIdx(prev => (prev + 1) % modelOptions.length);
        setEffortIdx(0);
        return;
      }
      if (availableEfforts.length > 0 && (key.leftArrow || key.rightArrow)) {
        const delta = key.rightArrow ? 1 : -1;
        setEffortIdx(prev => (prev + delta + availableEfforts.length) % availableEfforts.length);
        return;
      }
      if (key.return && selectedModelOption) {
        const effort = availableEfforts[safeEffortIdx] ?? selectedModelOption.defaultReasoningEffort;
        actions.setOverlay(null);
        if (targetMember) {
          void actions.switchSwarmMemberModel(targetMember.name, selectedModelOption.id, effort);
        } else {
          void actions.updateConversationModel(selectedModelOption.id, effort);
        }
      }
    },
    { isActive: overlay === 'model_picker' },
  );

  // Node picker input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (input === 'r') {
        void actions.refreshAll();
        return;
      }
      if (state.nodes.length === 0) return;
      if (key.upArrow || input === 'k') {
        setNodeIdx(prev => (prev - 1 + state.nodes.length) % state.nodes.length);
        return;
      }
      if (key.downArrow || input === 'j') {
        setNodeIdx(prev => (prev + 1) % state.nodes.length);
        return;
      }
      if (key.return) {
        const node = state.nodes[safeNodeIdx];
        if (!node) return;
        if (node.status.toLowerCase() === 'connected') {
          void actions.disconnectNode(node.id);
        } else {
          void actions.connectNode(node.id);
        }
      }
    },
    { isActive: overlay === 'node_picker' },
  );

  // Help input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (key.escape || key.return || input === '?' || input === 'q') {
        actions.setOverlay(null);
      }
    },
    { isActive: overlay === 'help' },
  );

  if (!overlay) return null;

  return (
    <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" paddingX={1}>
      <Box
        borderStyle="round"
        borderColor={THEME.border}
        width={panelWidth}
        flexDirection="column"
        paddingX={1}
        gap={1}
      >
        {overlay === 'command_palette' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                命令与会话切换 (Ctrl+K)
              </Text>
              <Text dim={true}>↑↓ 选择 · Enter 执行 · Esc 关闭</Text>
            </Box>
            <Box borderStyle="round" borderColor={THEME.border} paddingX={1}>
              <Text>
                ❯ {paletteQuery}
                <Text color={THEME.accent}>▌</Text>
              </Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {paletteEntries.length === 0 ? (
                <Text dim={true}>没有匹配的命令、项目或会话。</Text>
              ) : (
                paletteEntries.slice(0, 40).map((entry, idx) => {
                  const selected = idx === safePaletteIdx;
                  return (
                    <Box
                      key={entry.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      gap={1}
                      onClick={entry.run}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : undefined}>
                        {fitWidth(`${selected ? '▸ ' : '  '}${entry.label}`, Math.floor(innerWidth * 0.58))}
                      </Text>
                      <Text dim={true}>{fitWidth(entry.detail, Math.floor(innerWidth * 0.38))}</Text>
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'session_picker' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Box flexDirection="row" gap={2}>
                <Box onClick={() => { setSessionTab('conversations'); setSessionIdx(0); }}>
                  <Text bold={sessionTab === 'conversations'} color={sessionTab === 'conversations' ? THEME.accent : THEME.muted}>
                    [会话 {state.conversations.length}]
                  </Text>
                </Box>
                <Box onClick={() => { setSessionTab('projects'); setSessionIdx(0); }}>
                  <Text bold={sessionTab === 'projects'} color={sessionTab === 'projects' ? THEME.accent : THEME.muted}>
                    [项目 {state.projects.length}]
                  </Text>
                </Box>
              </Box>
              <Text dim={true}>Tab 切标签 · Ctrl+N 新对话 · Ctrl+R 注册当前目录</Text>
            </Box>
            <Box borderStyle="round" borderColor={THEME.border} paddingX={1}>
              <Text>
                过滤: {sessionQuery}
                <Text color={THEME.accent}>▌</Text>
              </Text>
            </Box>
            <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 1)}>
              {sessionTab === 'conversations' ? (
                filteredConversations.length === 0 ? (
                  <Text dim={true}>暂无匹配会话，按 Ctrl+N 新建对话。</Text>
                ) : (
                  filteredConversations.map((c, idx) => {
                    const selected = idx === safeSessionIdx;
                    const current = c.id === state.activeConversationId;
                    return (
                      <Box
                        key={c.id}
                        flexDirection="row"
                        justifyContent="space-between"
                        onClick={() => {
                          actions.setOverlay(null);
                          void actions.selectConversation(c.id, { targetView: 'chat' });
                        }}
                      >
                        <Text bold={selected} color={selected ? THEME.accent : current ? THEME.emerald : undefined}>
                          {fitWidth(
                            `${selected ? '▸ ' : '  '}${statusDot(c.isRunning ? 'running' : c.status)} ${c.title || c.id}${c.hasSwarm ? ' ⚡Swarm' : ''}`,
                            Math.floor(innerWidth * 0.65),
                          )}
                        </Text>
                        <Text dim={true}>
                          {fitWidth(`${c.model ?? c.provider ?? ''} · ${formatClock(c.updatedAt)}`, Math.floor(innerWidth * 0.32))}
                        </Text>
                      </Box>
                    );
                  })
                )
              ) : filteredProjects.length === 0 ? (
                <Text dim={true}>暂无匹配项目，按 Ctrl+R 将当前目录注册为项目。</Text>
              ) : (
                filteredProjects.map((p, idx) => {
                  const selected = idx === safeSessionIdx;
                  const current = p.id === state.activeProjectId;
                  return (
                    <Box
                      key={p.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      onClick={() => {
                        actions.setOverlay(null);
                        void actions.selectProject(p.id, { openLatestConversation: true });
                      }}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : current ? THEME.emerald : undefined}>
                        {fitWidth(`${selected ? '▸ ' : '  '}${p.name}`, Math.floor(innerWidth * 0.4))}
                      </Text>
                      <Text dim={true}>{fitWidth(formatShortPath(p.root), Math.floor(innerWidth * 0.56))}</Text>
                    </Box>
                  );
                })
              )}
            </ScrollBox>
            <Box flexDirection="row" justifyContent="space-between">
              <Box onClick={() => { actions.setOverlay(null); void actions.createConversation(); }}>
                <Text color={THEME.cyan}>[+ 新建对话 Ctrl+N]</Text>
              </Box>
              <Box onClick={() => void actions.registerCwdProject()}>
                <Text color={THEME.cyan}>[+ 注册当前目录 Ctrl+R]</Text>
              </Box>
              <Text dim={true}>Esc 关闭</Text>
            </Box>
          </Box>
        ) : null}

        {overlay === 'agent_picker' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                切换 Agent 内核与档案
              </Text>
              <Text dim={true}>↑↓ 选择 · Enter 切换 · Esc 关闭</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.profiles.length === 0 ? (
                <Text dim={true}>暂无可用的 Agent 档案。</Text>
              ) : (
                state.profiles.map((p, idx) => {
                  const selected = idx === safeAgentIdx;
                  const current = p.id === activeProfileId;
                  return (
                    <Box
                      key={p.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      onClick={() => {
                        actions.setOverlay(null);
                        void actions.selectAgentProfile(p.id);
                      }}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : current ? THEME.cyan : undefined}>
                        {selected ? '▸ ' : '  '}
                        {p.name} ({p.provider}) {current ? '· 当前' : ''}
                      </Text>
                      <Text dim={true}>
                        {fitWidth(
                          `${p.model ?? 'default'}${p.reasoningEffort ? ` · ${p.reasoningEffort}` : ''}${p.enabled === false ? ' [已停用]' : ''}`,
                          Math.floor(innerWidth * 0.46),
                        )}
                      </Text>
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'background_supervisor' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.amber}>
                全局后台任务监管 (Ctrl+G) · {state.backgroundRuns.length} 项运行中
              </Text>
              <Text dim={true}>Enter 直达 · Ctrl+O 返回 · r 刷新 · Esc 关闭</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.backgroundRuns.length === 0 ? (
                <Text dim={true}>当前没有运行中的后台会话或 Swarm。</Text>
              ) : (
                state.backgroundRuns.map((run, idx) => {
                  const selected = idx === safeBgIdx;
                  const attnColor =
                    run.attentionKind === 'error'
                      ? THEME.coral
                      : run.attentionKind
                        ? THEME.amber
                        : statusToneColor(run.status);
                  const attnBadge =
                    (run.attentionCount ?? 0) > 0
                      ? ` [${run.attentionKind ?? '待处理'}:${run.attentionCount}]`
                      : '';
                  return (
                    <Box
                      key={run.id}
                      flexDirection="column"
                      onClick={() => {
                        actions.setOverlay(null);
                        void actions.jumpToBackgroundRun(run);
                      }}
                    >
                      <Box flexDirection="row" gap={1}>
                        <Text color={attnColor}>{statusDot(run.status)}</Text>
                        <Text bold={selected} color={selected ? THEME.accent : undefined}>
                          {fitWidth(
                            `${selected ? '▸ ' : '  '}[${run.kind}] ${run.projectName} · ${run.title}${attnBadge}`,
                            Math.max(20, innerWidth - 12),
                          )}
                        </Text>
                        <Text dim={true}>{formatClock(run.updatedAt)}</Text>
                      </Box>
                      {run.summary ? (
                        <Box paddingLeft={4}>
                          <Text dim={true}>{fitWidth(run.summary, Math.max(16, innerWidth - 6))}</Text>
                        </Box>
                      ) : null}
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'quota_dashboard' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.cyan}>
                各厂商额度与上下文面板 (Ctrl+D)
              </Text>
              <Text dim={true}>r 强制刷新 · Esc 关闭</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.dashboardLoading ? (
                <Text color={THEME.amber}>正在刷新各厂商额度...</Text>
              ) : null}
              {state.quotaProviders.length === 0 ? (
                <Text dim={true}>暂无额度数据，按 [r] 拉取。</Text>
              ) : (
                state.quotaProviders.map(q => {
                  const bar = progressBar(q.usedPct, 14);
                  const pctText = q.usedPct !== null && q.usedPct !== undefined ? `${Math.round(q.usedPct)}%` : '—';
                  return (
                    <Box key={q.id} flexDirection="column" marginBottom={1}>
                      <Box flexDirection="row" justifyContent="space-between">
                        <Text bold={true} color={statusToneColor(q.status)}>
                          {statusDot(q.status)} {q.label} ({q.provider})
                        </Text>
                        <Text>
                          {bar} {pctText} {q.remainingText ? `· ${q.remainingText}` : ''}
                        </Text>
                      </Box>
                      <Text dim={true}>
                        {fitWidth(
                          `${q.status}${q.resetAt ? ` · 重置 ${q.resetAt}` : ''}${q.detail ? ` · ${q.detail}` : ''}`,
                          innerWidth,
                        )}
                      </Text>
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'memory_history' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.plum}>
                记忆与历史检索 (Ctrl+M)
              </Text>
              <Text dim={true}>Tab 切焦点 · Enter 搜索/读取 · Esc 关闭</Text>
            </Box>
            <Box
              borderStyle="round"
              borderColor={memFocus === 'input' ? THEME.borderActive : THEME.border}
              paddingX={1}
            >
              <Text>
                关键词: {memQuery}
                {memFocus === 'input' ? <Text color={THEME.accent}>▌</Text> : null}
              </Text>
            </Box>
            <Box flexDirection={innerWidth >= 72 ? 'row' : 'column'} gap={1}>
              <Box
                borderStyle="round"
                borderColor={memFocus === 'list' ? THEME.borderActive : THEME.border}
                width={innerWidth >= 72 ? Math.floor(innerWidth * 0.44) : '100%'}
                flexDirection="column"
                paddingX={1}
              >
                <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 3)}>
                  {state.memoryLoading ? (
                    <Text color={THEME.amber}>正在检索...</Text>
                  ) : combinedMemoryItems.length === 0 ? (
                    <Text dim={true}>输入关键词后按回车检索记忆与历史会话。</Text>
                  ) : (
                    combinedMemoryItems.map((item, idx) => {
                      const selected = idx === safeMemIdx;
                      return (
                        <Box
                          key={item.id}
                          flexDirection="column"
                          onClick={() => {
                            setMemIdx(idx);
                            if (item.kind === 'memory') void actions.readMemory(item.scopeKind, item.slug);
                            else void actions.readHistory(item.docId);
                          }}
                        >
                          <Text bold={selected} color={selected ? THEME.accent : undefined}>
                            {fitWidth(
                              `${selected ? '▸ ' : '  '}${item.title}`,
                              innerWidth >= 72 ? Math.floor(innerWidth * 0.4) : innerWidth - 4,
                            )}
                          </Text>
                          <Text dim={true}>
                            {fitWidth(
                              `  ${item.sub}`,
                              innerWidth >= 72 ? Math.floor(innerWidth * 0.4) : innerWidth - 4,
                            )}
                          </Text>
                        </Box>
                      );
                    })
                  )}
                </ScrollBox>
              </Box>
              <Box
                borderStyle="round"
                borderColor={THEME.border}
                flexGrow={1}
                flexDirection="column"
                paddingX={1}
              >
                <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 3)}>
                  {state.selectedMemory ? (
                    <Box flexDirection="column">
                      <Text bold={true} color={THEME.plum}>
                        [{state.selectedMemory.scopeKind}] {state.selectedMemory.title}
                      </Text>
                      <Ansi>
                        {renderMarkdownAnsi(
                          state.selectedMemory.content ?? state.selectedMemory.summary,
                          innerWidth >= 72 ? Math.floor(innerWidth * 0.5) : innerWidth - 4,
                        )}
                      </Ansi>
                    </Box>
                  ) : state.selectedHistory ? (
                    <Box flexDirection="column">
                      <Text bold={true} color={THEME.cyan}>
                        {state.selectedHistory.title || state.selectedHistory.docId}
                      </Text>
                      <Ansi>
                        {renderMarkdownAnsi(
                          state.selectedHistory.content ?? state.selectedHistory.snippet,
                          innerWidth >= 72 ? Math.floor(innerWidth * 0.5) : innerWidth - 4,
                        )}
                      </Ansi>
                    </Box>
                  ) : (
                    <Text dim={true}>选中条目后按回车预览完整内容。</Text>
                  )}
                </ScrollBox>
              </Box>
            </Box>
          </Box>
        ) : null}

        {overlay === 'model_picker' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                {targetMember ? `切换 @${targetMember.name} 模型` : '切换模型与思考力度'}
              </Text>
              <Text dim={true}>↑↓ 模型 · ←→ 力度 · Enter 应用 · r 刷新</Text>
            </Box>
            <Text dim={true}>
              档案: {targetProfile ? `${targetProfile.name} (${targetProfile.provider})` : '无'}
            </Text>
            <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 3)}>
              {modelOptions.length === 0 ? (
                <Text dim={true}>暂无可选模型，按 [r] 刷新。</Text>
              ) : (
                modelOptions.map((m, idx) => {
                  const selected = idx === safeModelIdx;
                  const current = targetMember
                    ? targetMember.model === m.id
                    : (activeConv?.model ?? state.selectedModel) === m.id;
                  return (
                    <Box
                      key={m.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      onClick={() => {
                        const effort = m.defaultReasoningEffort ?? availableEfforts[safeEffortIdx];
                        actions.setOverlay(null);
                        if (targetMember) void actions.switchSwarmMemberModel(targetMember.name, m.id, effort);
                        else void actions.updateConversationModel(m.id, effort);
                      }}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : current ? THEME.emerald : undefined}>
                        {selected ? '▸ ' : '  '}
                        {m.label} ({m.id}) {current ? '[当前]' : ''}
                      </Text>
                      {selected && availableEfforts.length > 0 ? (
                        <Text color={THEME.cyan}>力度: [{availableEfforts[safeEffortIdx]}]</Text>
                      ) : null}
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'node_picker' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.cyan}>
                本地与 SSH 执行节点 ({state.nodes.length})
              </Text>
              <Text dim={true}>Enter 连接/断开 · r 刷新 · Esc 关闭</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.nodes.length === 0 ? (
                <Text dim={true}>暂无已注册节点。</Text>
              ) : (
                state.nodes.map((node, idx) => {
                  const selected = idx === safeNodeIdx;
                  const stats: string[] = [];
                  if (node.platform) stats.push(node.platform);
                  if (node.cpuPct !== null && node.cpuPct !== undefined) stats.push(`cpu ${Math.round(node.cpuPct)}%`);
                  if (node.memPct !== null && node.memPct !== undefined) stats.push(`mem ${Math.round(node.memPct)}%`);
                  if (node.latencyMs !== null && node.latencyMs !== undefined) stats.push(`${node.latencyMs}ms`);
                  return (
                    <Box
                      key={node.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      onClick={() => {
                        if (node.status.toLowerCase() === 'connected') void actions.disconnectNode(node.id);
                        else void actions.connectNode(node.id);
                      }}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : statusToneColor(node.status)}>
                        {selected ? '▸ ' : '  '}
                        {statusDot(node.status)} {node.name} ({node.kind}) · {node.status}
                      </Text>
                      <Text dim={true}>
                        {fitWidth(`${node.host ?? 'local'}${stats.length ? ` · ${stats.join(' ')}` : ''}`, Math.floor(innerWidth * 0.45))}
                      </Text>
                    </Box>
                  );
                })
              )}
            </ScrollBox>
          </Box>
        ) : null}

        {overlay === 'help' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                CrossNode TUI 快捷键与命令速查
              </Text>
              <Text dim={true}>Esc / ? / q 关闭</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>全局操作</Text>
              <Text>  直接输入回车    首页直接开聊 / 对话页发送或排队插话</Text>
              <Text>  / 命令菜单      实时过滤执行 /new /resume /model /agent /swarm /nodes 等</Text>
              <Text>  Shift+Tab       循环切换思考力度（reasoning effort）</Text>
              <Text>  Ctrl+K          打开命令与会话/项目切换器</Text>
              <Text>  Ctrl+S          进入 / 退出 Swarm 蜂群面板</Text>
              <Text>  Ctrl+G / Ctrl+O 打开全局后台任务监管 / 跳转后一键返回</Text>
              <Text>  Ctrl+D / Ctrl+M 打开额度面板 / 检索记忆与历史</Text>
              <Text>  Ctrl+C × 2      有草稿先清空，连按两次退出（后台任务继续运行）</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>对话页快捷键</Text>
              <Text>  Shift+Enter / Alt+Enter / Ctrl+J  换行</Text>
              <Text>  Ctrl+P / Ctrl+T                   展开上下文 / 展开工具与 Diff</Text>
              <Text>  Ctrl+Y / Ctrl+N                   批准 / 拒绝待确认工具审批</Text>
              <Text>  1-9 / c / Esc                     回答多选/自填问题或取消</Text>
              <Text>  ↑ (空输入框) / Ctrl+X / Esc×2     编辑末条插话 / 取消插话 / 终止本轮回复</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>蜂群面板 (Swarm)</Text>
              <Text>  1-3 / Tab / Esc  切换 总览·讨论板·盯屏 / 返回对话</Text>
              <Text>  j/k / Enter      选择成员并进入实时盯屏</Text>
              <Text>  c / m / x / K / L  发消息 / 切模型 / 取消轮次 / 终止 / 合入</Text>
            </Box>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
