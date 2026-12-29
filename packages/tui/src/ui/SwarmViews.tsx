import React, { useMemo, useState } from 'react';
import { Ansi, Box, ScrollBox, Text, stringWidth, useInput } from '../ui-engine.js';
import type { TuiActions, TuiState, TuiSwarmMember } from '../core/types.js';
import { renderDiffAnsi, renderMarkdownAnsi } from './markdown.js';
import {
  SWARM_TABS,
  THEME,
  clampIndex,
  fitHeaderPair,
  fitWidth,
  formatClock,
  isModifiedKey,
  padWidth,
  statusDot,
  statusToneColor,
} from './theme.js';
import { measureEndCaret, useInputCursor } from './input-cursor.ts';

export interface SwarmViewsProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
  onOpenModelPicker: (memberName?: string) => void;
  onExitSwarm: () => void;
}

export function SwarmViews({
  state,
  actions,
  columns,
  rows,
  isActive,
  onOpenModelPicker,
  onExitSwarm,
}: SwarmViewsProps): React.JSX.Element {
  const [swarmSelectIdx, setSwarmSelectIdx] = useState(0);
  const [memberIdx, setMemberIdx] = useState(0);
  const [boardIdx, setBoardIdx] = useState(0);
  const [expandedBoardSeq, setExpandedBoardSeq] = useState<number | null>(null);
  const [boardSenderFilter, setBoardSenderFilter] = useState<string | null>(null);
  const [evidenceExpanded, setEvidenceExpanded] = useState(true);

  const [chatTargetMember, setChatTargetMember] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState('');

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
          setChatDraft(prev => prev + input.replace(/\r\n?/g, ' '));
        }
        return;
      }
      if (isModifiedKey(key)) return;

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
        if (input) {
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
              if (summary) actions.showToast(fitWidth(`已合入: ${summary}`, 64), 'success');
            })
            .catch(err => {
              const msg = err instanceof Error ? err.message : String(err);
              actions.showToast(fitWidth(`合入失败: ${msg}`, 64), 'error');
            });
          return;
        }
        if (key.escape || input === 'n' || input === 'N') {
          setLandPending(null);
        }
        return;
      }

      if (key.escape) {
        onExitSwarm();
        return;
      }
      if (input === '?') {
        actions.setOverlay('help');
        return;
      }
      if (input >= '1' && input <= '3') {
        const target = SWARM_TABS[Number(input) - 1];
        if (target) actions.setView(target.view);
        return;
      }
      if (key.tab) {
        const idx = SWARM_TABS.findIndex(t => t.view === state.view);
        const next = SWARM_TABS[(idx + 1) % SWARM_TABS.length];
        if (next) actions.setView(next.view);
        return;
      }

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

      // [1] Swarm Overview & Roster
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
              setLandPending({ members: targets, planText: planText || '已生成合入计划。' });
            })
            .catch(err => {
              const msg = err instanceof Error ? err.message : String(err);
              actions.showToast(fitWidth(`合入计划失败: ${msg}`, 64), 'error');
            });
        }
        return;
      }

      // [2] Swarm Board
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
          if (msg) setExpandedBoardSeq(prev => (prev === msg.seq ? null : msg.seq));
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

      // [3] Live Inspector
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
  const cardInnerWidth = Math.max(24, bodyWidth - 4);
  const splitInspector = columns >= 100;
  const inspectorInnerWidth = splitInspector ? Math.max(20, bodyWidth - 29 - 4) : cardInnerWidth;
  const navTabsWidth =
    SWARM_TABS.reduce((sum, tab) => sum + stringWidth(`[${tab.key}] ${tab.label}`), 0) +
    (SWARM_TABS.length - 1) * 2;
  const navTitleBudget = Math.max(10, bodyWidth - 17 - navTabsWidth - 2);
  const overviewHdr = snapshot
    ? fitHeaderPair(
        snapshot.goal || snapshot.title || 'Swarm 总览',
        `${statusDot(snapshot.status)} ${snapshot.status} · Epoch ${snapshot.epoch ?? 0} · Wake ${snapshot.wakeCount ?? 0}/${snapshot.wakeLimit ?? '∞'}`,
        cardInnerWidth,
      )
    : { left: '', right: '' };
  const membersHdr = fitHeaderPair(
    `成员状态 (${members.length})`,
    cardInnerWidth >= 78
      ? 'Enter 盯屏 · c 发消息 · m 切模型 · x 取消 · K 终止 · L 合入'
      : 'Enter 盯屏 · c 消息 · m 模型 · x 取消 · K 杀 · L 合入',
    cardInnerWidth,
  );
  const boardHdr = fitHeaderPair(
    `讨论板 (${filteredBoard.length}) · 过滤: ${boardSenderFilter ? `@${boardSenderFilter}` : '全部'}`,
    'f 切换发送者 · e/Enter 展开证据 · r 刷新',
    cardInnerWidth,
  );
  const scope = activeInspectorMember?.accessScope;
  const access = scope
    ? ` · ${scope.filesystem_scope === 'project' ? '项目' : '节点'}${scope.write_access ? '读写' : '只读'}${scope.command_execution ? ' · 可执行命令' : ''}`
    : '';
  const inspectorHdr = fitHeaderPair(
    activeInspectorMember
      ? `@${activeInspectorMember.name} · ${activeInspectorMember.provider}${activeInspectorMember.model ? `/${activeInspectorMember.model}` : ''}${access}`
      : '实时盯屏',
    `跟随活跃: ${state.inspectorFollowActive ? '开' : '关'} (F)`,
    inspectorInnerWidth,
  );
  const authorizedSlots = snapshot?.authorizedSlots ?? [];
  const chatHdr = chatTargetMember
    ? fitHeaderPair(`给 @${chatTargetMember} 发消息`, 'Enter 发送 · Esc 取消', cardInnerWidth)
    : { left: '', right: '' };
  const killHdr = killConfirmMember
    ? fitHeaderPair(`确认终止成员 @${killConfirmMember}？`, 'y/Enter 确认 · n/Esc 取消', cardInnerWidth)
    : { left: '', right: '' };
  const landHdr = landPending
    ? fitHeaderPair(
        `合入计划 (${landPending.members.map(m => `@${m}`).join(', ')})`,
        'y/Enter 执行合入 · n/Esc 取消',
        cardInnerWidth,
      )
    : { left: '', right: '' };
  const chatCaret = measureEndCaret(`❯ ${chatDraft}`, cardInnerWidth);
  const chatCursorRef = useInputCursor(
    Boolean(chatTargetMember && isActive),
    chatCaret.line,
    chatCaret.column,
  );

  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1} gap={1}>
      {/* Single minimalist 1-line Swarm nav header */}
      <Box flexDirection="row" justifyContent="space-between" paddingX={1} gap={1}>
        <Box flexDirection="row" gap={1}>
          <Box onClick={onExitSwarm}>
            <Text dim={true}>← Esc 返回对话</Text>
          </Box>
          <Text dim={true}>·</Text>
          <Text bold={true} color={THEME.plum} wrap="truncate-end">
            {fitWidth(`◆ Swarm「${snapshot?.title || '蜂群'}」`, navTitleBudget)}
          </Text>
        </Box>
        <Box flexDirection="row" gap={2}>
          {SWARM_TABS.map(tab => {
            const active = state.view === tab.view;
            return (
              <Box key={tab.view} onClick={() => actions.setView(tab.view)}>
                <Text bold={active} color={active ? THEME.accent : THEME.muted}>
                  [{tab.key}] {tab.label}
                </Text>
              </Box>
            );
          })}
        </Box>
      </Box>

      {!snapshot ? (
        <Box borderStyle="round" borderColor={THEME.border} paddingX={1} paddingY={1} flexDirection="column" gap={1}>
          <Text bold={true} color={THEME.plum}>
            当前项目暂无活跃 Swarm
          </Text>
          {state.swarms.length === 0 ? (
            <Text dim={true}>按 Esc 返回对话页，或按 Ctrl+K 切换其它会话。</Text>
          ) : (
            <Box flexDirection="column">
              <Text dim={true}>选择一个 Swarm（↑/↓ 选择 · Enter 打开）：</Text>
              {state.swarms.map((sw, idx) => {
                const selected = idx === clampIndex(swarmSelectIdx, state.swarms.length);
                return (
                  <Box key={sw.id} onClick={() => void actions.refreshSwarm(sw.id)}>
                    <Text bold={selected} color={selected ? THEME.accent : undefined}>
                      {fitWidth(
                        `${selected ? '▸ ' : '  '}${sw.title || sw.id} · ${sw.status} (${sw.workingCount}运行/${sw.waitingCount}等待/${sw.failedCount}失败)`,
                        bodyWidth,
                      )}
                    </Text>
                  </Box>
                );
              })}
            </Box>
          )}
        </Box>
      ) : null}

      {snapshot && state.view === 'swarm_overview' ? (
        <Box flexDirection="column" flexGrow={1} gap={1}>
          <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text bold={true} color={THEME.plum} wrap="truncate-end">
                {overviewHdr.left}
              </Text>
              <Text color={statusToneColor(snapshot.status)} wrap="truncate-end">
                {overviewHdr.right}
              </Text>
            </Box>
          </Box>

          {authorizedSlots.length > 0 ? (
            <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column">
              <Text bold={true} color={THEME.cyan}>
                {`已授权跨厂商槽位 (${authorizedSlots.length})`}
              </Text>
              {authorizedSlots.slice(0, 6).map((slot, index) => (
                <Box key={slot.slotId || index} flexDirection="row" gap={1}>
                  <Text wrap="truncate-end">
                    {fitWidth(
                      `${slot.displayLabel ? `${slot.displayLabel} · ` : ''}${slot.provider} · ${slot.model ?? '—'} · ${slot.reasoningEffort ?? '—'} · spawned ${slot.spawnedCount ?? 0}`,
                      cardInnerWidth,
                    )}
                  </Text>
                </Box>
              ))}
              {authorizedSlots.length > 6 ? (
                <Text dim={true} wrap="truncate-end">
                  {fitWidth(`  … 还有 ${authorizedSlots.length - 6} 个槽位`, cardInnerWidth)}
                </Text>
              ) : null}
            </Box>
          ) : null}

          {snapshot.workstreams.length > 0 ? (
            <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column">
              <Text bold={true} color={THEME.cyan}>
                工作流 Workstreams ({snapshot.workstreams.length})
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

          <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column" flexGrow={1}>
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text bold={true} color={THEME.accent} wrap="truncate-end">
                {membersHdr.left}
              </Text>
              <Text dim={true} wrap="truncate-end">
                {membersHdr.right}
              </Text>
            </Box>
            <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(6, rows - 14)}>
              {members.map((m, idx) => {
                const selected = idx === safeMemberIdx;
                const wideRow = cardInnerWidth >= 86;
                const nameW = wideRow ? 20 : 18;
                const modelW = wideRow ? 24 : 22;
                const stateW = wideRow ? 14 : 13;
                const roleW = wideRow ? 12 : 10;
                const nameCol = padWidth(`${selected ? '▸ ' : '  '}@${m.name}`, nameW);
                const roleCol = padWidth(m.role, roleW);
                const modelCol = padWidth(`${m.provider}${m.model ? `/${m.model}` : ''}`, modelW);
                const stateCol = padWidth(`${statusDot(m.state)} ${m.state}`, stateW);
                const wakeCol = padWidth(`w:${m.wakeCount ?? 0}`, 6);
                const branchText = m.branch || m.checkoutId || '—';
                return (
                  <Box key={m.name} flexDirection="column">
                    <Box
                      flexDirection="row"
                      gap={1}
                      onClick={() => {
                        setMemberIdx(idx);
                        void actions.selectInspectorMember(m.name);
                        actions.setView('swarm_inspector');
                      }}
                    >
                      <Text bold={selected} color={selected ? THEME.accent : undefined}>
                        {nameCol}
                      </Text>
                      {wideRow ? <Text dim={true}>{roleCol}</Text> : null}
                      <Text>{modelCol}</Text>
                      <Text color={statusToneColor(m.state)}>{stateCol}</Text>
                      {wideRow && columns >= 100 ? (
                        <>
                          <Text dim={true}>{wakeCol}</Text>
                          <Text dim={true} wrap="truncate-end">
                            {fitWidth(branchText, Math.max(8, cardInnerWidth - 82))}
                          </Text>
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

      {snapshot && state.view === 'swarm_board' ? (
        <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column" flexGrow={1}>
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text bold={true} color={THEME.accent} wrap="truncate-end">
              {boardHdr.left}
            </Text>
            <Text dim={true} wrap="truncate-end">
              {boardHdr.right}
            </Text>
          </Box>
          <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 8)}>
            {filteredBoard.length === 0 ? (
              <Text dim={true}>当前过滤条件下暂无消息。</Text>
            ) : (
              filteredBoard.map((post, idx) => {
                const selected = idx === safeBoardIdx;
                const expanded = expandedBoardSeq === post.seq;
                const mentionsStr = post.mentions.length > 0 ? ` → ${post.mentions.map(m => `@${m}`).join(' ')}` : '';
                return (
                  <Box key={post.seq} flexDirection="column" marginBottom={expanded ? 1 : 0}>
                    <Box
                      flexDirection="row"
                      gap={1}
                      onClick={() => {
                        setBoardIdx(idx);
                        setExpandedBoardSeq(prev => (prev === post.seq ? null : post.seq));
                      }}
                    >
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
                            引用操作: {post.evidenceOpIds.join(', ')}
                          </Text>
                        ) : null}
                        {post.changedPaths && post.changedPaths.length > 0 ? (
                          <Text color={THEME.emerald}>
                            变更文件: {post.changedPaths.join(', ')}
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

      {snapshot && state.view === 'swarm_inspector' ? (
        <Box flexDirection={splitInspector ? 'row' : 'column'} flexGrow={1} gap={1}>
          {splitInspector ? (
            <Box borderStyle="round" borderColor={THEME.border} width={28} flexDirection="column" paddingX={1}>
              <Text bold={true} color={THEME.accent}>
                成员 ({members.length})
              </Text>
              <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 8)}>
                {members.map((m, idx) => {
                  const selected = idx === inspectorMemberIdx;
                  return (
                    <Box
                      key={m.name}
                      flexDirection="column"
                      onClick={() => {
                        setMemberIdx(idx);
                        void actions.selectInspectorMember(m.name);
                      }}
                    >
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
            <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="row" gap={1}>
              <Text bold={true} color={THEME.accent}>
                成员:
              </Text>
              {members.map((m, idx) => (
                <Box
                  key={m.name}
                  onClick={() => {
                    setMemberIdx(idx);
                    void actions.selectInspectorMember(m.name);
                  }}
                >
                  <Text
                    bold={idx === inspectorMemberIdx}
                    color={idx === inspectorMemberIdx ? THEME.accent : statusToneColor(m.state)}
                  >
                    {idx === inspectorMemberIdx ? `[${m.name}]` : m.name}
                  </Text>
                </Box>
              ))}
            </Box>
          )}

          <Box borderStyle="round" borderColor={THEME.border} flexGrow={1} flexDirection="column" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text bold={true} color={THEME.plum} wrap="truncate-end">
                {inspectorHdr.left}
              </Text>
              <Box onClick={() => actions.toggleInspectorFollowActive()}>
                <Text color={state.inspectorFollowActive ? THEME.emerald : THEME.muted} wrap="truncate-end">
                  {inspectorHdr.right}
                </Text>
              </Box>
            </Box>
            {activeInspectorMember?.lastError ? (
              <Text bold={true} color={THEME.coral}>
                ✕ {activeInspectorMember.lastError.code ? `[${activeInspectorMember.lastError.code}] ` : ''}
                {fitWidth(activeInspectorMember.lastError.message, Math.max(20, bodyWidth - (splitInspector ? 34 : 6)))}
              </Text>
            ) : null}
            <ScrollBox flexDirection="column" flexGrow={1} height={Math.max(8, rows - 10)}>
              {state.inspectorLoading ? (
                <Text color={THEME.amber}>正在读取成员输出与证据...</Text>
              ) : null}
              {state.inspectorLiveText ? (
                <Box flexDirection="column" marginBottom={1}>
                  <Text bold={true} color={THEME.cyan}>
                    实时输出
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
                    事件日志 ({state.inspectorEvents.length})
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
                    操作证据 ({state.inspectorEvidence.length}) · e 折叠/展开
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
                <Text dim={true}>暂无实时输出或操作证据，按 [r] 刷新。</Text>
              ) : null}
            </ScrollBox>
            <Text dim={true}>↑↓/←→ 切成员 · F 跟随活跃 · c 发消息 · m 切模型 · x 取消 · e 证据 · r 刷新</Text>
          </Box>
        </Box>
      ) : null}

      {chatTargetMember ? (
        <Box borderStyle="round" borderColor={THEME.accent} paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text bold={true} color={THEME.accent} wrap="truncate-end">
              {chatHdr.left}
            </Text>
            <Text dim={true} wrap="truncate-end">
              {chatHdr.right}
            </Text>
          </Box>
          <Box ref={chatCursorRef}>
            <Text>
              ❯ {chatDraft}
              <Text color={THEME.accent}>▌</Text>
            </Text>
          </Box>
        </Box>
      ) : null}

      {killConfirmMember ? (
        <Box borderStyle="round" borderColor={THEME.coral} paddingX={1} flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.coral} wrap="truncate-end">
            {killHdr.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {killHdr.right}
          </Text>
        </Box>
      ) : null}

      {landPending ? (
        <Box borderStyle="round" borderColor={THEME.emerald} paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text bold={true} color={THEME.emerald} wrap="truncate-end">
              {landHdr.left}
            </Text>
            <Text dim={true} wrap="truncate-end">
              {landHdr.right}
            </Text>
          </Box>
          <Text>{fitWidth(landPending.planText, cardInnerWidth)}</Text>
        </Box>
      ) : null}

      {!modalSubActive ? (
        <Text dim={true}>
          {fitWidth('1-3 / Tab 切子视图 · Esc 返回对话 · Ctrl+K 切换器 · ? 帮助', bodyWidth)}
        </Text>
      ) : null}
    </Box>
  );
}
