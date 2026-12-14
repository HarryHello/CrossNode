import React, { useMemo, useState } from 'react';
import { Box, ScrollBox, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState } from '../core/types.js';
import {
  THEME,
  VIEW_TABS,
  clampIndex,
  fitWidth,
  formatClock,
  padWidth,
  statusDot,
  statusToneColor,
} from './theme.js';

type LaunchpadPane = 'projects' | 'conversations';

export interface LaunchpadViewProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
}

export function LaunchpadView({
  state,
  actions,
  columns,
  rows,
  isActive,
}: LaunchpadViewProps): React.JSX.Element {
  const [pane, setPane] = useState<LaunchpadPane>('projects');
  const [convIndex, setConvIndex] = useState(0);

  const selectedProjectIndex = useMemo(() => {
    if (state.projects.length === 0) return 0;
    const idx = state.projects.findIndex(p => p.id === state.activeProjectId);
    if (idx >= 0) return idx;
    const cwdIdx = state.projects.findIndex(
      p => state.cwd === p.root || state.cwd.startsWith(p.root + '/'),
    );
    return cwdIdx >= 0 ? cwdIdx : 0;
  }, [state.projects, state.activeProjectId, state.cwd]);

  const cwdMatchedProjectId = useMemo(() => {
    const match = state.projects.find(
      p => state.cwd === p.root || state.cwd.startsWith(p.root + '/'),
    );
    return match?.id ?? null;
  }, [state.projects, state.cwd]);

  const safeConvIndex = clampIndex(convIndex, state.conversations.length);
  const splitMode = columns >= 96;
  const listHeight = Math.max(6, rows - 13);

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted || key.ctrl || key.meta) return;
      if (input === '?') {
        actions.setOverlay('help');
        return;
      }
      if (key.tab || key.leftArrow || key.rightArrow) {
        setPane(prev => (prev === 'projects' ? 'conversations' : 'projects'));
        return;
      }
      if (input === 'n') {
        void actions.createConversation();
        return;
      }
      if (input === 'r') {
        void actions.registerCwdProject();
        return;
      }
      if (input >= '1' && input <= '4') {
        const target = VIEW_TABS[Number(input) - 1];
        if (target) actions.setView(target.view);
        return;
      }

      if (pane === 'projects') {
        if (key.upArrow || input === 'k') {
          if (state.projects.length === 0) return;
          const nextIdx = (selectedProjectIndex - 1 + state.projects.length) % state.projects.length;
          const target = state.projects[nextIdx];
          if (target) void actions.selectProject(target.id);
          return;
        }
        if (key.downArrow || input === 'j') {
          if (state.projects.length === 0) return;
          const nextIdx = (selectedProjectIndex + 1) % state.projects.length;
          const target = state.projects[nextIdx];
          if (target) void actions.selectProject(target.id);
          return;
        }
        if (key.return) {
          const proj = state.projects[selectedProjectIndex];
          if (proj) {
            void actions.selectProject(proj.id, { openLatestConversation: true });
          } else {
            void actions.registerCwdProject();
          }
          return;
        }
      } else {
        if (key.upArrow || input === 'k') {
          if (state.conversations.length === 0) return;
          setConvIndex(prev => (prev - 1 + state.conversations.length) % state.conversations.length);
          return;
        }
        if (key.downArrow || input === 'j') {
          if (state.conversations.length === 0) return;
          setConvIndex(prev => (prev + 1) % state.conversations.length);
          return;
        }
        if (key.return) {
          const conv = state.conversations[safeConvIndex];
          if (conv) {
            void actions.selectConversation(conv.id, { targetView: 'chat' });
          }
        }
      }
    },
    { isActive },
  );

  const daemonSummary = state.daemonStatus
    ? `${state.daemonStatus.headless ? 'headless' : 'desktop'} · pid ${state.daemonStatus.pid ?? '?'} · ${state.daemonStatus.origin}`
    : state.connectionPhase;

  const projectColWidth = splitMode ? Math.max(30, Math.floor((columns - 6) * 0.44)) : Math.max(24, columns - 4);
  const convColWidth = splitMode ? Math.max(32, columns - projectColWidth - 6) : Math.max(24, columns - 4);

  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1} gap={1}>
      <Box
        borderStyle="single"
        borderColor={THEME.border}
        paddingX={1}
        flexDirection="column"
      >
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold={true} color={THEME.accent}>
            CrossNode Launchpad
          </Text>
          <Text color={statusToneColor(state.connectionPhase)}>
            {statusDot(state.connectionPhase)} {fitWidth(daemonSummary, Math.max(20, columns - 30))}
          </Text>
        </Box>
        <Text dim={true}>
          {fitWidth(`CWD: ${state.cwd}`, Math.max(20, columns - 6))}
        </Text>
      </Box>

      <Box flexDirection={splitMode ? 'row' : 'column'} flexGrow={1} gap={1}>
        <Box
          borderStyle="single"
          borderColor={pane === 'projects' ? THEME.borderActive : THEME.border}
          width={splitMode ? projectColWidth : '100%'}
          flexDirection="column"
          paddingX={1}
        >
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={pane === 'projects' ? THEME.accent : undefined}>
              Projects ({state.projects.length})
            </Text>
            <Text dim={true}>r register cwd</Text>
          </Box>
          <ScrollBox flexDirection="column" flexGrow={1} height={splitMode ? listHeight : Math.max(4, Math.floor(listHeight / 2))}>
            {state.projects.length === 0 ? (
              <Text dim={true}>No projects yet. Press [r] to register current directory.</Text>
            ) : (
              state.projects.map((proj, idx) => {
                const selected = idx === selectedProjectIndex;
                const isCwd = proj.id === cwdMatchedProjectId;
                const prefix = selected ? '▸ ' : '  ';
                const badge = isCwd ? ' [CWD]' : '';
                const maxLine = Math.max(12, projectColWidth - 6);
                return (
                  <Box key={proj.id} flexDirection="column">
                    <Text
                      bold={selected}
                      color={selected ? THEME.accent : isCwd ? THEME.emerald : undefined}
                    >
                      {fitWidth(`${prefix}${proj.name}${badge}`, maxLine)}
                    </Text>
                    <Text dim={true}>
                      {fitWidth(`  ${proj.root}`, maxLine)}
                    </Text>
                  </Box>
                );
              })
            )}
          </ScrollBox>
        </Box>

        <Box
          borderStyle="single"
          borderColor={pane === 'conversations' ? THEME.borderActive : THEME.border}
          width={splitMode ? convColWidth : '100%'}
          flexDirection="column"
          paddingX={1}
          flexGrow={1}
        >
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={pane === 'conversations' ? THEME.accent : undefined}>
              Recent Conversations ({state.conversations.length})
            </Text>
            <Text dim={true}>n new chat · Enter open</Text>
          </Box>
          <ScrollBox flexDirection="column" flexGrow={1} height={splitMode ? listHeight : Math.max(4, Math.floor(listHeight / 2))}>
            {state.conversations.length === 0 ? (
              <Text dim={true}>No conversations in this project. Press [n] to start one.</Text>
            ) : (
              state.conversations.map((conv, idx) => {
                const selected = pane === 'conversations' && idx === safeConvIndex;
                const dot = statusDot(conv.isRunning ? 'running' : conv.status);
                const tone = statusToneColor(conv.isRunning ? 'running' : conv.status);
                const badges: string[] = [];
                if (conv.hasSwarm) badges.push('⚡Swarm');
                if ((conv.pendingQuestionsCount ?? 0) > 0) badges.push(`?${conv.pendingQuestionsCount}`);
                if ((conv.pendingApprovalsCount ?? 0) > 0) badges.push(`!${conv.pendingApprovalsCount}`);
                const titleBudget = Math.max(12, convColWidth - 20);
                const titleStr = padWidth(conv.title || conv.id, titleBudget);
                return (
                  <Box key={conv.id} flexDirection="row" gap={1}>
                    <Text color={tone}>{dot}</Text>
                    <Text bold={selected} color={selected ? THEME.accent : undefined}>
                      {selected ? '▸ ' : '  '}
                      {titleStr}
                    </Text>
                    {badges.length > 0 ? (
                      <Text color={THEME.amber}>{badges.join(' ')}</Text>
                    ) : null}
                    <Text dim={true}>{formatClock(conv.updatedAt)}</Text>
                  </Box>
                );
              })
            )}
          </ScrollBox>
        </Box>
      </Box>

      {state.backgroundRuns.length > 0 ? (
        <Box borderStyle="single" borderColor={THEME.border} paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={THEME.amber}>
              Active Background Runs ({state.backgroundRuns.length})
            </Text>
            <Text dim={true}>Ctrl+G open supervisor</Text>
          </Box>
          {state.backgroundRuns.slice(0, 3).map(run => (
            <Box key={run.id} flexDirection="row" gap={1}>
              <Text color={statusToneColor(run.status)}>{statusDot(run.status)}</Text>
              <Text>
                {fitWidth(
                  `[${run.kind}] ${run.projectName} · ${run.title}${run.summary ? ` — ${run.summary}` : ''}`,
                  Math.max(20, columns - 10),
                )}
              </Text>
            </Box>
          ))}
        </Box>
      ) : null}

      <Box flexDirection="row" justifyContent="space-between">
        <Text dim={true}>
          {fitWidth(
            'Tab/←→ pane · j/k move · Enter open · n new · r register cwd · 1-4 views · ^K switch · ? help',
            Math.max(20, columns - 4),
          )}
        </Text>
      </Box>
    </Box>
  );
}
