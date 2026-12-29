import {AttachmentDraft} from './AttachmentDraft.ts';
import React, { useEffect, useMemo, useState } from 'react';
import { Ansi, Box, ScrollBox, Text, stringWidth, useInput } from '../ui-engine.js';
import type { ScrollBoxHandle } from '../ui-engine.js';
import type { DOMElement } from '../ink/dom.js';
import type { TuiActions, TuiState } from '../core/types.js';
import type { SlashCommandItem } from './PromptBox.js';
import { renderMarkdownAnsi } from './markdown.js';
import { AgentsManagerOverlay, ProjectManagerOverlay } from './ManagersOverlays.js';
import { ArchiveOverlay, PluginsOverlay, SideQuestionsOverlay } from './FeatureOverlays.js';
import { NewSessionModal } from './NewSessionModal.js';
import {
  THEME,
  clampIndex,
  fitHeaderPair,
  fitWidth,
  formatClock,
  formatShortPath,
  isModifiedKey,
  progressBar,
  statusDot,
  statusToneColor,
} from './theme.js';
import { measureEndCaret, useInputCursor } from './input-cursor.ts';

export interface OverlaysProps {
  stageCommand: (cmd: string) => void;
  clearSwarmDraft: (task: string) => void;
  state: TuiState;
  actions: TuiActions;
  commands: ReadonlyArray<SlashCommandItem>;
  columns: number;
  rows: number;
  modelPickerTargetMember: string | null;
  stagedPrompt: string | null;
  onCancelNewSession: () => void;
  onNewSessionSubmitted: () => void;
  onOpenNewSession: () => void;
  onOpenAgentsFromNewSession: () => void;
  onCloseAgentsManager: () => void;
}

interface PaletteEntry {
  id: string;
  label: string;
  detail: string;
  run: () => void;
}

