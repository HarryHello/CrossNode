import React, { useEffect, useMemo, useState } from 'react';
import { Ansi, Box, ScrollBox, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import { renderMarkdownAnsi } from './markdown.js';
import {
  THEME,
  clampIndex,
  fitWidth,
  formatClock,
  progressBar,
  statusDot,
  statusToneColor,
} from './theme.js';

export interface OverlaysProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  modelPickerTargetMember: string | null;
  onOpenModelPicker: (memberName?: string) => void;
  onExitRequested: () => void;
}

interface PaletteEntry {
  id: string;
  kind: 'command' | 'project' | 'conversation' | 'swarm';
  label: string;
  detail: string;
  run: () => void;
}

export function Overlays({
  state,
  actions,
  columns,
  rows,
  modelPickerTargetMember,
  onOpenModelPicker,
  onExitRequested,
}: OverlaysProps): React.JSX.Element | null {
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIdx, setPaletteIdx] = useState(0);
  const [bgIdx, setBgIdx] = useState(0);
  const [memQuery, setMemQuery] = useState('');
  const [memFocus, setMemFocus] = useState<'input' | 'list'>('input');
  const [memIdx, setMemIdx] = useState(0);
  const [modelIdx, setModelIdx] = useState(0);
  const [effortIdx, setEffortIdx] = useState(0);
  const [nodeIdx, setNodeIdx] = useState(0);

  const overlay = state.overlay;
  const panelWidth = Math.max(40, Math.min(columns - 4, 108));
  const innerWidth = Math.max(28, panelWidth - 4);
  const listHeight = Math.max(6, rows - 12);

  // Resolve target profile for model_picker
  const activeConv = useMemo(
    () => state.conversations.find(c => c.id === state.activeConversationId) ?? null,
    [state.conversations, state.activeConversationId],
  );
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
    return state.profiles[0] ?? null;
  }, [targetMember, activeConv, state.profiles]);

  const modelOptions = useMemo(
    () => (targetProfile ? (state.modelsByProfile[targetProfile.id] ?? []) : []),
    [targetProfile, state.modelsByProfile],
  );

  // Load models when opening model_picker if not cached
  useEffect(() => {
    if (overlay === 'model_picker' && targetProfile && !state.modelsByProfile[targetProfile.id]?.length) {
      void actions.loadProfileModels(targetProfile.id, false);
    }
  }, [overlay, targetProfile, state.modelsByProfile, actions]);

  // Reset palette query when opening command_palette
  useEffect(() => {
    if (overlay === 'command_palette') {
      setPaletteQuery('');
      setPaletteIdx(0);
    }
  }, [overlay]);

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    const entries: PaletteEntry[] = [
      { id: 'cmd:new', kind: 'command', label: '/new — New Conversation', detail: 'Start a fresh chat in active project', run: () => void actions.createConversation() },
      { id: 'cmd:model', kind: 'command', label: '/model — Switch Model & Effort', detail: 'Change active model or reasoning effort', run: () => onOpenModelPicker(undefined) },
      { id: 'cmd:nodes', kind: 'command', label: '/nodes — Local & SSH Nodes', detail: 'Connect or disconnect execution nodes', run: () => actions.setOverlay('node_picker') },
      { id: 'cmd:bg', kind: 'command', label: '/bg — Background Supervisor', detail: 'Inspect all running sessions & Swarms', run: () => actions.setOverlay('background_supervisor') },
      { id: 'cmd:quota', kind: 'command', label: '/quota — Quota Dashboard', detail: '7-provider quota & usage breakdown', run: () => { actions.setOverlay('quota_dashboard'); void actions.refreshDashboard(false); } },
      { id: 'cmd:memory', kind: 'command', label: '/memory — Memory & History', detail: 'Search persistent memory & transcripts', run: () => actions.setOverlay('memory_history') },
      { id: 'cmd:launchpad', kind: 'command', label: '/projects — Launchpad', detail: 'Return to project & session overview', run: () => { actions.setOverlay(null); actions.setView('launchpad'); } },
      { id: 'cmd:refresh', kind: 'command', label: '/refresh — Refresh Workspace', detail: 'Reload projects, sessions, and nodes', run: () => { actions.setOverlay(null); void actions.refreshAll(); } },
      { id: 'cmd:help', kind: 'command', label: '/help — Keyboard Shortcuts', detail: 'Show full shortcut reference', run: () => actions.setOverlay('help') },
      { id: 'cmd:quit', kind: 'command', label: '/quit — Exit TUI', detail: 'Close TUI (daemon keeps running if busy)', run: onExitRequested },
    ];
    for (const p of state.projects) {
      entries.push({
        id: `proj:${p.id}`,
        kind: 'project',
        label: `Project: ${p.name}`,
        detail: p.root,
        run: () => {
          actions.setOverlay(null);
          void actions.selectProject(p.id, { openLatestConversation: true });
        },
      });
    }
    for (const c of state.conversations) {
      entries.push({
        id: `conv:${c.id}`,
        kind: 'conversation',
        label: `Session: ${c.title || c.id}`,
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
        kind: 'swarm',
        label: `Swarm: ${sw.title || sw.id}`,
        detail: `${sw.workingCount}W · ${sw.waitingCount}Q · ${sw.failedCount}F`,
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
  }, [paletteQuery, state.projects, state.conversations, state.swarms, actions, onOpenModelPicker, onExitRequested]);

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
      if (input && !key.ctrl && !key.meta) {
        setPaletteQuery(prev => prev + input);
        setPaletteIdx(0);
      }
    },
    { isActive: overlay === 'command_palette' },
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
        if (input && !key.ctrl && !key.meta) {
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
        borderStyle="single"
        borderColor={THEME.borderActive}
        width={panelWidth}
        flexDirection="column"
        paddingX={1}
        gap={1}
      >
        {overlay === 'command_palette' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                Command / Project / Session Switcher (^K)
              </Text>
              <Text dim={true}>↑↓ select · Enter run · Esc close</Text>
            </Box>
            <Box borderStyle="single" borderColor={THEME.border} paddingX={1}>
              <Text>
                &gt; {paletteQuery}
                <Text color={THEME.accent}>▌</Text>
              </Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {paletteEntries.length === 0 ? (
                <Text dim={true}>No matching commands, projects, or sessions.</Text>
              ) : (
                paletteEntries.slice(0, 40).map((entry, idx) => {
                  const selected = idx === safePaletteIdx;
                  return (
                    <Box key={entry.id} flexDirection="row" justifyContent="space-between" gap={1}>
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

        {overlay === 'background_supervisor' ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.amber}>
                Global Background Supervisor (^G) · {state.backgroundRuns.length} active
              </Text>
              <Text dim={true}>Enter jump · ^O return · r refresh · Esc close</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.backgroundRuns.length === 0 ? (
                <Text dim={true}>No active background conversations or Swarms.</Text>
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
                      ? ` [${run.attentionKind ?? 'attn'}:${run.attentionCount}]`
                      : '';
                  return (
                    <Box key={run.id} flexDirection="column">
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
                Provider Quota & Context Dashboard (^D)
              </Text>
              <Text dim={true}>r force refresh · Esc close</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.dashboardLoading ? (
                <Text color={THEME.amber}>Refreshing provider quotas...</Text>
              ) : null}
              {state.quotaProviders.length === 0 ? (
                <Text dim={true}>No provider quota data available yet. Press [r] to fetch.</Text>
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
                          `${q.status}${q.resetAt ? ` · reset ${q.resetAt}` : ''}${q.detail ? ` · ${q.detail}` : ''}`,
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
                Memory & History Search (^M)
              </Text>
              <Text dim={true}>Tab switch focus · Enter search/read · Esc close</Text>
            </Box>
            <Box
              borderStyle="single"
              borderColor={memFocus === 'input' ? THEME.borderActive : THEME.border}
              paddingX={1}
            >
              <Text>
                Search: {memQuery}
                {memFocus === 'input' ? <Text color={THEME.accent}>▌</Text> : null}
              </Text>
            </Box>
            <Box flexDirection={innerWidth >= 72 ? 'row' : 'column'} gap={1}>
              <Box
                borderStyle="single"
                borderColor={memFocus === 'list' ? THEME.borderActive : THEME.border}
                width={innerWidth >= 72 ? Math.floor(innerWidth * 0.44) : '100%'}
                flexDirection="column"
                paddingX={1}
              >
                <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 3)}>
                  {state.memoryLoading ? (
                    <Text color={THEME.amber}>Searching...</Text>
                  ) : combinedMemoryItems.length === 0 ? (
                    <Text dim={true}>Press Enter to search memories & transcripts.</Text>
                  ) : (
                    combinedMemoryItems.map((item, idx) => {
                      const selected = idx === safeMemIdx;
                      return (
                        <Box key={item.id} flexDirection="column">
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
                borderStyle="single"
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
                    <Text dim={true}>Select an entry and press Enter to preview full content.</Text>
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
                {targetMember
                  ? `Switch Model for @${targetMember.name}`
                  : 'Switch Conversation Model'}
              </Text>
              <Text dim={true}>↑↓ model · ←→ effort · Enter apply · r refresh</Text>
            </Box>
            <Text dim={true}>
              Profile: {targetProfile ? `${targetProfile.name} (${targetProfile.provider})` : 'none'}
            </Text>
            <ScrollBox flexDirection="column" height={Math.max(5, listHeight - 3)}>
              {modelOptions.length === 0 ? (
                <Text dim={true}>No models loaded for this profile. Press [r] to refresh.</Text>
              ) : (
                modelOptions.map((m, idx) => {
                  const selected = idx === safeModelIdx;
                  const current = targetMember
                    ? targetMember.model === m.id
                    : activeConv?.model === m.id;
                  return (
                    <Box key={m.id} flexDirection="row" justifyContent="space-between">
                      <Text bold={selected} color={selected ? THEME.accent : current ? THEME.emerald : undefined}>
                        {selected ? '▸ ' : '  '}
                        {m.label} ({m.id}) {current ? '[current]' : ''}
                      </Text>
                      {selected && availableEfforts.length > 0 ? (
                        <Text color={THEME.cyan}>
                          effort: [{availableEfforts[safeEffortIdx]}]
                        </Text>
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
                Execution Nodes ({state.nodes.length})
              </Text>
              <Text dim={true}>Enter connect/disconnect · r refresh · Esc close</Text>
            </Box>
            <ScrollBox flexDirection="column" height={listHeight}>
              {state.nodes.length === 0 ? (
                <Text dim={true}>No nodes registered.</Text>
              ) : (
                state.nodes.map((node, idx) => {
                  const selected = idx === safeNodeIdx;
                  const stats: string[] = [];
                  if (node.platform) stats.push(node.platform);
                  if (node.cpuPct !== null && node.cpuPct !== undefined) stats.push(`cpu ${Math.round(node.cpuPct)}%`);
                  if (node.memPct !== null && node.memPct !== undefined) stats.push(`mem ${Math.round(node.memPct)}%`);
                  if (node.latencyMs !== null && node.latencyMs !== undefined) stats.push(`${node.latencyMs}ms`);
                  return (
                    <Box key={node.id} flexDirection="row" justifyContent="space-between">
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
                CrossNode TUI Keyboard Shortcuts
              </Text>
              <Text dim={true}>Esc / ? / q close</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>Global</Text>
              <Text>  Ctrl+K       Command / Project / Session Switcher</Text>
              <Text>  Ctrl+G       Global Background Supervisor (all active runs)</Text>
              <Text>  Ctrl+O       Return to previous location before jump</Text>
              <Text>  Ctrl+D       7-Provider Quota & Context Dashboard</Text>
              <Text>  Ctrl+M       Persistent Memory & History Search</Text>
              <Text>  Ctrl+B       Toggle collapsible right rail (&gt;=110 cols)</Text>
              <Text>  Alt+1..4 / F1..F4  Switch Chat / Overview / Board / Inspector</Text>
              <Text>  Ctrl+C × 2   Clear input first, press twice to exit TUI</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>Chat & Composer</Text>
              <Text>  Enter / Shift+Enter / ^J   Send message / Insert newline</Text>
              <Text>  Ctrl+T       Expand/collapse tool calls & ANSI diffs</Text>
              <Text>  PgUp / PgDn / Wheel        Scroll conversation history</Text>
              <Text>  Esc × 2      Cancel active running turn</Text>
              <Text>  ↑ (empty) / ^S / ^P / ^X   Edit / Steer / Pause / Drop interjection</Text>
              <Text>  1-9 / ^Y / ^N  Answer pending questions or decide approvals</Text>
            </Box>
            <Box flexDirection="column">
              <Text bold={true} color={THEME.cyan}>Swarm Views (Overview / Board / Inspector)</Text>
              <Text>  1-4          Jump between Chat, Overview, Board, Inspector</Text>
              <Text>  j/k, Enter   Select member & open Live Inspector</Text>
              <Text>  c / m / x / K / L          Message / Model / Cancel / Kill / Land</Text>
              <Text>  f / e / F    Board sender filter / Expand evidence / Follow-Active</Text>
            </Box>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
