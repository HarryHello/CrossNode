import React, { useMemo, useState } from 'react';
import { Ansi, Box, ScrollBox, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState, TuiSwarmMember } from '../core/types.js';
import { renderDiffAnsi, renderMarkdownAnsi } from './markdown.js';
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

export interface SwarmViewsProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
  onOpenModelPicker: (memberName?: string) => void;
}

export function SwarmViews({
  state,
  actions,
  columns,
  rows,
  isActive,
  onOpenModelPicker,
}: SwarmViewsProps): React.JSX.Element {
  const [swarmSelectIdx, setSwarmSelectIdx] = useState(0);
  const [memberIdx, setMemberIdx] = useState(0);
  const [boardIdx, setBoardIdx] = useState(0);
  const [expandedBoardSeq, setExpandedBoardSeq] = useState<number | null>(null);
  const [boardSenderFilter, setBoardSenderFilter] = useState<string | null>(null);
  const [evidenceExpanded, setEvidenceExpanded] = useState(true);

  // Lightweight member chat prompt
  const [chatTargetMember, setChatTargetMember] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState('');

  // Inline kill & land confirmation state
  const [killConfirmMember, setKillConfirmMember] = useState<string | null>(null);
  const [landPending, setLandPending] = useState<{ members: string[]; planText: string } | null>(null);

  const snapshot = state.swarmSnapshot;
  const members: TuiSwarmMember[] = useMemo(() => snapshot?.members ?? [], [snapshot?.members]);
  const safeMemberIdx = clampIndex(memberIdx, members.length);
  const selectedMember = members[safeMemberIdx] ?? null;

  const filteredBoard = useMemo(() => {
    const msgs = state.boardMessages.length > 0 ? state.boardMessages : (snapshot?.recentMessages ?? []);
    if (!boardSenderFilter) return msgs;
    return msgs.filter(m => m.sender === boardSenderFilter);
  }, [state.boardMessages, snapshot?.recentMessages, boardSenderFilter]);

  const boardSenders = useMemo(() => {
    const msgs = state.boardMessages.length > 0 ? state.boardMessages : (snapshot?.recentMessages ?? []);
    const seen = new Set<string>();
    for (const m of msgs) seen.add(m.sender);
    return Array.from(seen);
  }, [state.boardMessages, snapshot?.recentMessages]);

  const safeBoardIdx = clampIndex(boardIdx, filteredBoard.length);
  const activeInspectorMember = useMemo(() => {
    if (state.inspectorMemberName) {
      return members.find(m => m.name === state.inspectorMemberName) ?? selectedMember;
    }
    return selectedMember;
  }, [members, state.inspectorMemberName, selectedMember]);

  const inspectorMemberIdx = useMemo(() => {
    if (!activeInspectorMember) return 0;
    const idx = members.findIndex(m => m.name === activeInspectorMember.name);
    return idx >= 0 ? idx : 0;
  }, [members, activeInspectorMember]);

  const modalSubActive = Boolean(chatTargetMember || killConfirmMember || landPending);

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) {
        if (chatTargetMember && input) {
          const normalized = input.replace(/\r\n?/g, ' ');
          setChatDraft(prev => prev + normalized);
        }
        return;
      }
      if (key.ctrl || key.meta) return;

      // 1. Lightweight member chat modal
      if (chatTargetMember) {
        if (key.escape) {
          setChatTargetMember(null);
          setChatDraft('');
          return;
        }
        if (key.return) {
          const trimmed = chatDraft.trim();
          const target = chatTargetMember;
          setChatTargetMember(null);
          setChatDraft('');
          if (trimmed) void actions.sendSwarmMemberMessage(target, trimmed);
          return;
        }
        if (key.backspace || key.delete) {
          setChatDraft(prev => {
            const chars = Array.from(prev);
            chars.pop();
            return chars.join('');
          });
          return;
        }
        if (input && !key.ctrl && !key.meta) {
          setChatDraft(prev => prev + input);
        }
        return;
      }

      // 2. Kill confirm modal
      if (killConfirmMember) {
        if (input === 'y' || input === 'Y' || key.return) {
          const target = killConfirmMember;
          setKillConfirmMember(null);
          void actions.killSwarmMember(target);
          return;
        }
        if (key.escape || input === 'n' || input === 'N') {
          setKillConfirmMember(null);
        }
        return;
      }

      // 3. Land execute confirm modal
      if (landPending) {
        if (input === 'y' || input === 'Y' || key.return) {
          const targets = landPending.members;
          setLandPending(null);
          void actions
            .runSwarmLandExecute(targets)
            .then(summary => {
              if (summary) actions.showToast(fitWidth(`Landed: ${summary}`, 64), 'success');
            })
            .catch(err => {
              const msg = err instanceof Error ? err.message : String(err);
              actions.showToast(fitWidth(`Land failed: ${msg}`, 64), 'error');
            });
          return;
        }
        if (key.escape || input === 'n' || input === 'N') {
          setLandPending(null);
        }
        return;
      }

      // Global non-input view keys
      if (input === '?') {
        actions.setOverlay('help');
        return;
      }
      if (input >= '1' && input <= '4') {
        const target = VIEW_TABS[Number(input) - 1];
        if (target) actions.setView(target.view);
        return;
      }

      // Empty state swarm picker
      if (!snapshot) {
        if (state.swarms.length > 0) {
          if (key.upArrow || input === 'k') {
            setSwarmSelectIdx(prev => (prev - 1 + state.swarms.length) % state.swarms.length);
            return;
          }
          if (key.downArrow || input === 'j') {
            setSwarmSelectIdx(prev => (prev + 1) % state.swarms.length);
            return;
          }
          if (key.return) {
            const chosen = state.swarms[clampIndex(swarmSelectIdx, state.swarms.length)];
            if (chosen) void actions.refreshSwarm(chosen.id);
            return;
          }
        }
        if (input === 'r') void actions.refreshSwarm();
        return;
      }

      // [2] Swarm Overview & Roster
      if (state.view === 'swarm_overview') {
        if (key.upArrow || input === 'k') {
          if (members.length > 0) setMemberIdx(prev => (prev - 1 + members.length) % members.length);
          return;
        }
        if (key.downArrow || input === 'j') {
          if (members.length > 0) setMemberIdx(prev => (prev + 1) % members.length);
          return;
        }
        if (input === 'r') {
          void actions.refreshSwarm();
          return;
        }
        if (!selectedMember) return;
        if (key.return) {
          void actions.selectInspectorMember(selectedMember.name);
          actions.setView('swarm_inspector');
          return;
        }
        if (input === 'c') {
          setChatTargetMember(selectedMember.name);
          setChatDraft('');
          return;
        }
        if (input === 'm') {
          onOpenModelPicker(selectedMember.name);
          return;
        }
        if (input === 'x') {
          void actions.cancelSwarmMember(selectedMember.name);
          return;
        }
        if (input === 'K') {
          setKillConfirmMember(selectedMember.name);
          return;
        }
        if (input === 'L') {
          const targets = [selectedMember.name];
          void actions
            .runSwarmLandPlan(targets)
            .then(planText => {
              setLandPending({ members: targets, planText: planText || 'Ready to land changes.' });
            })
            .catch(err => {
              const msg = err instanceof Error ? err.message : String(err);
              actions.showToast(fitWidth(`Land plan failed: ${msg}`, 64), 'error');
            });
        }
        return;
      }

      // [3] Swarm Board
      if (state.view === 'swarm_board') {
        if (key.upArrow || input === 'k') {
          if (filteredBoard.length > 0) {
            setBoardIdx(prev => (prev - 1 + filteredBoard.length) % filteredBoard.length);
          }
          return;
        }
        if (key.downArrow || input === 'j') {
          if (filteredBoard.length > 0) {
            setBoardIdx(prev => (prev + 1) % filteredBoard.length);
          }
          return;
        }
        if (input === 'e' || key.return) {
          const msg = filteredBoard[safeBoardIdx];
          if (msg) {
            setExpandedBoardSeq(prev => (prev === msg.seq ? null : msg.seq));
          }
          return;
        }
        if (input === 'f') {
          if (boardSenders.length === 0) return;
          const nextSender =
            boardSenderFilter === null
              ? boardSenders[0]!
              : (() => {
                  const idx = boardSenders.indexOf(boardSenderFilter);
                  return idx >= 0 && idx + 1 < boardSenders.length ? boardSenders[idx + 1]! : null;
                })();
          setBoardSenderFilter(nextSender);
          setBoardIdx(0);
          void actions.loadSwarmBoard(nextSender ? { sender: nextSender } : {});
          return;
        }
        if (input === 'r') {
          void actions.loadSwarmBoard(boardSenderFilter ? { sender: boardSenderFilter } : {});
        }
        return;
      }

      // [4] Live Inspector
      if (state.view === 'swarm_inspector') {
        if (key.upArrow || input === 'k' || key.leftArrow) {
          if (members.length > 0) {
            const nextIdx = (inspectorMemberIdx - 1 + members.length) % members.length;
            const next = members[nextIdx];
            if (next) {
              setMemberIdx(nextIdx);
              void actions.selectInspectorMember(next.name);
            }
          }
          return;
        }
        if (key.downArrow || input === 'j' || key.rightArrow) {
          if (members.length > 0) {
            const nextIdx = (inspectorMemberIdx + 1) % members.length;
            const next = members[nextIdx];
            if (next) {
              setMemberIdx(nextIdx);
              void actions.selectInspectorMember(next.name);
            }
          }
          return;
        }
        if (input === 'F') {
          actions.toggleInspectorFollowActive();
          return;
        }
        if (input === 'e') {
          setEvidenceExpanded(prev => !prev);
          return;
        }
        if (!activeInspectorMember) return;
        if (input === 'r') {
          void actions.inspectSwarmEvidence(activeInspectorMember.name);
          return;
        }
        if (input === 'c') {
          setChatTargetMember(activeInspectorMember.name);
          setChatDraft('');
          return;
        }
        if (input === 'm') {
          onOpenModelPicker(activeInspectorMember.name);
          return;
        }
        if (input === 'x') {
          void actions.cancelSwarmMember(activeInspectorMember.name);
        }
      }
    },
    { isActive },
  );

  const bodyWidth = Math.max(30, columns - 4);
  const splitInspector = columns >= 100;

  if (!snapshot) {
    return (
      <Box flexDirection="column" flexGrow={1} paddingX={1} gap={1}>
        <Box borderStyle="single" borderColor={THEME.border} paddingX={1} paddingY={1} flexDirection="column" gap={1}>
          <Text bold={true} color={THEME.plum}>
            No active Swarm loaded
          </Text>
          {state.swarms.length === 0 ? (
            <Text dim={true}>
              This project has no active Swarms yet. Press [1] to return to Chat or [^K] to switch sessions.
            </Text>
          ) : (
            <Box flexDirection="column">
              <Text dim={true}>Select a Swarm (↑/↓ · Enter to inspect):</Text>
              {state.swarms.map((sw, idx) => {
                const selected = idx === clampIndex(swarmSelectIdx, state.swarms.length);
                return (
                  <Text key={sw.id} bold={selected} color={selected ? THEME.accent : undefined}>
                    {fitWidth(
                      `${selected ? '▸ ' : '  '}${sw.title || sw.id} · ${sw.status} (${sw.workingCount}W/${sw.waitingCount}Q/${sw.failedCount}F)`,
                      bodyWidth,
                    )}
                  </Text>
                );
              })}
            </Box>
          )}
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1} gap={1}>
      {state.view === 'swarm_overview' ? (
        <Box flexDirection="column" flexGrow={1} gap={1}>
          <Box borderStyle="single" borderColor={THEME.plum} paddingX={1} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.plum}>
                ⚡ {fitWidth(snapshot.title || 'Swarm Overview', Math.max(16, bodyWidth - 28))}
              </Text>
              <Text color={statusToneColor(snapshot.status)}>
                {statusDot(snapshot.status)} {snapshot.status} · Epoch {snapshot.epoch ?? 0} · Wake{' '}
                {snapshot.wakeCount ?? 0}/{snapshot.wakeLimit ?? '∞'}
              </Text>
            </Box>
            {snapshot.goal ? (
              <Text dim={true}>{fitWidth(`Goal: ${snapshot.goal}`, bodyWidth)}</Text>
            ) : null}
          </Box>

          {snapshot.workstreams.length > 0 ? (
            <Box borderStyle="single" borderColor={THEME.border} paddingX={1} flexDirection="column">
              <Text bold={true} color={THEME.cyan}>
                Workstreams ({snapshot.workstreams.length})
              </Text>
              {snapshot.workstreams.slice(0, 5).map(ws => (
                <Box key={ws.id} flexDirection="row" gap={1}>
                  <Text color={statusToneColor(ws.status)}>{statusDot(ws.status)}</Text>
                  <Text>
                    {fitWidth(
                      `${ws.title}${ws.owner ? ` (@${ws.owner})` : ''}${ws.summary ? ` — ${ws.summary}` : ''}`,
                      Math.max(20, bodyWidth - 6),
                    )}
                  </Text>
                </Box>
              ))}
            </Box>
          ) : null}

          <Box borderStyle="single" borderColor={THEME.border} paddingX={1} flexDirection="column" flexGrow={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.accent}>
                Member Telemetry ({members.length})
              </Text>
              <Text dim={true}>Enter inspect · c msg · m model · x cancel · K kill · L land</Text>
            </Box>
            <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(6, rows - 16)}>
              {members.map((m, idx) => {
                const selected = idx === safeMemberIdx;
                const nameCol = padWidth(`${selected ? '▸ ' : '  '}@${m.name}`, 20);
                const roleCol = padWidth(m.role, 12);
                const modelCol = padWidth(`${m.provider}${m.model ? `/${m.model}` : ''}`, 24);
                const stateCol = padWidth(`${statusDot(m.state)} ${m.state}`, 14);
                const wakeCol = padWidth(`w:${m.wakeCount ?? 0}`, 6);
                const branchText = m.branch || m.checkoutId || '—';
                return (
                  <Box key={m.name} flexDirection="column">
                    <Box flexDirection="row" gap={1}>
                      <Text bold={selected} color={selected ? THEME.accent : undefined}>
                        {nameCol}
                      </Text>
                      <Text dim={true}>{roleCol}</Text>
                      <Text>{modelCol}</Text>
                      <Text color={statusToneColor(m.state)}>{stateCol}</Text>
                      {columns >= 100 ? (
                        <>
                          <Text dim={true}>{wakeCol}</Text>
                          <Text dim={true}>{fitWidth(branchText, Math.max(8, bodyWidth - 82))}</Text>
                        </>
                      ) : null}
                    </Box>
                    {m.lastError ? (
                      <Box paddingLeft={4}>
                        <Text bold={true} color={THEME.coral}>
                          ✕ {m.lastError.code ? `[${m.lastError.code}] ` : ''}
                          {fitWidth(m.lastError.message, Math.max(20, bodyWidth - 8))}
                        </Text>
                      </Box>
                    ) : null}
                  </Box>
                );
              })}
            </ScrollBox>
          </Box>
        </Box>
      ) : null}

      {state.view === 'swarm_board' ? (
        <Box borderStyle="single" borderColor={THEME.border} paddingX={1} flexDirection="column" flexGrow={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={THEME.accent}>
              Swarm Board ({filteredBoard.length}) · Filter: {boardSenderFilter ? `@${boardSenderFilter}` : 'All'}
            </Text>
            <Text dim={true}>f filter sender · e/Enter expand evidence · r reload</Text>
          </Box>
          <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 10)}>
            {filteredBoard.length === 0 ? (
              <Text dim={true}>No board messages match the current filter.</Text>
            ) : (
              filteredBoard.map((post, idx) => {
                const selected = idx === safeBoardIdx;
                const expanded = expandedBoardSeq === post.seq;
                const mentionsStr = post.mentions.length > 0 ? ` → ${post.mentions.map(m => `@${m}`).join(' ')}` : '';
                return (
                  <Box key={post.seq} flexDirection="column" marginBottom={expanded ? 1 : 0}>
                    <Box flexDirection="row" gap={1}>
                      <Text bold={selected} color={selected ? THEME.accent : THEME.cyan}>
                        {selected ? '▸' : ' '} #{post.seq} [{post.kind}] @{post.sender}
                      </Text>
                      {mentionsStr ? <Text color={THEME.plum}>{mentionsStr}</Text> : null}
                      <Text dim={true}>{formatClock(post.createdAt)}</Text>
                    </Box>
                    {expanded ? (
                      <Box paddingLeft={3} flexDirection="column">
                        <Ansi>{renderMarkdownAnsi(post.body, Math.max(20, bodyWidth - 6))}</Ansi>
                        {post.evidenceOpIds && post.evidenceOpIds.length > 0 ? (
                          <Text color={THEME.cyan}>
                            Evidence ops: {post.evidenceOpIds.join(', ')}
                          </Text>
                        ) : null}
                        {post.changedPaths && post.changedPaths.length > 0 ? (
                          <Text color={THEME.emerald}>
                            Changed: {post.changedPaths.join(', ')}
                          </Text>
                        ) : null}
                      </Box>
                    ) : (
                      <Box paddingLeft={3}>
                        <Text dim={true}>{fitWidth(post.body, Math.max(20, bodyWidth - 6))}</Text>
                      </Box>
                    )}
                  </Box>
                );
              })
            )}
          </ScrollBox>
        </Box>
      ) : null}

      {state.view === 'swarm_inspector' ? (
        <Box flexDirection={splitInspector ? 'row' : 'column'} flexGrow={1} gap={1}>
          {splitInspector ? (
            <Box borderStyle="single" borderColor={THEME.border} width={28} flexDirection="column" paddingX={1}>
              <Text bold={true} color={THEME.accent}>
                Members ({members.length})
              </Text>
              <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 10)}>
                {members.map((m, idx) => {
                  const selected = idx === inspectorMemberIdx;
                  return (
                    <Box key={m.name} flexDirection="column">
                      <Text bold={selected} color={selected ? THEME.accent : statusToneColor(m.state)}>
                        {fitWidth(`${selected ? '▸ ' : '  '}${statusDot(m.state)} @${m.name}`, 24)}
                      </Text>
                      {m.lastError ? (
                        <Text color={THEME.coral}>{fitWidth(`   ✕ ${m.lastError.code ?? 'ERR'}`, 24)}</Text>
                      ) : null}
                    </Box>
                  );
                })}
              </ScrollBox>
            </Box>
          ) : (
            <Box borderStyle="single" borderColor={THEME.border} paddingX={1} flexDirection="row" gap={1}>
              <Text bold={true} color={THEME.accent}>
                Member:
              </Text>
              {members.map((m, idx) => (
                <Text
                  key={m.name}
                  bold={idx === inspectorMemberIdx}
                  color={idx === inspectorMemberIdx ? THEME.accent : statusToneColor(m.state)}
                >
                  {idx === inspectorMemberIdx ? `[${m.name}]` : m.name}
                </Text>
              ))}
            </Box>
          )}

          <Box borderStyle="single" borderColor={THEME.border} flexGrow={1} flexDirection="column" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.plum}>
                {activeInspectorMember
                  ? `@${activeInspectorMember.name} · ${activeInspectorMember.provider}${activeInspectorMember.model ? `/${activeInspectorMember.model}` : ''}`
                  : 'Inspector'}
              </Text>
              <Text color={state.inspectorFollowActive ? THEME.emerald : THEME.muted}>
                Follow-Active: {state.inspectorFollowActive ? 'ON' : 'OFF'} (F)
              </Text>
            </Box>
            {activeInspectorMember?.lastError ? (
              <Text bold={true} color={THEME.coral}>
                ✕ {activeInspectorMember.lastError.code ? `[${activeInspectorMember.lastError.code}] ` : ''}
                {fitWidth(activeInspectorMember.lastError.message, Math.max(20, bodyWidth - (splitInspector ? 34 : 6)))}
              </Text>
            ) : null}
            <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 12)}>
              {state.inspectorLoading ? (
                <Text color={THEME.amber}>Loading inspector stream & evidence...</Text>
              ) : null}
              {state.inspectorLiveText ? (
                <Box flexDirection="column" marginBottom={1}>
                  <Text bold={true} color={THEME.cyan}>
                    Live Output
                  </Text>
                  <Ansi>
                    {renderMarkdownAnsi(
                      state.inspectorLiveText,
                      Math.max(20, bodyWidth - (splitInspector ? 34 : 6)),
                    )}
                  </Ansi>
                </Box>
              ) : null}
              {state.inspectorEvents.length > 0 ? (
                <Box flexDirection="column" marginBottom={1}>
                  <Text bold={true} color={THEME.amber}>
                    Events ({state.inspectorEvents.length})
                  </Text>
                  {state.inspectorEvents.slice(-10).map((ev, i) => (
                    <Text key={i} dim={true}>
                      {fitWidth(ev, Math.max(20, bodyWidth - (splitInspector ? 34 : 6)))}
                    </Text>
                  ))}
                </Box>
              ) : null}
              {state.inspectorEvidence.length > 0 ? (
                <Box flexDirection="column">
                  <Text bold={true} color={THEME.emerald}>
                    Evidence ({state.inspectorEvidence.length}) · e toggle details
                  </Text>
                  {state.inspectorEvidence.map(ev => (
                    <Box key={ev.opId} flexDirection="column" marginBottom={1}>
                      <Text bold={true}>
                        {statusDot(ev.status)} {ev.opId} {ev.kind ? `[${ev.kind}]` : ''} {ev.summary ?? ''}
                      </Text>
                      {evidenceExpanded ? (
                        <Box paddingLeft={2} flexDirection="column">
                          {ev.diff ? (
                            <Ansi>
                              {renderDiffAnsi(
                                ev.diff,
                                Math.max(20, bodyWidth - (splitInspector ? 36 : 8)),
                              )}
                            </Ansi>
                          ) : null}
                          {ev.stdout ? <Text dim={true}>stdout: {ev.stdout.slice(0, 800)}</Text> : null}
                          {ev.stderr ? <Text color={THEME.coral}>stderr: {ev.stderr.slice(0, 800)}</Text> : null}
                        </Box>
                      ) : null}
                    </Box>
                  ))}
                </Box>
              ) : !state.inspectorLiveText && state.inspectorEvents.length === 0 && !state.inspectorLoading ? (
                <Text dim={true}>No live output or recorded evidence yet. Press [r] to refresh.</Text>
              ) : null}
            </ScrollBox>
            <Text dim={true}>↑↓/←→ member · F follow · c msg · m model · x cancel · e evidence · r refresh</Text>
          </Box>
        </Box>
      ) : null}

      {chatTargetMember ? (
        <Box borderStyle="single" borderColor={THEME.accent} paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={THEME.accent}>
              Send message to @{chatTargetMember}
            </Text>
            <Text dim={true}>Enter send · Esc cancel</Text>
          </Box>
          <Text>
            &gt; {chatDraft}
            <Text color={THEME.accent}>▌</Text>
          </Text>
        </Box>
      ) : null}

      {killConfirmMember ? (
        <Box borderStyle="single" borderColor={THEME.coral} paddingX={1} flexDirection="row" justifyContent="space-between">
          <Text bold={true} color={THEME.coral}>
            Terminate @{killConfirmMember}?
          </Text>
          <Text dim={true}>y/Enter confirm · n/Esc cancel</Text>
        </Box>
      ) : null}

      {landPending ? (
        <Box borderStyle="single" borderColor={THEME.emerald} paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={THEME.emerald}>
              Land Plan ({landPending.members.map(m => `@${m}`).join(', ')})
            </Text>
            <Text dim={true}>y/Enter execute land · n/Esc cancel</Text>
          </Box>
          <Text>{fitWidth(landPending.planText, bodyWidth)}</Text>
        </Box>
      ) : null}

      {!modalSubActive ? (
        <Text dim={true}>
          {fitWidth('1-4 switch views · ? help · ^K switcher · ^G global bg', bodyWidth)}
        </Text>
      ) : null}
    </Box>
  );
}
