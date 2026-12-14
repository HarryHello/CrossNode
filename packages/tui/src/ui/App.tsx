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
import type { PrimaryView, TuiStore } from '../core/types.js';
import { ChatView } from './ChatView.js';
import { LaunchpadView } from './LaunchpadView.js';
import { Overlays } from './Overlays.js';
import { SwarmViews } from './SwarmViews.js';
import { THEME, VIEW_TABS, fitWidth, statusDot, statusToneColor } from './theme.js';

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
  const [draftsByConversation, setDraftsByConversation] = useState<Record<string, string>>({});
  const lastCtrlCRef = useRef(0);

  const draftKey = state.activeConversationId ?? '__default__';
  const activeDraft = draftsByConversation[draftKey] ?? '';
  const setActiveDraft = useCallback(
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
  const activeNode = useMemo(
    () => state.nodes.find(n => n.id === activeProject?.nodeId) ?? null,
    [state.nodes, activeProject],
  );

  const terminalTitle = useMemo(() => {
    if (state.view === 'launchpad') return 'CrossNode · Launchpad';
    const parts = ['CrossNode'];
    if (activeProject) parts.push(activeProject.name);
    if (activeConv?.title) parts.push(activeConv.title);
    return parts.join(' · ');
  }, [state.view, activeProject, activeConv]);

  useTerminalTitle(terminalTitle);

  useCopyOnSelect(text => {
    store.actions.showToast(`已复制 ${text.length} 字符`, 'info');
  });

  // Auto-dismiss transient toasts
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

  const switchViewFromGlobal = useCallback(
    (view: PrimaryView) => {
      if (state.overlay !== null) store.actions.setOverlay(null);
      store.actions.setView(view);
    },
    [state.overlay, store.actions],
  );

  useInput(
    (input, key, event) => {
      // Global Ctrl+C x2 exit (when ChatView did not clear a non-empty draft)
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
            ? ' (后台任务将在无头守护进程继续运行)'
            : '';
        store.actions.showToast(`再按一次 Ctrl+C 退出${suffix}`, 'warn');
        return;
      }

      if (key.ctrl && !key.meta) {
        if (input === 'k') {
          store.actions.setOverlay(state.overlay === 'command_palette' ? null : 'command_palette');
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
        if (input === 'b') {
          store.actions.toggleRightRail();
          return;
        }
        if (input === 'o') {
          if (state.overlay !== null) store.actions.setOverlay(null);
          void store.actions.returnToPreviousLocation();
          return;
        }
      }

      // Alt+1..4 or F1..F4 direct view switching
      if (key.meta && ['1', '2', '3', '4'].includes(input)) {
        const target = VIEW_TABS[Number(input) - 1];
        if (target) switchViewFromGlobal(target.view);
        return;
      }
      const fnName = event.keypress.name;
      if (fnName === 'f1' || fnName === 'f2' || fnName === 'f3' || fnName === 'f4') {
        const idx = Number(fnName.slice(1)) - 1;
        const target = VIEW_TABS[idx];
        if (target) switchViewFromGlobal(target.view);
      }
    },
    { isActive: true },
  );

  const pendingAttentionCount =
    state.pendingQuestions.length +
    state.pendingApprovals.length +
    state.backgroundRuns.reduce((sum, r) => sum + (r.attentionCount ?? 0), 0);

  const pulseSnapshot = state.swarmSnapshot;
  const workingCount = pulseSnapshot
    ? pulseSnapshot.members.filter(m => m.state === 'working').length
    : 0;
  const waitingCount = pulseSnapshot
    ? pulseSnapshot.members.filter(m => m.state === 'waiting' || m.state === 'queued').length
    : 0;
  const failedCount = pulseSnapshot
    ? pulseSnapshot.members.filter(m => m.state === 'failed' || Boolean(m.lastError)).length
    : 0;

  const connLabel =
    state.connectionPhase === 'connected'
      ? state.daemonStatus?.headless
        ? 'headless'
        : 'desktop'
      : state.connectionPhase;

  const compactTop = columns < 100;
  const leftPulseText = compactTop
    ? `${activeProject?.name ?? 'Launchpad'}${activeConv ? ` · ${activeConv.model ?? activeConv.provider ?? 'chat'}` : ''}`
    : `${activeProject?.name ?? 'Launchpad'} [${activeNode?.name ?? 'local'}] · ${
        activeConv
          ? `${activeConv.title || activeConv.id} · ${activeConv.provider ?? 'agent'}/${activeConv.model ?? 'default'}${activeConv.reasoningEffort ? `·${activeConv.reasoningEffort}` : ''}`
          : 'no session'
      }`;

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
        {/* Layer 1: Top Pulse Strip (1 line) */}
        <Box flexDirection="row" justifyContent="space-between" paddingX={1}>
          <Box flexDirection="row" gap={1}>
            <Text bold={true} color={THEME.accent}>
              ⚡ CrossNode
            </Text>
            <Text>{fitWidth(leftPulseText, Math.max(14, columns - (compactTop ? 34 : 58)))}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            {pulseSnapshot ? (
              <Text color={failedCount > 0 ? THEME.coral : workingCount > 0 ? THEME.emerald : THEME.amber}>
                {compactTop
                  ? `⚡${workingCount}W/${waitingCount}Q/${failedCount}F`
                  : `Swarm: ${workingCount} working · ${waitingCount} waiting · ${failedCount} failed`}
              </Text>
            ) : activeConv ? (
              <Text color={statusToneColor(activeConv.isRunning ? 'running' : activeConv.status)}>
                {statusDot(activeConv.isRunning ? 'running' : activeConv.status)}{' '}
                {activeConv.isRunning ? 'running' : activeConv.status}
              </Text>
            ) : null}
            {pendingAttentionCount > 0 ? (
              <Text bold={true} color={THEME.amber}>
                [!{pendingAttentionCount}]
              </Text>
            ) : null}
            <Text color={state.backgroundRuns.length > 0 ? THEME.cyan : THEME.muted}>
              [Bg {state.backgroundRuns.length}]
            </Text>
            <Text color={statusToneColor(state.connectionPhase)}>
              {statusDot(state.connectionPhase)} {connLabel}
            </Text>
          </Box>
        </Box>

        {/* Layer 2 Navigation Strip */}
        <Box flexDirection="row" justifyContent="space-between" paddingX={1}>
          <Box flexDirection="row" gap={2}>
            <Text bold={state.view === 'launchpad'} color={state.view === 'launchpad' ? THEME.accent : THEME.muted}>
              [0] Launchpad
            </Text>
            {VIEW_TABS.map(tab => {
              const active = state.view === tab.view;
              return (
                <Text key={tab.view} bold={active} color={active ? THEME.accent : THEME.muted}>
                  [{tab.key}] {tab.label}
                </Text>
              );
            })}
          </Box>
          {!compactTop ? (
            <Text dim={true}>^K Switch · ^G Bg · ^D Quota · ^M Memory · ? Help</Text>
          ) : null}
        </Box>

        {/* Connection error or transient Toast */}
        {state.connectionError ? (
          <Box paddingX={1}>
            <Text bold={true} color={THEME.coral}>
              ✕ Connection error: {fitWidth(state.connectionError, Math.max(20, columns - 22))}
            </Text>
          </Box>
        ) : null}
        {state.toast ? (
          <Box paddingX={1}>
            <Text bold={true} color={toastColor}>
              {fitWidth(`● ${state.toast.text}`, Math.max(20, columns - 4))}
            </Text>
          </Box>
        ) : null}

        {/* Main Body or Modal Overlay */}
        {overlayActive ? (
          <Overlays
            state={state}
            actions={store.actions}
            columns={columns}
            rows={Math.max(10, rows - 3)}
            modelPickerTargetMember={modelPickerTargetMember}
            onOpenModelPicker={handleOpenModelPicker}
            onExitRequested={onExit}
          />
        ) : state.view === 'launchpad' ? (
          <LaunchpadView
            state={state}
            actions={store.actions}
            columns={columns}
            rows={Math.max(10, rows - 3)}
            isActive={!overlayActive}
          />
        ) : state.view === 'chat' ? (
          <ChatView
            state={state}
            actions={store.actions}
            columns={columns}
            rows={Math.max(10, rows - 3)}
            isActive={!overlayActive}
            draft={activeDraft}
            setDraft={setActiveDraft}
            onOpenModelPicker={handleOpenModelPicker}
            onExitRequested={onExit}
          />
        ) : (
          <SwarmViews
            state={state}
            actions={store.actions}
            columns={columns}
            rows={Math.max(10, rows - 3)}
            isActive={!overlayActive}
            onOpenModelPicker={handleOpenModelPicker}
          />
        )}
      </Box>
    </AlternateScreen>
  );
}
