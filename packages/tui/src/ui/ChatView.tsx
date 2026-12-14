import chalk from 'chalk';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ansi,
  Box,
  ScrollBox,
  Text,
  useInput,
  type ScrollBoxHandle,
} from '../ui-engine.js';
import type {
  TuiActions,
  TuiPendingApproval,
  TuiPendingQuestion,
  TuiState,
  TuiToolCall,
} from '../core/types.js';
import { renderDiffAnsi, renderMarkdownAnsi } from './markdown.js';
import {
  THEME,
  VIEW_TABS,
  clampIndex,
  fitWidth,
  formatClock,
  statusDot,
  statusToneColor,
} from './theme.js';

export interface ChatViewProps {
  state: TuiState;
  actions: TuiActions;
  columns: number;
  rows: number;
  isActive: boolean;
  draft: string;
  setDraft: (next: string | ((prev: string) => string)) => void;
  onOpenModelPicker: (memberName?: string) => void;
  onExitRequested: () => void;
}

const SLASH_COMMANDS: ReadonlyArray<{ cmd: string; desc: string }> = [
  { cmd: '/new', desc: 'Create new conversation' },
  { cmd: '/model', desc: 'Switch model / effort' },
  { cmd: '/nodes', desc: 'Manage local & SSH nodes' },
  { cmd: '/swarm', desc: 'Open Swarm overview' },
  { cmd: '/bg', desc: 'Global background supervisor' },
  { cmd: '/quota', desc: '7-provider quota dashboard' },
  { cmd: '/memory', desc: 'Search memory & history' },
  { cmd: '/cancel', desc: 'Cancel active turn' },
  { cmd: '/projects', desc: 'Back to Launchpad' },
  { cmd: '/help', desc: 'Show keyboard shortcuts' },
  { cmd: '/quit', desc: 'Exit CrossNode TUI' },
];

function deletePrevCodePoint(text: string, cursor: number): { text: string; cursor: number } {
  if (cursor <= 0) return { text, cursor: 0 };
  const chars = Array.from(text.slice(0, cursor));
  const removed = chars.pop() ?? '';
  const nextCursor = cursor - removed.length;
  return {
    text: text.slice(0, nextCursor) + text.slice(cursor),
    cursor: nextCursor,
  };
}

function deleteNextCodePoint(text: string, cursor: number): { text: string; cursor: number } {
  if (cursor >= text.length) return { text, cursor };
  const chars = Array.from(text.slice(cursor));
  const removed = chars[0] ?? '';
  return {
    text: text.slice(0, cursor) + text.slice(cursor + removed.length),
    cursor,
  };
}

function moveCursorHorizontal(text: string, cursor: number, dir: -1 | 1): number {
  if (dir < 0) {
    if (cursor <= 0) return 0;
    const chars = Array.from(text.slice(0, cursor));
    const last = chars.pop() ?? '';
    return cursor - last.length;
  }
  if (cursor >= text.length) return text.length;
  const chars = Array.from(text.slice(cursor));
  const first = chars[0] ?? '';
  return cursor + first.length;
}

function getLineCol(text: string, cursor: number): { lines: string[]; lineIdx: number; col: number } {
  const before = text.slice(0, cursor);
  const beforeLines = before.split('\n');
  const lineIdx = beforeLines.length - 1;
  const col = (beforeLines[lineIdx] ?? '').length;
  return { lines: text.split('\n'), lineIdx, col };
}