export function Overlays({
  stageCommand, clearSwarmDraft,
  state,
  actions,
  commands,
  columns,
  rows,
  modelPickerTargetMember,
  stagedPrompt,
  onCancelNewSession,
  onNewSessionSubmitted,
  onOpenNewSession,
  onOpenAgentsFromNewSession,
  onCloseAgentsManager,
}: OverlaysProps): React.JSX.Element | null {
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIdx, setPaletteIdx] = useState(0);
  const [sessionTab, setSessionTab] = useState<'conversations' | 'projects'>('conversations');
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionIdx, setSessionIdx] = useState(0);
  const [bgIdx, setBgIdx] = useState(0);
  const [memQuery, setMemQuery] = useState('');
  const [memFocus, setMemFocus] = useState<'input' | 'list'>('input');
  const [memIdx, setMemIdx] = useState(0);
  const [modelIdx, setModelIdx] = useState(0);
  const [effortIdx, setEffortIdx] = useState(0);
  const [nodeIdx, setNodeIdx] = useState(0);

  const overlay = state.overlay;
  const panelWidth = Math.max(1, Math.min(columns - 4, 96));
  const innerWidth = Math.max(1, panelWidth - 4);
  const listHeight = Math.max(2, rows - 12);
  const inputCaretWidth = Math.max(1, innerWidth - 4);
  const paletteCaret = measureEndCaret(`❯ ${paletteQuery}`, inputCaretWidth);
  const sessionCaret = measureEndCaret(`过滤: ${sessionQuery}`, inputCaretWidth);
  const memoryCaret = measureEndCaret(`关键词: ${memQuery}`, inputCaretWidth);
  const paletteCursorRef = useInputCursor(
    overlay === 'command_palette',
    1 + paletteCaret.line,
    2 + paletteCaret.column,
  );
  const sessionCursorRef = useInputCursor(
    overlay === 'session_picker',
    1 + sessionCaret.line,
    2 + sessionCaret.column,
  );
  const memoryCursorRef = useInputCursor(
    overlay === 'memory_history' && memFocus === 'input',
    1 + memoryCaret.line,
    2 + memoryCaret.column,
  );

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
    }
  }, [overlay]);

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    const entries: PaletteEntry[] = commands.map((c) => ({
      id: `cmd:${c.cmd}`,
      label: `${c.cmd}${c.aliases?.length ? ` (${c.aliases.join(', ')})` : ''} — ${c.desc}`,
      detail: '命令',
      run: () => {
        if (c.required) return stageCommand(c.cmd);
        actions.setOverlay(null);
        void c.run();
      },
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
  }, [commands, stageCommand, paletteQuery, state.projects, state.conversations, state.swarms, actions]);

  const visibleConversations = useMemo(
    () => (state.conversations.length > 0 ? state.conversations : state.allConversations),
    [state.conversations, state.allConversations],
  );

  const filteredConversations = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return visibleConversations;
    return visibleConversations.filter(
      c =>
        (c.title || c.id).toLowerCase().includes(q) ||
        (c.model ?? '').toLowerCase().includes(q) ||
        (c.provider ?? '').toLowerCase().includes(q),
    );
  }, [visibleConversations, sessionQuery]);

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
  const safeBgIdx = clampIndex(bgIdx, state.backgroundRuns.length);
  const safeMemIdx = clampIndex(memIdx, combinedMemoryItems.length);
  const safeModelIdx = clampIndex(modelIdx, modelOptions.length);
  const selectedModelOption = modelOptions[safeModelIdx] ?? null;
  const availableEfforts = selectedModelOption?.reasoningEfforts ?? [];
  const safeEffortIdx = clampIndex(effortIdx, availableEfforts.length);
  const safeNodeIdx = clampIndex(nodeIdx, state.nodes.length);
  const listRef = React.useRef<ScrollBoxHandle>(null);
  const selectedRef = React.useRef<DOMElement>(null);
  React.useLayoutEffect(() => {
    const list = listRef.current;
    const row = selectedRef.current;
    if (!list || !row) return;
    list.scrollToElement(row, -Math.floor(list.getViewportHeight() / 2));
  }, [overlay, sessionTab, safePaletteIdx, safeSessionIdx, safeBgIdx, safeMemIdx, safeModelIdx, safeNodeIdx, rows, columns]);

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
      if (isModifiedKey(key)) return;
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
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (key.ctrl && !key.meta) {
        if (input === 'n') {
          onOpenNewSession();
          return;
        }
        if (input === 'r') {
          void actions.registerCwdProject();
          return;
        }
        if (input === 'a' && sessionTab === 'conversations') {
          const conv = filteredConversations[safeSessionIdx];
          if (conv) {
            void Promise.resolve(actions.archiveConversation?.(conv.id))
              .then(() =>
                actions.showToast(`已归档「${conv.title || conv.id}」`, 'success'),
              )
              .catch(() => {});
          }
          return;
        }
        return;
      }
      if (isModifiedKey(key)) return;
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

  // Background supervisor input
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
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
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
      if (input === 'q') {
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
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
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
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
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
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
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
      if (event.isPasted || key.isPasted) return;
      if (key.escape) {
        actions.setOverlay(null);
        return;
      }
      if (isModifiedKey(key)) return;
      if (key.return || input === '?' || input === 'q') {
        actions.setOverlay(null);
      }
    },
    { isActive: overlay === 'help' },
  );


  const draftFiles = React.useContext(AttachmentDraft);
  const report = state.commandReport;
  const reportRef = React.useRef<ScrollBoxHandle>(null);
  const [answer, setAnswer] = useState('');
  useEffect(() => {
    setAnswer('');
    const id = report?.sidecar;
    if (overlay !== 'command_report' || !id) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const { text, done } = await actions.readSidecar(id);
        if (disposed) return;
        setAnswer(text);
        if (!done) timer = setTimeout(read, 1500);
      } catch (error) {
        if (!disposed) setAnswer(String(error));
      }
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [overlay, report, actions]);
  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) return;
      if (key.escape || input === 'q') actions.setOverlay(null);
      else if (key.upArrow || key.pageUp)
        reportRef.current?.scrollBy(key.pageUp ? -listHeight : -1);
      else if (key.downArrow || key.pageDown)
        reportRef.current?.scrollBy(key.pageDown ? listHeight : 1);
      else if (report?.swarmTask && (input === '1' || input === '2')) {
        const task = report.swarmTask;
        void actions
          .runCommand('swarm', task, input === '1' ? 'read_only' : 'workspace_full', draftFiles.files)
          .then((ok) => {
            if (ok) {
              draftFiles.remove(draftFiles.files);
              clearSwarmDraft(task);
            }
          });
      }
    },
    { isActive: overlay === 'command_report' },
  );
  if (!overlay) return null;
  if (overlay === 'command_report' && report)
    return (
      <Box flexDirection="column" height={rows} width={columns} borderStyle="round" paddingX={1}>
        <Text bold color={THEME.accent}>
          {report.title}
        </Text>
        <ScrollBox ref={reportRef} flexDirection="column" flexBasis={0} flexGrow={1}>
          <Text>{answer || report.text}</Text>
        </ScrollBox>
        <Text dim>↑↓ 滚动 · Esc 关闭</Text>
      </Box>
    );

  if (overlay === 'new_session') {
    return (
      <NewSessionModal
        state={state}
        actions={actions}
        stagedPrompt={stagedPrompt}
        columns={columns}
        rows={rows}
        isActive={true}
        onCancel={onCancelNewSession}
        onSubmitted={onNewSessionSubmitted}
        onOpenRegisterAgent={onOpenAgentsFromNewSession}
      />
    );
  }

  if (overlay === 'agents_manager') {
    return (
      <AgentsManagerOverlay
        state={state}
        actions={actions}
        columns={columns}
        rows={rows}
        isActive={true}
        onClose={onCloseAgentsManager}
      />
    );
  }

  if (overlay === 'project_manager') {
    return (
      <ProjectManagerOverlay
        state={state}
        actions={actions}
        columns={columns}
        rows={rows}
        isActive={true}
        onClose={() => actions.setOverlay(null)}
      />
    );
  }

  if (overlay === 'side_questions') {
    return <SideQuestionsOverlay state={state} actions={actions} columns={columns} rows={rows} />;
  }
  if (overlay === 'plugins') {
    return <PluginsOverlay state={state} actions={actions} columns={columns} rows={rows} />;
  }
  if (overlay === 'archive') {
    return <ArchiveOverlay state={state} actions={actions} columns={columns} rows={rows} />;
  }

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
        {overlay === 'command_palette' ? (() => {
          const hdr = fitHeaderPair(
            '命令与会话切换 (Ctrl+K)',
            '↑↓ 选择 · Enter 执行 · Esc 关闭',
            innerWidth,
          );
          const leftMax = Math.floor(innerWidth * 0.56);
          const rightMax = Math.max(10, innerWidth - leftMax - 2);
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.accent} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
              <Box ref={paletteCursorRef} borderStyle="round" borderColor={THEME.border} paddingX={1}>
                <Text>
                  ❯ {paletteQuery}
                  <Text color={THEME.accent}>▌</Text>
                </Text>
              </Box>
              <ScrollBox ref={listRef} flexDirection="column" height={listHeight}>
                {paletteEntries.length === 0 ? (
                  <Text dim={true}>没有匹配的命令、项目或会话。</Text>
                ) : (
                  paletteEntries.map((entry, idx) => {
                    const selected = idx === safePaletteIdx;
                    return (
                      <Box
                        ref={selected ? selectedRef : undefined}
                        key={entry.id}
                        flexDirection="row"
                        justifyContent="space-between"
                        gap={1}
                        onClick={entry.run}
                      >
                        <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                          {fitWidth(`${selected ? '▸ ' : '  '}${entry.label}`, leftMax)}
                        </Text>
                        <Text dim={true} wrap="truncate-end">
                          {fitWidth(entry.detail, rightMax)}
                        </Text>
                      </Box>
                    );
                  })
                )}
              </ScrollBox>
            </Box>
          );
        })() : null}

        {overlay === 'session_picker' ? (() => {
          const convTabLabel = `[会话 ${state.conversations.length}]`;
          const projTabLabel = `[项目 ${state.projects.length}]`;
          const tabsWidth = stringWidth(convTabLabel) + stringWidth(projTabLabel) + 2;
          const rightHintMax = Math.max(14, innerWidth - tabsWidth - 2);
          const rightHint =
            innerWidth >= 90
              ? 'Ctrl+A 归档 · Tab 切标签 · Ctrl+N 新对话 · Ctrl+R 注册当前目录'
              : innerWidth >= 76
                ? 'Tab 切标签 · Ctrl+N 新对话 · Ctrl+R 注册当前目录'
                : 'Tab 切标签 · Ctrl+N 新建 · Ctrl+R 注册';
          const convLeftMax = Math.floor(innerWidth * 0.62);
          const convRightMax = Math.max(12, innerWidth - convLeftMax - 2);
          const projLeftMax = Math.floor(innerWidth * 0.4);
          const projRightMax = Math.max(14, innerWidth - projLeftMax - 2);
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Box flexDirection="row" gap={2}>
                  <Box onClick={() => { setSessionTab('conversations'); setSessionIdx(0); }}>
                    <Text bold={sessionTab === 'conversations'} color={sessionTab === 'conversations' ? THEME.accent : THEME.muted}>
                      {convTabLabel}
                    </Text>
                  </Box>
                  <Box onClick={() => { setSessionTab('projects'); setSessionIdx(0); }}>
                    <Text bold={sessionTab === 'projects'} color={sessionTab === 'projects' ? THEME.accent : THEME.muted}>
                      {projTabLabel}
                    </Text>
                  </Box>
                </Box>
                <Text dim={true} wrap="truncate-end">
                  {fitWidth(rightHint, rightHintMax)}
                </Text>
              </Box>
              <Box ref={sessionCursorRef} borderStyle="round" borderColor={THEME.border} paddingX={1}>
                <Text>
                  过滤: {sessionQuery}
                  <Text color={THEME.accent}>▌</Text>
                </Text>
              </Box>
              <ScrollBox ref={listRef} flexDirection="column" height={Math.max(2, listHeight - 1)}>
                {sessionTab === 'conversations' ? (
                  filteredConversations.length === 0 ? (
                    <Text dim={true}>暂无匹配会话，按 Ctrl+N 新建对话。</Text>
                  ) : (
                    filteredConversations.map((c, idx) => {
                      const selected = idx === safeSessionIdx;
                      const current = c.id === state.activeConversationId;
                      return (
                        <Box
                          ref={selected ? selectedRef : undefined}
                          key={c.id}
                          flexDirection="row"
                          justifyContent="space-between"
                          gap={1}
                          onClick={() => {
                            actions.setOverlay(null);
                            void actions.selectConversation(c.id, { targetView: 'chat' });
                          }}
                        >
                          <Text
                            bold={selected}
                            color={selected ? THEME.accent : current ? THEME.emerald : undefined}
                            wrap="truncate-end"
                          >
                            {fitWidth(
                              `${selected ? '▸ ' : '  '}${statusDot(c.isRunning ? 'running' : c.status)} ${c.title || c.id}${c.hasSwarm ? ' ⚡Swarm' : ''}`,
                              convLeftMax,
                            )}
                          </Text>
                          <Text dim={true} wrap="truncate-end">
                            {fitWidth(`${c.model ?? c.provider ?? ''} · ${formatClock(c.updatedAt)}`, convRightMax)}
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
                        ref={selected ? selectedRef : undefined}
                        key={p.id}
                        flexDirection="row"
                        justifyContent="space-between"
                        gap={1}
                        onClick={() => {
                          actions.setOverlay(null);
                          void actions.selectProject(p.id, { openLatestConversation: true });
                        }}
                      >
                        <Text
                          bold={selected}
                          color={selected ? THEME.accent : current ? THEME.emerald : undefined}
                          wrap="truncate-end"
                        >
                          {fitWidth(`${selected ? '▸ ' : '  '}${p.name}`, projLeftMax)}
                        </Text>
                        <Text dim={true} wrap="truncate-end">
                          {fitWidth(formatShortPath(p.root), projRightMax)}
                        </Text>
                      </Box>
                    );
                  })
                )}
              </ScrollBox>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Box onClick={onOpenNewSession}>
                  <Text color={THEME.cyan} wrap="truncate-end">[+ 新建对话 Ctrl+N]</Text>
                </Box>
                <Box onClick={() => actions.setOverlay('project_manager')}>
                  <Text color={THEME.cyan} wrap="truncate-end">[项目管理 /projects]</Text>
                </Box>
                <Text dim={true} wrap="truncate-end">Esc 关闭</Text>
              </Box>
            </Box>
          );
        })() : null}

        {overlay === 'background_supervisor' ? (() => {
          const hdr = fitHeaderPair(
            `全局后台任务监管 (Ctrl+G) · ${state.backgroundRuns.length} 项运行中`,
            innerWidth >= 82 ? 'Enter 直达 · Ctrl+O 返回 · r 刷新 · Esc 关闭' : 'Enter 直达 · r 刷新 · Esc 关闭',
            innerWidth,
          );
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.amber} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
            <ScrollBox ref={listRef} flexDirection="column" height={listHeight}>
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
                      ref={selected ? selectedRef : undefined}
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
          );
        })() : null}

        {overlay === 'quota_dashboard' ? (() => {
          const hdr = fitHeaderPair('各厂商额度与上下文面板 (Ctrl+D)', 'r 强制刷新 · Esc 关闭', innerWidth);
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.cyan} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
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
                    const rowPair = fitHeaderPair(
                      `${statusDot(q.status)} ${q.label} (${q.provider})`,
                      `${bar} ${pctText}${q.remainingText ? ` · ${q.remainingText}` : ''}`,
                      innerWidth,
                    );
                    return (
                      <Box key={q.id} flexDirection="column" marginBottom={1}>
                        <Box flexDirection="row" justifyContent="space-between" gap={1}>
                          <Text bold={true} color={statusToneColor(q.status)} wrap="truncate-end">
                            {rowPair.left}
                          </Text>
                          <Text wrap="truncate-end">{rowPair.right}</Text>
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
          );
        })() : null}

        {overlay === 'memory_history' ? (() => {
          const hdr = fitHeaderPair('记忆与历史检索 (Ctrl+M)', 'Tab 切焦点 · Enter 搜索/读取 · Esc 关闭', innerWidth);
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.plum} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
              <Box
                ref={memoryCursorRef}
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
                  width={innerWidth >= 72 ? Math.floor(innerWidth * 0.44) : undefined}
                  flexDirection="column"
                  paddingX={1}
                >
                <ScrollBox ref={listRef} flexDirection="column" height={Math.max(2, listHeight - 3)}>
                  {state.memoryLoading ? (
                    <Text color={THEME.amber}>正在检索...</Text>
                  ) : combinedMemoryItems.length === 0 ? (
                    <Text dim={true}>输入关键词后按回车检索记忆与历史会话。</Text>
                  ) : (
                    combinedMemoryItems.map((item, idx) => {
                      const selected = idx === safeMemIdx;
                      return (
                        <Box
                          ref={selected ? selectedRef : undefined}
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
                <ScrollBox flexDirection="column" height={Math.max(2, listHeight - 3)}>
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
          );
        })() : null}

        {overlay === 'model_picker' ? (() => {
          const hdr = fitHeaderPair(
            targetMember ? `切换 @${targetMember.name} 模型` : '切换模型与思考力度',
            '↑↓ 模型 · ←→ 力度 · Enter 应用 · Esc 关闭',
            innerWidth,
          );
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.accent} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
              <Text dim={true}>
                档案: {targetProfile ? `${targetProfile.name} (${targetProfile.provider})` : '无'}
              </Text>
              <ScrollBox ref={listRef} flexDirection="column" height={Math.max(2, listHeight - 3)}>
                {modelOptions.length === 0 ? (
                  <Text dim={true}>暂无可选模型，按 [r] 刷新。</Text>
                ) : (
                  modelOptions.map((m, idx) => {
                    const selected = idx === safeModelIdx;
                    const current = targetMember
                      ? targetMember.model === m.id
                      : (activeConv?.model ?? state.selectedModel) === m.id;
                    const labelText = `${selected ? '▸ ' : '  '}${m.label} (${m.id})${current ? ' [当前]' : ''}`;
                    const effortBadge =
                      selected && availableEfforts.length > 0
                        ? `力度: [${availableEfforts[safeEffortIdx]}]`
                        : '';
                    const rowPair = effortBadge
                      ? fitHeaderPair(labelText, effortBadge, innerWidth)
                      : { left: fitWidth(labelText, innerWidth), right: '' };
                    return (
                      <Box
                        ref={selected ? selectedRef : undefined}
                        key={m.id}
                        flexDirection="row"
                        justifyContent="space-between"
                        gap={1}
                        onClick={() => {
                          const effort = m.defaultReasoningEffort ?? availableEfforts[safeEffortIdx];
                          actions.setOverlay(null);
                          if (targetMember) void actions.switchSwarmMemberModel(targetMember.name, m.id, effort);
                          else void actions.updateConversationModel(m.id, effort);
                        }}
                      >
                        <Text bold={selected} color={selected ? THEME.accent : current ? THEME.emerald : undefined} wrap="truncate-end">
                          {rowPair.left}
                        </Text>
                        {rowPair.right ? (
                          <Text color={THEME.cyan} wrap="truncate-end">
                            {rowPair.right}
                          </Text>
                        ) : null}
                      </Box>
                    );
                  })
                )}
              </ScrollBox>
            </Box>
          );
        })() : null}

        {overlay === 'node_picker' ? (() => {
          const hdr = fitHeaderPair(
            `本地与 SSH 执行节点 (${state.nodes.length})`,
            'Enter 连接/断开 · r 刷新 · Esc 关闭',
            innerWidth,
          );
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.cyan} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
              <ScrollBox ref={listRef} flexDirection="column" height={listHeight}>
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
                    const rowPair = fitHeaderPair(
                      `${selected ? '▸ ' : '  '}${statusDot(node.status)} ${node.name} (${node.kind}) · ${node.status}`,
                      `${node.host ?? 'local'}${stats.length ? ` · ${stats.join(' ')}` : ''}`,
                      innerWidth,
                    );
                    return (
                      <Box
                        ref={selected ? selectedRef : undefined}
                        key={node.id}
                        flexDirection="row"
                        justifyContent="space-between"
                        gap={1}
                        onClick={() => {
                          if (node.status.toLowerCase() === 'connected') void actions.disconnectNode(node.id);
                          else void actions.connectNode(node.id);
                        }}
                      >
                        <Text bold={selected} color={selected ? THEME.accent : statusToneColor(node.status)} wrap="truncate-end">
                          {rowPair.left}
                        </Text>
                        <Text dim={true} wrap="truncate-end">
                          {rowPair.right}
                        </Text>
                      </Box>
                    );
                  })
                )}
              </ScrollBox>
            </Box>
          );
        })() : null}

        {overlay === 'help' ? (() => {
          const hdr = fitHeaderPair('CrossNode TUI 快捷键与命令速查', 'Esc / ? / q 关闭', innerWidth);
          return (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold={true} color={THEME.accent} wrap="truncate-end">
                  {hdr.left}
                </Text>
                <Text dim={true} wrap="truncate-end">
                  {hdr.right}
                </Text>
              </Box>
              <Box flexDirection="column">
                <Text bold={true} color={THEME.cyan}>常用指令 · 输入 / 查看当前会话支持的全部命令</Text>
                <Text>  /new (/chat /clear)         新建会话（先选主 Agent、模型与思考力度）</Text>
                <Text>  /resume (/sessions)         恢复或切换会话（CLI: crossnode sessions|resume）</Text>
                <Text>  /projects (/project /proj)  管理与注册项目目录（CLI: crossnode projects）</Text>
                <Text>  /agents (/members)          扫描发现、注册与测试 Agent 成员（CLI: crossnode agents）</Text>
                <Text>  /model (/effort)            调整当前会话模型与思考力度（Shift+Tab 快切）</Text>
                <Text>  /swarm [任务]               打开蜂群面板或发送任务（@ 指定成员）</Text>
                <Text>  /context (/usage) · /diff   查看上下文用量或会话改动</Text>
                <Text>  /plan · /goal · /compact    规划、持续目标、压缩（按成员能力提供）</Text>
                <Text>  /tasks                     展开/收起当前会话任务清单（Ctrl+Shift+T）</Text>
                <Text>  /side · /plugins · /archive  旁路提问 / 插件市场 / 已归档会话</Text>
                <Text>  /nodes (/ssh)               管理本地与 SSH 远程节点（CLI: crossnode nodes）</Text>
                <Text>  /bg (/ps) · Ctrl+G/O        全局后台任务监管与跳转返回</Text>
                <Text>  /quota · /memory · /home    额度面板(Ctrl+D) / 记忆搜索(Ctrl+M) / 返回首页</Text>
              </Box>
              <Box flexDirection="column">
                <Text bold={true} color={THEME.cyan}>对话与安全快捷键</Text>
                <Text>  首页直接输入回车            暂存草稿并弹窗选择主 Agent 后发送（Esc 取消保留原稿）</Text>
                <Text>  Ctrl+P / Ctrl+T             展开上下文 / 展开工具与 Diff</Text>
                <Text>  Ctrl+Y / Ctrl+N             批准 / 拒绝待确认工具审批（Esc 关闭任意浮层）</Text>
                <Text>  Alt+F / Ctrl+Shift+E 全屏编辑 · Alt+E 外部编辑器 · Alt+K 删至行尾</Text>
                <Text>  Ctrl+V / Alt+V 粘贴文本、文件或图片 · 空框 Backspace 移除末项</Text>
                <Text>  /attach 路径 · /detach 编号 · /preview 编号</Text>
                <Text>  ↑↓ 会话输入历史 · Ctrl+R 搜索 · Ctrl+Z 撤销 · Ctrl+W 删词 · @ 路径补全</Text>
                <Text>  运行中 Enter 自动插话或排队 · Tab 下一轮 · Alt+↑ 编辑末条插话</Text>
                <Text>  ↑(空框) / Esc×2 / Ctrl+C×2  编辑末条插话 / 取消回复 / 退出（后台任务继续运行）</Text>
              </Box>
            </Box>
          );
        })() : null}
      </Box>
    </Box>
  );
}
