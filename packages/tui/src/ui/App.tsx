import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlternateScreen,
  Box,
  Text,
  useCopyOnSelect,
  useInput,
  useTerminalSize,
  useTerminalTitle,
} from '../ui-engine.js';
import type { TuiStore } from '../core/types.js';
import { ChatView } from './ChatView.js';
import { LaunchpadView } from './LaunchpadView.js';
import { Overlays } from './Overlays.js';
import type { SlashCommandItem } from './PromptBox.js';
import { SwarmViews } from './SwarmViews.js';
import { THEME, fitWidth } from './theme.js';

export function App({
  store,
  onExit,
}: {
  store: TuiStore;
  onExit: () => void;
}): React.JSX.Element {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { columns, rows } = useTerminalSize();
  const [modelPickerTargetMember, setModelPickerTargetMember] = useState<string | null>(null);
  const [homeDraft, setHomeDraft] = useState('');
  const [draftsByConversation, setDraftsByConversation] = useState<Record<string, string>>({});
  const [editingInterjectionByConv, setEditingInterjectionByConv] = useState<Record<string, string>>(
    {},
  );
  const lastCtrlCRef = useRef(0);

  const draftKey = state.activeConversationId ?? '__default__';
  const activeChatDraft = draftsByConversation[draftKey] ?? '';
  const activeEditingInterjectionId = editingInterjectionByConv[draftKey] ?? null;
  const setActiveEditingInterjectionId = useCallback(
    (id: string | null) => {
      setEditingInterjectionByConv(prev => {
        if ((prev[draftKey] ?? null) === id) return prev;
        if (!id) {
          const copy = { ...prev };
          delete copy[draftKey];
          return copy;
        }
        return { ...prev, [draftKey]: id };
      });
    },
    [draftKey],
  );
  const setActiveChatDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftsByConversation(prev => {
        const cur = prev[draftKey] ?? '';
        const value = typeof next === 'function' ? next(cur) : next;
        if (value === cur) return prev;
        if (!value) {
          const copy = { ...prev };
          delete copy[draftKey];
          return copy;
        }
        return { ...prev, [draftKey]: value };
      });
    },
    [draftKey],
  );

  const activeProject = useMemo(
    () => state.projects.find(p => p.id === state.activeProjectId) ?? null,
    [state.projects, state.activeProjectId],
  );
  const activeConv = useMemo(
    () => state.conversations.find(c => c.id === state.activeConversationId) ?? null,
    [state.conversations, state.activeConversationId],
  );

  const terminalTitle = useMemo(() => {
    if (state.view === 'launchpad') return 'CrossNode';
    const parts = ['CrossNode'];
    if (activeProject) parts.push(activeProject.name);
    if (activeConv?.title) parts.push(activeConv.title);
    return parts.join(' · ');
  }, [state.view, activeProject, activeConv]);

  useTerminalTitle(terminalTitle);

  useCopyOnSelect(text => {
    store.actions.showToast(`已复制 ${text.length} 字符`, 'info');
  });

  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => {
      store.actions.clearToast();
    }, 3500);
    return () => clearTimeout(timer);
  }, [state.toast, store.actions]);

  const handleOpenModelPicker = useCallback(
    (memberName?: string) => {
      setModelPickerTargetMember(memberName ?? null);
      store.actions.setOverlay('model_picker');
    },
    [store.actions],
  );

  const toggleSwarmView = useCallback(() => {
    if (state.overlay !== null) store.actions.setOverlay(null);
    if (
      state.view === 'swarm_overview' ||
      state.view === 'swarm_board' ||
      state.view === 'swarm_inspector'
    ) {
      store.actions.setView(state.activeConversationId ? 'chat' : 'launchpad');
    } else {
      if (!state.activeSwarmId && state.swarms[0]) {
        void store.actions.refreshSwarm(state.swarms[0].id);
      }
      store.actions.setView('swarm_overview');
    }
  }, [state.overlay, state.view, state.activeConversationId, state.activeSwarmId, state.swarms, store.actions]);

  const exitSwarmToPrevious = useCallback(() => {
    store.actions.setView(state.activeConversationId ? 'chat' : 'launchpad');
  }, [state.activeConversationId, store.actions]);

  const commands = useMemo<ReadonlyArray<SlashCommandItem>>(
    () => [
      {
        cmd: '/new',
        desc: '新建对话',
        run: () => {
          store.actions.setOverlay(null);
          void store.actions.createConversation();
        },
      },
      {
        cmd: '/resume',
        desc: '切换会话与项目',
        run: () => store.actions.setOverlay('session_picker'),
      },
      {
        cmd: '/model',
        desc: '切换模型与思考力度',
        run: () => handleOpenModelPicker(undefined),
      },
      {
        cmd: '/agent',
        desc: '切换 Agent 内核/档案',
        run: () => store.actions.setOverlay('agent_picker'),
      },
      {
        cmd: '/swarm',
        desc: '打开 Swarm 蜂群面板 (Ctrl+S)',
        run: () => {
          store.actions.setOverlay(null);
          if (!state.activeSwarmId && state.swarms[0]) {
            void store.actions.refreshSwarm(state.swarms[0].id);
          }
          store.actions.setView('swarm_overview');
        },
      },
      {
        cmd: '/nodes',
        desc: '管理本地与 SSH 远程节点',
        run: () => store.actions.setOverlay('node_picker'),
      },
      {
        cmd: '/bg',
        desc: '全局后台任务监管 (Ctrl+G)',
        run: () => store.actions.setOverlay('background_supervisor'),
      },
      {
        cmd: '/quota',
        desc: '各厂商额度面板 (Ctrl+D)',
        run: () => {
          store.actions.setOverlay('quota_dashboard');
          void store.actions.refreshDashboard(false);
        },
      },
      {
        cmd: '/memory',
        desc: '搜索记忆与历史 (Ctrl+M)',
        run: () => store.actions.setOverlay('memory_history'),
      },
      {
        cmd: '/cancel',
        desc: '取消当前运行中的回复',
        run: () => {
          store.actions.setOverlay(null);
          void store.actions.cancelActiveTurn();
        },
      },
      {
        cmd: '/home',
        desc: '返回首页',
        run: () => {
          store.actions.setOverlay(null);
          store.actions.setView('launchpad');
        },
      },
      {
        cmd: '/help',
        desc: '快捷键与命令速查',
        run: () => store.actions.setOverlay('help'),
      },
      {
        cmd: '/quit',
        desc: '退出 TUI',
        run: onExit,
      },
    ],
    [store.actions, handleOpenModelPicker, state.activeSwarmId, state.swarms, onExit],
  );

  useInput(
    (input, key) => {
      if (key.ctrl && input === 'c') {
        const now = Date.now();
        if (now - lastCtrlCRef.current <= 2000) {
          onExit();
          return;
        }
        lastCtrlCRef.current = now;
        const exitSummary = store.getExitSummary();
        const suffix =
          exitSummary.headless && exitSummary.hasActiveWork
            ? ' (后台任务将在守护进程继续运行)'
            : '';
        store.actions.showToast(`再按一次 Ctrl+C 退出${suffix}`, 'warn');
        return;
      }

      if (key.shift && key.tab && state.overlay === null) {
        void store.actions.cycleReasoningEffort();
        return;
      }

      if (key.ctrl && !key.meta) {
        if (input === 'k') {
          store.actions.setOverlay(state.overlay === 'command_palette' ? null : 'command_palette');
          return;
        }
        if (input === 's') {
          toggleSwarmView();
          return;
        }
        if (input === 'g') {
          store.actions.setOverlay(
            state.overlay === 'background_supervisor' ? null : 'background_supervisor',
          );
          return;
        }
        if (input === 'd') {
          const next = state.overlay === 'quota_dashboard' ? null : 'quota_dashboard';
          store.actions.setOverlay(next);
          if (next === 'quota_dashboard') void store.actions.refreshDashboard(false);
          return;
        }
        if (input === 'm') {
          store.actions.setOverlay(state.overlay === 'memory_history' ? null : 'memory_history');
          return;
        }
        if (input === 'o') {
          if (state.overlay !== null) store.actions.setOverlay(null);
          void store.actions.returnToPreviousLocation();
        }
      }
    },
    { isActive: true },
  );

  const toastColor =
    state.toast?.tone === 'error'
      ? THEME.coral
      : state.toast?.tone === 'warn'
        ? THEME.amber
        : state.toast?.tone === 'success'
          ? THEME.emerald
          : THEME.cyan;

  const overlayActive = state.overlay !== null;

  return (
    <AlternateScreen mouseTracking={true}>
      <Box flexDirection="column" height={rows} width={columns}>
        {overlayActive ? (
          <Overlays
            state={state}
            actions={store.actions}
            commands={commands}
            columns={columns}
            rows={rows}
            modelPickerTargetMember={modelPickerTargetMember}
          />
        ) : state.view === 'launchpad' ? (
          <LaunchpadView
            state={state}
            actions={store.actions}
            commands={commands}
            draft={homeDraft}
            setDraft={setHomeDraft}
            columns={columns}
            rows={rows}
            isActive={!overlayActive}
            onOpenModelPicker={handleOpenModelPicker}
            onStartFailed={submittedText => {
              const nextState = store.getState();
              if (nextState.view === 'chat' && nextState.activeConversationId) {
                const targetId = nextState.activeConversationId;
                setDraftsByConversation(prev => (prev[targetId] ? prev : { ...prev, [targetId]: submittedText }));
                setHomeDraft(prev => (prev === submittedText ? '' : prev));
              }
            }}
          />
        ) : state.view === 'chat' ? (
          <ChatView
            state={state}
            actions={store.actions}
            commands={commands}
            draft={activeChatDraft}
            setDraft={setActiveChatDraft}
            editingInterjectionId={activeEditingInterjectionId}
            setEditingInterjectionId={setActiveEditingInterjectionId}
            columns={columns}
            rows={rows}
            isActive={!overlayActive}
          />
        ) : (
          <SwarmViews
            state={state}
            actions={store.actions}
            columns={columns}
            rows={rows}
            isActive={!overlayActive}
            onOpenModelPicker={handleOpenModelPicker}
            onExitSwarm={exitSwarmToPrevious}
          />
        )}

        {state.connectionError ? (
          <Box paddingX={2}>
            <Text bold={true} color={THEME.coral}>
              ✕ {fitWidth(state.connectionError, Math.max(20, columns - 6))}
            </Text>
          </Box>
        ) : state.toast ? (
          <Box paddingX={2} justifyContent="center">
            <Text color={toastColor}>
              {fitWidth(`● ${state.toast.text}`, Math.max(20, columns - 6))}
            </Text>
          </Box>
        ) : null}
      </Box>
    </AlternateScreen>
  );
}