function cursorFromLineCol(lines: string[], targetLine: number, targetCol: number): number {
  const clampedLine = Math.max(0, Math.min(lines.length - 1, targetLine));
  let offset = 0;
  for (let i = 0; i < clampedLine; i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  const lineLen = lines[clampedLine]?.length ?? 0;
  return offset + Math.min(targetCol, lineLen);
}

function renderDraftWithCursor(draft: string, cursor: number, focused: boolean): string {
  if (!draft) {
    return focused
      ? chalk.hex(THEME.accent)('▌') + chalk.hex(THEME.muted)(' Message CrossNode, / for commands, Shift+Enter newline...')
      : chalk.hex(THEME.muted)('Message CrossNode...');
  }
  if (!focused) return draft;
  const before = draft.slice(0, cursor);
  const after = draft.slice(cursor);
  const chars = Array.from(after);
  const currentChar = chars[0];
  if (!currentChar || currentChar === '\n') {
    return before + chalk.hex(THEME.accent)('▌') + after;
  }
  const rest = after.slice(currentChar.length);
  return before + chalk.inverse(currentChar) + rest;
}

export function ChatView({
  state,
  actions,
  columns,
  rows,
  isActive,
  draft,
  setDraft,
  onOpenModelPicker,
  onExitRequested,
}: ChatViewProps): React.JSX.Element {
  const scrollRef = useRef<ScrollBoxHandle>(null);
  const [cursor, setCursor] = useState(() => draft.length);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [editingInterjectionId, setEditingInterjectionId] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const [questionItemIdx, setQuestionItemIdx] = useState(0);
  const [questionOptionIdx, setQuestionOptionIdx] = useState(0);
  const [questionSelections, setQuestionSelections] = useState<Record<string, string[]>>({});
  const [questionCustomInputs, setQuestionCustomInputs] = useState<Record<string, string>>({});
  const [questionCustomMode, setQuestionCustomMode] = useState(false);

  const escCancelAtRef = useRef(0);
  const safeCursor = Math.min(cursor, draft.length);

  useEffect(() => {
    setCursor(draft.length);
    setEditingInterjectionId(null);
    // Only reset cursor position when switching active conversations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.activeConversationId]);

  const activeConv = useMemo(
    () => state.conversations.find(c => c.id === state.activeConversationId) ?? null,
    [state.conversations, state.activeConversationId],
  );
  const activeProject = useMemo(
    () => state.projects.find(p => p.id === state.activeProjectId) ?? null,
    [state.projects, state.activeProjectId],
  );
  const activeNode = useMemo(
    () => state.nodes.find(n => n.id === activeProject?.nodeId) ?? null,
    [state.nodes, activeProject],
  );

  const activeApproval: TuiPendingApproval | null = state.pendingApprovals[0] ?? null;
  const activeQuestion: TuiPendingQuestion | null = state.pendingQuestions[0] ?? null;
  const activeQuestionId = activeQuestion?.id ?? null;

  useEffect(() => {
    setQuestionItemIdx(0);
    setQuestionOptionIdx(0);
    setQuestionSelections({});
    setQuestionCustomInputs({});
    setQuestionCustomMode(false);
  }, [activeQuestionId]);

  const safeQuestionItemIdx =
    activeQuestion && activeQuestion.items.length > 0
      ? clampIndex(questionItemIdx, activeQuestion.items.length)
      : 0;
  const currentQuestionItem = activeQuestion?.items[safeQuestionItemIdx] ?? null;
  const currentCustomKey = currentQuestionItem ? currentQuestionItem.id : '__elicitation__';
  const currentCustomDraft = questionCustomInputs[currentCustomKey] ?? '';
  const customAllowed = currentQuestionItem ? currentQuestionItem.allowCustom !== false : true;
  const effectiveCustomMode = Boolean(
    activeQuestion &&
      (activeQuestion.items.length === 0 ||
        (currentQuestionItem &&
          ((currentQuestionItem.options.length === 0 && customAllowed) ||
            (questionCustomMode && customAllowed)))),
  );

  const showRightRail = columns >= 110 && state.rightRailOpen;
  const railWidth = showRightRail ? 32 : 0;
  const mainWidth = Math.max(36, columns - railWidth - (showRightRail ? 3 : 2));
  const contentWidth = Math.max(24, mainWidth - 4);
  const isRunning = Boolean(activeConv?.isRunning || state.isSending);

  const slashSuggestions = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!trimmed.startsWith('/')) return [];
    const token = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '/';
    return SLASH_COMMANDS.filter(item => item.cmd.startsWith(token)).slice(0, 5);
  }, [draft]);

  const recentTools = useMemo(() => {
    const collected: TuiToolCall[] = [];
    for (let i = state.messages.length - 1; i >= 0 && collected.length < 6; i--) {
      const msg = state.messages[i];
      if (!msg?.toolCalls) continue;
      for (let j = msg.toolCalls.length - 1; j >= 0 && collected.length < 6; j--) {
        const tc = msg.toolCalls[j];
        if (tc) collected.push(tc);
      }
    }
    return collected;
  }, [state.messages]);

  const executeSlashCommand = (raw: string): boolean => {
    const trimmed = raw.trim();
    const [cmdRaw, ...rest] = trimmed.split(/\s+/);
    const cmd = (cmdRaw ?? '').toLowerCase();
    const arg = rest.join(' ').trim();
    switch (cmd) {
      case '/new':
        void actions.createConversation(arg ? { title: arg } : undefined);
        return true;
      case '/model':
        onOpenModelPicker(undefined);
        return true;
      case '/nodes':
        actions.setOverlay('node_picker');
        return true;
      case '/swarm':
        actions.setView('swarm_overview');
        return true;
      case '/bg':
        actions.setOverlay('background_supervisor');
        return true;
      case '/quota':
        actions.setOverlay('quota_dashboard');
        void actions.refreshDashboard(false);
        return true;
      case '/memory':
        actions.setOverlay('memory_history');
        return true;
      case '/cancel':
        void actions.cancelActiveTurn();
        return true;
      case '/projects':
        actions.setView('launchpad');
        return true;
      case '/help':
        actions.setOverlay('help');
        return true;
      case '/quit':
      case '/exit':
        onExitRequested();
        return true;
      default:
        actions.showToast(`未知命令: ${cmd} (输入 /help 查看快捷键)`, 'warn');
        return false;
    }
  };

  const submitQuestionItem = (
    question: TuiPendingQuestion,
    selectedLabels: string[],
    customText?: string,
  ) => {
    if (question.items.length === 0) {
      const trimmed = (customText ?? '').trim();
      if (!trimmed) return;
      setQuestionCustomInputs({});
      setQuestionCustomMode(false);
      void actions.answerQuestion(question.id, [{ id: 'response', selected: [], custom: trimmed }]);
      return;
    }
    const item = question.items[safeQuestionItemIdx];
    if (!item) return;
    const nextSelMap = { ...questionSelections, [item.id]: selectedLabels };
    const nextCustomMap =
      customText !== undefined
        ? { ...questionCustomInputs, [item.id]: customText }
        : questionCustomInputs;
    setQuestionSelections(nextSelMap);
    if (customText !== undefined) setQuestionCustomInputs(nextCustomMap);

    if (safeQuestionItemIdx + 1 < question.items.length) {
      setQuestionItemIdx(safeQuestionItemIdx + 1);
      setQuestionOptionIdx(0);
      setQuestionCustomMode(false);
      return;
    }
    const answers = question.items.map(qItem => {
      const sel = nextSelMap[qItem.id] ?? [];
      const custom = nextCustomMap[qItem.id]?.trim();
      return custom ? { id: qItem.id, selected: sel, custom } : { id: qItem.id, selected: sel };
    });
    setQuestionItemIdx(0);
    setQuestionOptionIdx(0);
    setQuestionSelections({});
    setQuestionCustomInputs({});
    setQuestionCustomMode(false);
    void actions.answerQuestion(question.id, answers);
  };

  useInput(
    (input, key, event) => {
      // 1. Bracketed paste ALWAYS inserts text verbatim and never triggers shortcuts/approvals.
      if (event.isPasted || key.isPasted) {
        if (input) {
          if (activeQuestion && effectiveCustomMode && draft.length === 0) {
            const pastedInline = input.replace(/\r\n?/g, ' ');
            setQuestionCustomInputs(prev => ({
              ...prev,
              [currentCustomKey]: (prev[currentCustomKey] ?? '') + pastedInline,
            }));
          } else {
            const normalized = input.replace(/\r\n?/g, '\n');
            setDraft(prev => prev.slice(0, safeCursor) + normalized + prev.slice(safeCursor));
            setCursor(safeCursor + normalized.length);
          }
        }
        return;
      }

      if (key.ctrl && input === 'c') {
        if (questionCustomMode) {
          setQuestionCustomMode(false);
          event.stopImmediatePropagation();
          return;
        }
        if (draft.length > 0) {
          setDraft('');
          setCursor(0);
          setEditingInterjectionId(null);
          event.stopImmediatePropagation();
          return;
        }
        return;
      }

      // Non-conflicting Pending Approval shortcuts (Ctrl+Y approve / Ctrl+N reject)
      if (activeApproval && key.ctrl && !key.meta) {
        if (input === 'y') {
          void actions.decideApproval(activeApproval.operationId, true);
          return;
        }
        if (input === 'n') {
          void actions.decideApproval(activeApproval.operationId, false);
          return;
        }
      }

      if (key.ctrl && input === 't') {
        setToolsExpanded(prev => !prev);
        return;
      }

      if (key.pageUp) {
        scrollRef.current?.scrollBy(-Math.max(3, Math.floor(rows / 3)));
        return;
      }
      if (key.pageDown) {
        scrollRef.current?.scrollBy(Math.max(3, Math.floor(rows / 3)));
        return;
      }

      if (state.interjections.length > 0) {
        const first = state.interjections[0];
        const last = state.interjections[state.interjections.length - 1];
        if (key.ctrl && input === 's' && first) {
          void actions.interjectionAction(first.id, 'send_now');
          return;
        }
        if (key.ctrl && input === 'p' && first) {
          const paused = first.status === 'paused';
          void actions.interjectionAction(first.id, paused ? 'resume' : 'pause');
          return;
        }
        if (key.ctrl && input === 'x' && last) {
          void actions.interjectionAction(last.id, 'cancel');
          return;
        }
      }

      if (activeQuestion && draft.length === 0) {
        if (effectiveCustomMode) {
          if (key.escape) {
            if (questionCustomMode && currentQuestionItem && currentQuestionItem.options.length > 0) {
              setQuestionCustomMode(false);
            } else {
              void actions.cancelQuestion(activeQuestion.id);
            }
            return;
          }
          if (key.return) {
            const trimmed = currentCustomDraft.trim();
            if (trimmed) {
              const existingSel = currentQuestionItem
                ? (questionSelections[currentQuestionItem.id] ?? [])
                : [];
              submitQuestionItem(activeQuestion, existingSel, trimmed);
            }
            return;
          }
          if (key.backspace || key.delete) {
            setQuestionCustomInputs(prev => {
              const chars = Array.from(prev[currentCustomKey] ?? '');
              chars.pop();
              return { ...prev, [currentCustomKey]: chars.join('') };
            });
            return;
          }
          if (input && !key.ctrl && !key.meta) {
            setQuestionCustomInputs(prev => ({
              ...prev,
              [currentCustomKey]: (prev[currentCustomKey] ?? '') + input,
            }));
          }
          return;
        }

        if (key.escape) {
          setQuestionItemIdx(0);
          setQuestionOptionIdx(0);
          setQuestionSelections({});
          setQuestionCustomInputs({});
          void actions.cancelQuestion(activeQuestion.id);
          return;
        }
        if (currentQuestionItem) {
          const optCount = currentQuestionItem.options.length;
          if (optCount > 0 && !key.ctrl && !key.meta) {
            if (input >= '1' && input <= '9') {
              const numIdx = Number(input) - 1;
              const opt = currentQuestionItem.options[numIdx];
              if (opt) {
                if (currentQuestionItem.multiSelect) {
                  const existing = questionSelections[currentQuestionItem.id] ?? [];
                  const nextSel = existing.includes(opt.label)
                    ? existing.filter(v => v !== opt.label)
                    : [...existing, opt.label];
                  setQuestionSelections(prev => ({ ...prev, [currentQuestionItem.id]: nextSel }));
                  setQuestionOptionIdx(numIdx);
                } else {
                  submitQuestionItem(activeQuestion, [opt.label]);
                }
                return;
              }
            }
            if (key.upArrow) {
              setQuestionOptionIdx(prev => (prev - 1 + optCount) % optCount);
              return;
            }
            if (key.downArrow) {
              setQuestionOptionIdx(prev => (prev + 1) % optCount);
              return;
            }
            if (input === ' ' && currentQuestionItem.multiSelect) {
              const opt = currentQuestionItem.options[clampIndex(questionOptionIdx, optCount)];
              if (opt) {
                const existing = questionSelections[currentQuestionItem.id] ?? [];
                const nextSel = existing.includes(opt.label)
                  ? existing.filter(v => v !== opt.label)
                  : [...existing, opt.label];
                setQuestionSelections(prev => ({ ...prev, [currentQuestionItem.id]: nextSel }));
              }
              return;
            }
            if (key.return) {
              const existing = questionSelections[currentQuestionItem.id] ?? [];
              if (currentQuestionItem.multiSelect && existing.length > 0) {
                submitQuestionItem(activeQuestion, existing);
              } else {
                const opt = currentQuestionItem.options[clampIndex(questionOptionIdx, optCount)];
                if (opt) submitQuestionItem(activeQuestion, [opt.label]);
              }
              return;
            }
          }
          if (input === 'c' && !key.ctrl && !key.meta && customAllowed) {
            setQuestionCustomMode(true);
            return;
          }
        }
      }

      if (key.escape) {
        if (editingInterjectionId) {
          setEditingInterjectionId(null);
          setDraft('');
          setCursor(0);
          return;
        }
        if (draft.length > 0) {
          setDraft('');
          setCursor(0);
          return;
        }
        if (isRunning) {
          const now = Date.now();
          if (now - escCancelAtRef.current <= 1500) {
            escCancelAtRef.current = 0;
            void actions.cancelActiveTurn();
          } else {
            escCancelAtRef.current = now;
            actions.showToast('再按一次 Esc 取消当前执行轮次', 'warn');
          }
        }
        return;
      }

      if (key.tab) {
        if (draft.startsWith('/') && slashSuggestions.length > 0) {
          const firstCmd = slashSuggestions[0]!.cmd + ' ';
          setDraft(firstCmd);
          setCursor(firstCmd.length);
          return;
        }
        if (draft.length === 0) {
          const curIdx = VIEW_TABS.findIndex(tab => tab.view === state.view);
          const nextTab = VIEW_TABS[(curIdx + 1) % VIEW_TABS.length];
          if (nextTab) actions.setView(nextTab.view);
        }
        return;
      }

      if (
        (key.shift && key.return) ||
        (key.meta && key.return) ||
        (key.ctrl && input === 'j')
      ) {
        setDraft(prev => prev.slice(0, safeCursor) + '\n' + prev.slice(safeCursor));
        setCursor(safeCursor + 1);
        return;
      }

      if (key.return) {
        const trimmed = draft.trim();
        if (!trimmed || submittingRef.current) return;
        if (editingInterjectionId) {
          const targetId = editingInterjectionId;
          const submittedText = draft;
          submittingRef.current = true;
          void actions
            .interjectionAction(targetId, 'edit', trimmed)
            .then(() => {
              setEditingInterjectionId(null);
              setDraft(prev => (prev === submittedText ? '' : prev));
              setCursor(0);
            })
            .catch(() => {})
            .finally(() => {
              submittingRef.current = false;
            });
          return;
        }
        if (trimmed.startsWith('/')) {
          setDraft('');
          setCursor(0);
          executeSlashCommand(trimmed);
          return;
        }
        const submittedText = draft;
        submittingRef.current = true;
        const promise = isRunning
          ? actions.interject(trimmed, 'auto')
          : actions.sendMessage(trimmed);
        void promise
          .then(() => {
            setDraft(prev => (prev === submittedText ? '' : prev));
            setCursor(0);
          })
          .catch(() => {})
          .finally(() => {
            submittingRef.current = false;
          });
        return;
      }

      if (key.backspace) {
        const next = deletePrevCodePoint(draft, safeCursor);
        setDraft(next.text);
        setCursor(next.cursor);
        return;
      }
      if (key.delete) {
        const next = deleteNextCodePoint(draft, safeCursor);
        setDraft(next.text);
        setCursor(next.cursor);
        return;
      }
      if (key.leftArrow) {
        setCursor(moveCursorHorizontal(draft, safeCursor, -1));
        return;
      }
      if (key.rightArrow) {
        setCursor(moveCursorHorizontal(draft, safeCursor, 1));
        return;
      }
      if (key.upArrow) {
        const { lines, lineIdx, col } = getLineCol(draft, safeCursor);
        if (lineIdx > 0) {
          setCursor(cursorFromLineCol(lines, lineIdx - 1, col));
          return;
        }
        if (draft.length === 0 && state.interjections.length > 0) {
          const last = state.interjections[state.interjections.length - 1]!;
          setEditingInterjectionId(last.id);
          setDraft(last.text);
          setCursor(last.text.length);
        }
        return;
      }
      if (key.downArrow) {
        const { lines, lineIdx, col } = getLineCol(draft, safeCursor);
        if (lineIdx < lines.length - 1) {
          setCursor(cursorFromLineCol(lines, lineIdx + 1, col));
        }
        return;
      }
      if (key.home || (key.ctrl && input === 'a')) {
        const { lines, lineIdx } = getLineCol(draft, safeCursor);
        setCursor(cursorFromLineCol(lines, lineIdx, 0));
        return;
      }
      if (key.end || (key.ctrl && input === 'e')) {
        const { lines, lineIdx } = getLineCol(draft, safeCursor);
        setCursor(cursorFromLineCol(lines, lineIdx, lines[lineIdx]?.length ?? 0));
        return;
      }
      if (key.ctrl && input === 'u') {
        setDraft('');
        setCursor(0);
        return;
      }

      if (input && !key.ctrl && !key.meta) {
        setDraft(prev => prev.slice(0, safeCursor) + input + prev.slice(safeCursor));
        setCursor(safeCursor + input.length);
      }
    },
    { isActive },
  );

  const composerLines = Math.min(6, Math.max(1, draft.split('\n').length));
  const composerDisplay = renderDraftWithCursor(draft, safeCursor, isActive);

  return (
    <Box flexDirection="row" flexGrow={1} paddingX={1} gap={1}>
      <Box flexDirection="column" flexGrow={1} width={showRightRail ? mainWidth : '100%'}>
        <ScrollBox
          ref={scrollRef}
          stickyScroll={true}
          flexGrow={1}
          flexDirection="column"
          paddingRight={1}
        >
          {!activeConv ? (
            <Box
              borderStyle="single"
              borderColor={THEME.border}
              paddingX={1}
              paddingY={1}
              flexDirection="column"
              gap={1}
            >
              <Text bold={true} color={THEME.accent}>
                No conversation selected
              </Text>
              <Text dim={true}>
                Type a message below or use /new to start a conversation, or press ^K to switch projects/sessions.
              </Text>
            </Box>
          ) : state.messages.length === 0 && !state.streamingText ? (
            <Box paddingY={1} flexDirection="column">
              <Text bold={true} color={THEME.accent}>
                {activeConv.title || 'New Conversation'}
              </Text>
              <Text dim={true}>
                Ready · {activeConv.provider ?? 'agent'}/{activeConv.model ?? 'default'}. Ask anything or run /help.
              </Text>
            </Box>
          ) : (
            state.messages.map(msg => {
              const isUser = msg.role === 'user';
              const roleColor = isUser
                ? THEME.cyan
                : msg.role === 'assistant'
                  ? THEME.accent
                  : msg.role === 'tool'
                    ? THEME.amber
                    : THEME.muted;
              const roleLabel = isUser
                ? 'You'
                : msg.role === 'assistant'
                  ? `Assistant${msg.model ? ` (${msg.model})` : ''}`
                  : msg.role;
              return (
                <Box key={msg.id} flexDirection="column" marginBottom={1}>
                  <Box flexDirection="row" gap={1}>
                    <Text bold={true} color={roleColor}>
                      {isUser ? '›' : '◆'} {roleLabel}
                    </Text>
                    {msg.status === 'failed' || msg.error ? (
                      <Text color={THEME.coral}>[failed]</Text>
                    ) : null}
                    <Text dim={true}>{formatClock(msg.createdAt)}</Text>
                  </Box>
                  {msg.text ? (
                    <Box paddingLeft={2} flexDirection="column">
                      <Ansi>{renderMarkdownAnsi(msg.text, contentWidth - 2)}</Ansi>
                    </Box>
                  ) : null}
                  {msg.error ? (
                    <Box paddingLeft={2}>
                      <Text color={THEME.coral}>✕ {msg.error}</Text>
                    </Box>
                  ) : null}
                  {msg.toolCalls && msg.toolCalls.length > 0 ? (
                    <Box paddingLeft={2} flexDirection="column" marginTop={0}>
                      {msg.toolCalls.map(tc => (
                        <Box
                          key={tc.id}
                          flexDirection="column"
                          borderStyle="single"
                          borderColor={tc.status === 'failed' ? THEME.coral : THEME.border}
                          paddingX={1}
                        >
                          <Box flexDirection="row" gap={1}>
                            <Text color={statusToneColor(tc.status)}>{statusDot(tc.status)}</Text>
                            <Text bold={true}>{toolsExpanded ? '▼' : '▶'} {tc.name}</Text>
                            {tc.summary ? (
                              <Text dim={true}>{fitWidth(tc.summary, Math.max(12, contentWidth - 26))}</Text>
                            ) : null}
                          </Box>
                          {toolsExpanded ? (
                            <Box flexDirection="column">
                              {tc.inputPreview ? (
                                <Text dim={true}>
                                  in: {fitWidth(tc.inputPreview, Math.max(16, contentWidth - 10))}
                                </Text>
                              ) : null}
                              {tc.outputPreview ? (
                                <Text>
                                  out: {fitWidth(tc.outputPreview, Math.max(16, contentWidth - 10))}
                                </Text>
                              ) : null}
                              {tc.diffText ? (
                                <Ansi>{renderDiffAnsi(tc.diffText, Math.max(16, contentWidth - 6))}</Ansi>
                              ) : null}
                            </Box>
                          ) : null}
                        </Box>
                      ))}
                    </Box>
                  ) : null}
                </Box>
              );
            })
          )}

          {(state.streamingText || state.streamingActivity || isRunning) && activeConv ? (
            <Box flexDirection="column" marginBottom={1}>
              <Box flexDirection="row" gap={1}>
                <Text bold={true} color={THEME.emerald}>
                  ● Assistant
                </Text>
                {state.streamingActivity ? (
                  <Text color={THEME.amber}>{fitWidth(state.streamingActivity, Math.max(14, contentWidth - 20))}</Text>
                ) : (
                  <Text dim={true}>streaming...</Text>
                )}
              </Box>
              {state.streamingText ? (
                <Box paddingLeft={2} flexDirection="column">
                  <Ansi>{renderMarkdownAnsi(state.streamingText, contentWidth - 2)}</Ansi>
                </Box>
              ) : null}
            </Box>
          ) : null}
        </ScrollBox>

        {activeApproval ? (
          <Box
            borderStyle="single"
            borderColor={THEME.amber}
            paddingX={1}
            flexDirection="column"
          >
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.amber}>
                ! Approval Required{activeApproval.toolName ? ` · ${activeApproval.toolName}` : ''}
                {activeApproval.riskLevel ? ` [${activeApproval.riskLevel}]` : ''}
              </Text>
              <Text dim={true}>[Ctrl+Y] 批准 · [Ctrl+N] 拒绝</Text>
            </Box>
            <Text>{fitWidth(activeApproval.summary, contentWidth)}</Text>
            {activeApproval.detail ? (
              <Text dim={true}>{fitWidth(activeApproval.detail, contentWidth)}</Text>
            ) : null}
          </Box>
        ) : null}

        {activeQuestion ? (
          <Box
            borderStyle="single"
            borderColor={THEME.amber}
            paddingX={1}
            flexDirection="column"
          >
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.amber}>
                ? {activeQuestion.title || 'Pending Question'}
                {activeQuestion.items.length > 0
                  ? ` (${safeQuestionItemIdx + 1}/${activeQuestion.items.length})`
                  : ''}
              </Text>
              <Text dim={true}>
                {effectiveCustomMode
                  ? 'Enter submit · Esc back/cancel'
                  : customAllowed
                    ? '1-9 pick · c custom · Esc cancel'
                    : '1-9 pick · Esc cancel'}
              </Text>
            </Box>
            {currentQuestionItem ? (
              <Text bold={true}>{fitWidth(currentQuestionItem.question, contentWidth)}</Text>
            ) : activeQuestion.prompt ? (
              <Text bold={true}>{fitWidth(activeQuestion.prompt, contentWidth)}</Text>
            ) : null}
            {effectiveCustomMode ? (
              <Text color={THEME.cyan}>
                {currentQuestionItem?.secret ? 'Secret reply: ' : 'Custom reply: '}
                {currentQuestionItem?.secret
                  ? '*'.repeat(Array.from(currentCustomDraft).length)
                  : currentCustomDraft}
                {chalk.hex(THEME.accent)('▌')}
              </Text>
            ) : currentQuestionItem ? (
              <>
                {currentQuestionItem.options.map((opt, idx) => {
                  const picked = (questionSelections[currentQuestionItem.id] ?? []).includes(opt.label);
                  const highlighted =
                    idx === clampIndex(questionOptionIdx, currentQuestionItem.options.length);
                  return (
                    <Box key={opt.label} flexDirection="row" gap={1}>
                      <Text
                        bold={highlighted}
                        color={highlighted ? THEME.accent : picked ? THEME.emerald : undefined}
                      >
                        {highlighted ? '▸' : ' '} [{idx + 1}] {picked ? '✓ ' : ''}
                        {opt.label}
                      </Text>
                      {opt.description ? (
                        <Text dim={true}>
                          — {fitWidth(opt.description, Math.max(10, contentWidth - 28))}
                        </Text>
                      ) : null}
                    </Box>
                  );
                })}
                {questionCustomInputs[currentQuestionItem.id] ? (
                  <Text dim={true}>
                    Custom saved:{' '}
                    {currentQuestionItem.secret
                      ? '*'.repeat(Array.from(questionCustomInputs[currentQuestionItem.id]!).length)
                      : fitWidth(questionCustomInputs[currentQuestionItem.id]!, contentWidth - 16)}
                  </Text>
                ) : null}
              </>
            ) : null}
          </Box>
        ) : null}

        {state.interjections.length > 0 ? (
          <Box
            borderStyle="single"
            borderColor={THEME.border}
            paddingX={1}
            flexDirection="column"
          >
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold={true} color={THEME.cyan}>
                Interjection Queue ({state.interjections.length})
              </Text>
              <Text dim={true}>↑ edit · ^S steer · ^P pause · ^X drop</Text>
            </Box>
            {state.interjections.slice(-3).map((item, idx) => (
              <Text key={item.id} color={item.status === 'paused' ? THEME.amber : undefined}>
                {fitWidth(`#${idx + 1} [${item.mode}·${item.status}] ${item.text}`, contentWidth)}
              </Text>
            ))}
          </Box>
        ) : null}

        {slashSuggestions.length > 0 ? (
          <Box paddingX={1} flexDirection="row" gap={2}>
            {slashSuggestions.map(s => (
              <Text key={s.cmd} color={THEME.cyan}>
                {s.cmd} <Text dim={true}>{s.desc}</Text>
              </Text>
            ))}
          </Box>
        ) : null}

        <Box
          borderStyle="single"
          borderColor={editingInterjectionId ? THEME.cyan : THEME.borderActive}
          paddingX={1}
          flexDirection="column"
          minHeight={composerLines + 2}
        >
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold={true} color={editingInterjectionId ? THEME.cyan : THEME.accent}>
              {editingInterjectionId
                ? 'Editing queued interjection (Enter save · Esc cancel)'
                : isRunning
                  ? 'Queue interjection (Enter queue · Esc×2 stop run)'
                  : 'Prompt (Enter send · Shift+Enter / ^J newline)'}
            </Text>
            <Text dim={true}>^T tools {toolsExpanded ? 'on' : 'off'} · ^B rail</Text>
          </Box>
          <Ansi>{composerDisplay}</Ansi>
        </Box>
      </Box>

      {showRightRail ? (
        <Box
          borderStyle="single"
          borderColor={THEME.border}
          width={railWidth}
          flexDirection="column"
          paddingX={1}
          gap={1}
        >
          <Box flexDirection="column">
            <Text bold={true} color={THEME.accent}>
              Context
            </Text>
            <Text>{fitWidth(`Proj: ${activeProject?.name ?? '—'}`, railWidth - 4)}</Text>
            <Text color={statusToneColor(activeNode?.status)}>
              {fitWidth(`Node: ${statusDot(activeNode?.status)} ${activeNode?.name ?? 'local'}`, railWidth - 4)}
            </Text>
            <Text>
              {fitWidth(
                `Model: ${activeConv?.model ?? 'default'}${activeConv?.reasoningEffort ? ` · ${activeConv.reasoningEffort}` : ''}`,
                railWidth - 4,
              )}
            </Text>
            <Text dim={true}>
              {fitWidth(`Provider: ${activeConv?.provider ?? '—'}`, railWidth - 4)}
            </Text>
          </Box>

          {state.swarmSnapshot ? (
            <Box flexDirection="column">
              <Text bold={true} color={THEME.plum}>
                Swarm Pulse
              </Text>
              <Text dim={true}>
                {fitWidth(
                  `Epoch ${state.swarmSnapshot.epoch ?? 0} · Wake ${state.swarmSnapshot.wakeCount ?? 0}/${state.swarmSnapshot.wakeLimit ?? '∞'}`,
                  railWidth - 4,
                )}
              </Text>
              {state.swarmSnapshot.members.slice(0, 6).map(m => (
                <Box key={m.name} flexDirection="column">
                  <Text color={statusToneColor(m.state)}>
                    {fitWidth(`${statusDot(m.state)} @${m.name} (${m.state})`, railWidth - 4)}
                  </Text>
                  {m.lastError ? (
                    <Text color={THEME.coral}>
                      {fitWidth(`  ✕ ${m.lastError.message}`, railWidth - 4)}
                    </Text>
                  ) : null}
                </Box>
              ))}
            </Box>
          ) : null}

          <Box flexDirection="column" flexGrow={1}>
            <Text bold={true} color={THEME.cyan}>
              Recent Tools ({recentTools.length})
            </Text>
            {recentTools.length === 0 ? (
              <Text dim={true}>No tool calls yet</Text>
            ) : (
              recentTools.map(tc => (
                <Text key={tc.id} color={statusToneColor(tc.status)}>
                  {fitWidth(`${statusDot(tc.status)} ${tc.name}`, railWidth - 4)}
                </Text>
              ))
            )}
          </Box>

          <Box flexDirection="column">
            <Text dim={true}>^K Switch · ^G Bg</Text>
            <Text dim={true}>^D Quota · ^M Memory</Text>
            <Text dim={true}>F1-F4 Views · ? Help</Text>
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
