import chalk from 'chalk';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ansi,
  Box,
  ScrollBox,
  Text,
  stringWidth,
  type InputEvent,
  type Key,
  type ScrollBoxHandle,
} from '../ui-engine.js';
import type {
  TuiActions,
  TuiPendingApproval,
  TuiPendingQuestion,
  TuiState,
} from '../core/types.js';
import { BrandArt } from './BrandArt.js';
import { ContextBar } from './ContextBar.js';
import { ModelEffortControls } from './ModelEffortControls.js';
import { AttachmentDraft } from './AttachmentDraft.ts';
import { PromptBox, type SlashCommandItem } from './PromptBox.js';
import { useInputCursor } from './input-cursor.ts';
import { renderDiffAnsi, renderMarkdownAnsi } from './markdown.js';
import {
  THEME,
  clampIndex,
  visibleRows,
  fitHeaderPair,
  fitWidth,
  formatShortPath,
  isModifiedKey,
  statusDot,
  statusToneColor,
} from './theme.js';

export interface ChatViewProps {
  state: TuiState;
  actions: TuiActions;
  commands: ReadonlyArray<SlashCommandItem>;
  vim?:boolean;
  draft: string;
  setDraft: (next: string | ((prev: string) => string)) => void;
  editingInterjectionId: string | null;
  setEditingInterjectionId: (id: string | null) => void;
  columns: number;
  rows: number;
  isActive: boolean;
  onRequestNewSession: (stagedText?: string) => void;
  onOpenModelPicker: () => void;
}

export function ChatView({
  state,
  actions,
  commands,
  vim,
  draft,
  setDraft,
  editingInterjectionId,
  setEditingInterjectionId,
  columns,
  rows,
  isActive,
  onRequestNewSession,
  onOpenModelPicker,
}: ChatViewProps): React.JSX.Element {
  const [expanded,setExpanded]=useState(false);
  const scrollRef = useRef<ScrollBoxHandle>(null);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [showToolDetails, setShowToolDetails] = useState(false);
  const submittingRef = useRef(false);

  const [questionItemIdx, setQuestionItemIdx] = useState(0);
  const [questionOptionIdx, setQuestionOptionIdx] = useState(0);
  const [questionSelections, setQuestionSelections] = useState<Record<string, string[]>>({});
  const [questionCustomInputs, setQuestionCustomInputs] = useState<Record<string, string>>({});
  const [questionCustomMode, setQuestionCustomMode] = useState(false);

  const escCancelAtRef = useRef(0);

  const activeConv = useMemo(
    () => state.conversations.find(c => c.id === state.activeConversationId) ?? null,
    [state.conversations, state.activeConversationId],
  );
  const activeProject = useMemo(
    () =>
      state.projects.find(p => p.id === activeConv?.projectId) ??
      state.projects.find(p => p.id === state.activeProjectId) ??
      null,
    [state.projects, activeConv?.projectId, state.activeProjectId],
  );
  const activeProfile = useMemo(
    () =>
      state.profiles.find(p => p.id === (activeConv?.agentProfileId ?? state.selectedProfileId)) ??
      state.profiles[0] ??
      null,
    [state.profiles, activeConv?.agentProfileId, state.selectedProfileId],
  );
  const boundProjectNodeId =
    activeProject?.nodeId && activeProject.nodeId !== 'local' ? activeProject.nodeId : null;
  const boundRemoteNode = useMemo(
    () =>
      boundProjectNodeId
        ? (state.nodes.find(n => n.id === boundProjectNodeId) ?? null)
        : null,
    [state.nodes, boundProjectNodeId],
  );
  const nodeName = boundProjectNodeId
    ? (boundRemoteNode?.name ?? boundProjectNodeId)
    : '本机';
  const nodeStatus = boundProjectNodeId
    ? (boundRemoteNode?.status ?? 'connected')
    : '本机';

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

  const contentWidth = Math.max(24, columns - 4);
  const isRunning = Boolean(activeConv?.isRunning || state.isSending);
  const modelName = activeConv?.model ?? state.selectedModel ?? activeProfile?.model ?? 'default';
  const effortName =
    activeConv?.reasoningEffort ?? state.selectedReasoningEffort ?? activeProfile?.reasoningEffort ?? 'standard';
  const version = state.daemonStatus?.version ?? '0.4.0';

  const swarmStats = useMemo(() => {
    const snap = state.swarmSnapshot;
    if (!snap) return null;
    const working = snap.members.filter(m => m.state === 'working').length;
    const waiting = snap.members.filter(
      m => m.state === 'waiting' || m.state === 'waiting_for_user' || m.state === 'queued',
    ).length;
    const failed = snap.members.filter(m => m.state === 'failed' || Boolean(m.lastError)).length;
    return { title: snap.title || 'Swarm', working, waiting, failed, total: snap.members.length };
  }, [state.swarmSnapshot]);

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

  const handleExtraKey = (input: string, key: Key, event: InputEvent): boolean => {
    if (activeApproval && key.ctrl && !key.meta) {
      if (input === 'y') {
        void actions.decideApproval(activeApproval.operationId, true);
        return true;
      }
      if (input === 'n') {
        void actions.decideApproval(activeApproval.operationId, false);
        return true;
      }
    }

    if (key.ctrl && key.shift && input.toLowerCase() === 't') {
      actions.toggleSessionPlan?.();
      return true;
    }
    if (key.ctrl && !key.meta && input === 'p') {
      setContextExpanded(prev => !prev);
      return true;
    }
    if (key.ctrl && !key.meta && input === 't') {
      setShowToolDetails(prev => !prev);
      return true;
    }

    if (key.ctrl && !key.meta && input === 'x' && state.interjections.length > 0) {
      const last = state.interjections[state.interjections.length - 1];
      if (last) void actions.interjectionAction(last.id, 'cancel');
      return true;
    }

    if (key.pageUp) {
      scrollRef.current?.scrollBy(-Math.max(3, Math.floor(rows / 3)));
      return true;
    }
    if (key.pageDown) {
      scrollRef.current?.scrollBy(Math.max(3, Math.floor(rows / 3)));
      return true;
    }

    if (activeQuestion && draft.length === 0) {
      if (effectiveCustomMode) {
        if (event.isPasted || key.isPasted) {
          if (input) {
            const pastedInline = input.replace(/\r\n?/g, ' ');
            setQuestionCustomInputs(prev => ({
              ...prev,
              [currentCustomKey]: (prev[currentCustomKey] ?? '') + pastedInline,
            }));
          }
          return true;
        }
        if (key.escape) {
          if (questionCustomMode && currentQuestionItem && currentQuestionItem.options.length > 0) {
            setQuestionCustomMode(false);
          } else {
            void actions.cancelQuestion(activeQuestion.id);
          }
          return true;
        }
        if (key.return) {
          const trimmed = currentCustomDraft.trim();
          if (trimmed) {
            const existingSel = currentQuestionItem
              ? (questionSelections[currentQuestionItem.id] ?? [])
              : [];
            submitQuestionItem(activeQuestion, existingSel, trimmed);
          }
          return true;
        }
        if (key.backspace || key.delete) {
          setQuestionCustomInputs(prev => {
            const chars = Array.from(prev[currentCustomKey] ?? '');
            chars.pop();
            return { ...prev, [currentCustomKey]: chars.join('') };
          });
          return true;
        }
        if (input && !isModifiedKey(key) && !key.escape) {
          setQuestionCustomInputs(prev => ({
            ...prev,
            [currentCustomKey]: (prev[currentCustomKey] ?? '') + input,
          }));
          return true;
        }
        return true;
      }

      if (key.escape) {
        setQuestionItemIdx(0);
        setQuestionOptionIdx(0);
        setQuestionSelections({});
        setQuestionCustomInputs({});
        void actions.cancelQuestion(activeQuestion.id);
        return true;
      }
      if (currentQuestionItem) {
        const optCount = currentQuestionItem.options.length;
        if (optCount > 0 && !isModifiedKey(key) && !key.escape) {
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
              return true;
            }
          }
          if (key.upArrow) {
            setQuestionOptionIdx(prev => (prev - 1 + optCount) % optCount);
            return true;
          }
          if (key.downArrow) {
            setQuestionOptionIdx(prev => (prev + 1) % optCount);
            return true;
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
            return true;
          }
          if (key.return) {
            const existing = questionSelections[currentQuestionItem.id] ?? [];
            if (currentQuestionItem.multiSelect && existing.length > 0) {
              submitQuestionItem(activeQuestion, existing);
            } else {
              const opt = currentQuestionItem.options[clampIndex(questionOptionIdx, optCount)];
              if (opt) submitQuestionItem(activeQuestion, [opt.label]);
            }
            return true;
          }
        }
        if (input === 'c' && !isModifiedKey(key) && !key.escape && customAllowed) {
          setQuestionCustomMode(true);
          return true;
        }
      }
    }

    return false;
  };

  const handlePaste = (text: string): boolean => {
    if (activeQuestion && draft.length === 0 && effectiveCustomMode) {
      const pastedInline = text.replace(/\r\n?/g, ' ');
      setQuestionCustomInputs(prev => ({
        ...prev,
        [currentCustomKey]: (prev[currentCustomKey] ?? '') + pastedInline,
      }));
      return true;
    }
    return false;
  };

  const handleClearDraft = () => {
    if (editingInterjectionId) {
      setEditingInterjectionId(null);
    }
  };

  const handleEscapeWhenEmpty = () => {
    if (editingInterjectionId) {
      setEditingInterjectionId(null);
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
  };

  const handleUpEditInterjection = () => {
    if (state.interjections.length === 0) return;
    const last = state.interjections[state.interjections.length - 1]!;
    setEditingInterjectionId(last.id);
    setDraft(last.text);
  };

  const reportInputError = React.useCallback((message: string) => actions.showToast(message, 'warn'), [actions]);
  const attachments = React.useContext(AttachmentDraft);
  const inputHistory = useMemo(() => [...new Set(state.messages
    .filter(m => m.role === 'user' && m.text.trim())
    .map(m => m.text).reverse())], [state.messages]);

  const handleSubmit = (trimmed: string, mode: 'auto' | 'queue' = 'auto') => {
    if (submittingRef.current) return;
    if (editingInterjectionId) {
      const targetId = editingInterjectionId;
      const submittedText = draft;
      submittingRef.current = true;
      void actions
        .interjectionAction(targetId, 'edit', trimmed)
        .then(() => {
          setEditingInterjectionId(null);
          setDraft(prev => (prev === submittedText ? '' : prev));
        })
        .catch(error => actions.showToast(String(error), 'error'))
        .finally(() => {
          submittingRef.current = false;
        });
      return;
    }

    if (!isRunning && !activeConv) {
      onRequestNewSession(trimmed);
      return;
    }

    const submittedText = draft;
    submittingRef.current = true;
    const promise = isRunning ? actions.interject(trimmed, mode, attachments.files) : actions.sendMessage(trimmed, attachments.files);
    void promise
      .then(() => {
        attachments.remove(attachments.files);
        setDraft(prev => (prev === submittedText ? '' : prev));
      })
      .catch(error => actions.showToast(String(error), 'error'))
      .finally(() => {
        submittingRef.current = false;
      });
  };

  const connWarn =
    state.connectionPhase === 'reconnecting'
      ? '重连中'
      : state.connectionPhase === 'error' || state.connectionPhase === 'disconnected'
        ? '连接异常'
        : null;

  const showExtras = rows >= 16 && !activeQuestion;
  const taskPlan = state.sessionPlan ?? null;
  const taskItems = taskPlan?.items ?? [];
  const taskDone = taskItems.filter(item => item.status === 'completed').length;
  const taskActive = taskItems.find(item => item.status === 'in_progress');
  const taskSummary = taskItems.length
    ? `Tasks ${taskDone}/${taskItems.length}${taskActive ? ` · ▸ ${taskActive.activeForm ?? taskActive.text}` : taskPlan?.title ? ` · ${taskPlan.title}` : ''}`
    : '';
  const showTaskStrip = showExtras && taskItems.length > 0;
  const taskStripLimit = Math.max(2, rows - 12);
  const taskExpandedCount = showTaskStrip && state.sessionPlanOpen
    ? Math.min(taskItems.length, taskStripLimit)
    : 0;
  const taskOverflow = showTaskStrip && state.sessionPlanOpen && taskItems.length > taskStripLimit;
  const stripRows = (showExtras && swarmStats ? 1 : 0) +
    (showExtras && state.interjections.length ? 1 + Math.min(2, state.interjections.length) : 0) +
    (showTaskStrip ? 1 + taskExpandedCount + (taskOverflow ? 1 : 0) : 0) +
    (activeApproval ? 3 : 0);
  const optionRows = Math.max(1, rows - stripRows - 11);
  const promptRows = activeQuestion ? 3 : Math.max(3, rows - stripRows - 5);
  const liveToolCalls = state.messages
    .filter(m => m.role === 'tool')
    .flatMap(m => m.toolCalls ?? [])
    .slice(-3);
  const questionInputPrefix = currentQuestionItem?.secret ? '密钥输入: ' : '回复: ';
  const questionInputText = currentQuestionItem?.secret
    ? '*'.repeat(Array.from(currentCustomDraft).length)
    : currentCustomDraft;
  const questionInputWidth = Math.max(1, columns - 6);
  const questionInputCursor = {
    line: 0,
    column: Math.max(
      0,
      Math.min(
        questionInputWidth,
        stringWidth(`${questionInputPrefix}${questionInputText}▌`),
      ) - 1,
    ),
  };
  const questionCustomCursorActive = Boolean(
    activeQuestion && effectiveCustomMode && draft.length === 0,
  );
  const questionCursorRef = useInputCursor(
    isActive && questionCustomCursorActive,
    questionInputCursor.line,
    questionInputCursor.column,
  );

  return (
    <Box flexDirection="column" flexGrow={1} flexBasis={0} width={columns}>
      {!expanded && <>
      <ScrollBox
        ref={scrollRef}
        stickyScroll={true}
        flexBasis={0}
        flexGrow={1}
        flexDirection="column"
        paddingX={1}
      >
        {/* Scrollable Header (Screenshot 2 layout) */}
        <Box flexDirection="column" marginBottom={1}>
          {columns >= 78 ? (
            <Box flexDirection="row" gap={3} marginBottom={1}>
              <Box flexDirection="column" alignItems="center">
                <BrandArt variant="chat-logo" columns={columns} />
                <Text color={THEME.accentSoft}>多智能体接力编队</Text>
              </Box>
              <Box flexDirection="column">
                <Text color={THEME.accent}>◆ CrossNode v{version}</Text>
                <BrandArt variant="chat-wordmark" columns={columns} />
                <Text dim={true}>
                  {activeProfile ? `${activeProfile.name} · ` : ''}
                  {modelName} · {effortName} effort
                </Text>
                <Text dim={true}>{formatShortPath(activeProject?.root ?? state.cwd)}</Text>
                <Text dim={true}>
                  提示: / 命令 (/new · /agents · /projects) · Shift+Tab 思考强度 · Ctrl+S 蜂群
                </Text>
              </Box>
            </Box>
          ) : (
            <Box flexDirection="column" marginBottom={1}>
              <Text bold={true} color={THEME.accent}>
                ◆ CrossNode v{version} · {activeProfile?.name ?? 'Agent'} · {modelName} ({effortName})
              </Text>
              <Text dim={true}>{formatShortPath(activeProject?.root ?? state.cwd)}</Text>
            </Box>
          )}

          {/* Collapsible Context Summary Line (Ctrl+P) */}
          <Box flexDirection="column" onClick={() => setContextExpanded(prev => !prev)}>
            <Text dim={true}>
              {fitWidth(
                `${contextExpanded ? '▾ (Ctrl+P 收起)' : '▸ (Ctrl+P 展开)'} 项目 ${activeProject?.name ?? '未绑定'} · 节点 ${nodeName} · 主 Agent ${activeProfile?.name ?? '未选择'} · Swarm ${swarmStats ? `${swarmStats.working}运行/${swarmStats.total}成员` : '无'}`,
                contentWidth,
              )}
            </Text>
            {contextExpanded ? (
              <Box flexDirection="column" paddingLeft={2}>
                <Text dim={true}>
                  路径：{formatShortPath(activeProject?.root ?? state.cwd)} · 会话：{activeConv?.title || '未命名'}
                </Text>
                <Text dim={true}>
                  主 Agent：{activeProfile?.name ?? '—'} ({activeProfile?.provider ?? '—'}) · 模型：{modelName} ({effortName}) · 节点：{nodeStatus}
                </Text>
                <Text dim={true}>
                  蜂群：{swarmStats ? `${swarmStats.title} (${swarmStats.working} 运行 · ${swarmStats.waiting} 等待 · ${swarmStats.failed} 失败)` : '当前无活跃 Swarm'} · 后台任务：{state.backgroundRuns.length}
                </Text>
              </Box>
            ) : null}
          </Box>
        </Box>

        {/* Messages */}
        {state.messages.map(msg => {
          if (msg.role === 'user') {
            return (
              <Box key={msg.id} flexDirection="row" gap={1} marginBottom={1}>
                <Text bold={true} color={THEME.userText}>
                  ❯
                </Text>
                <Box flexGrow={1}>
                  <Text color={THEME.userText}>{[msg.text, ...(msg.attachmentNames ?? []).map(name => '📎 ' + name)].filter(Boolean).join('\n')}</Text>
                </Box>
              </Box>
            );
          }
          if (msg.role === 'tool') return null;

          const toolCalls = msg.toolCalls ?? [];
          const fileChanges = msg.fileChanges ?? [];
          const hasToolActivity = toolCalls.length > 0 || fileChanges.length > 0;
          const failedTools = toolCalls.filter(tc => tc.status === 'failed').length;
          const streamingTurn = msg.status === 'streaming';
          const summaryParts: string[] = [];
          if (toolCalls.length > 0) summaryParts.push(`${toolCalls.length} 次工具调用`);
          if (fileChanges.length > 0) summaryParts.push(`${fileChanges.length} 个文件改动`);
          const summaryCore = summaryParts.join(' · ');
          const failureSuffix = failedTools > 0 ? ` · ${failedTools} 失败` : '';
          const summaryPrefix = showToolDetails ? '▾ ' : '▸ ';
          const summaryHint = showToolDetails ? '  (Ctrl+T 收起)' : '  (Ctrl+T 展开)';
          const summaryCoreBudget = Math.max(
            4,
            contentWidth -
              stringWidth(summaryPrefix) -
              stringWidth(summaryHint) -
              stringWidth(failureSuffix),
          );
          const summaryLine =
            `${summaryPrefix}${fitWidth(summaryCore, summaryCoreBudget)}${summaryHint}`;
          const streamingTools = toolCalls.slice(-3);

          return (
            <Box key={msg.id} flexDirection="column" marginBottom={1}>
              {streamingTurn && hasToolActivity ? (
                <Box flexDirection="column" marginBottom={msg.text ? 1 : 0}>
                  {streamingTools.map(tc => (
                    <Box key={tc.id} flexDirection="row" gap={1}>
                      <Text color={statusToneColor(tc.status)}>{statusDot(tc.status)}</Text>
                      <Text dim={true} wrap="truncate-end">
                        {fitWidth(
                          `${tc.name}${tc.summary ? ` · ${tc.summary}` : ''}`,
                          Math.max(12, contentWidth - 2),
                        )}
                      </Text>
                    </Box>
                  ))}
                </Box>
              ) : null}
              {!streamingTurn && hasToolActivity ? (
                showToolDetails ? (
                  <Box flexDirection="column" marginBottom={msg.text ? 1 : 0}>
                    <Box flexDirection="row" onClick={() => setShowToolDetails(prev => !prev)}>
                      <Text dim={true} wrap="truncate-end">{summaryLine}</Text>
                      {failedTools > 0 ? (
                        <Text color={THEME.coral}>{failureSuffix}</Text>
                      ) : null}
                    </Box>
                    {toolCalls.length > 0 ? (
                      <Box flexDirection="column" marginTop={1}>
                        {toolCalls.map(tc => (
                          <Box
                            key={tc.id}
                            flexDirection="column"
                            onClick={() => setShowToolDetails(prev => !prev)}
                          >
                            <Box flexDirection="row" gap={1}>
                              <Text color={statusToneColor(tc.status)}>{statusDot(tc.status)}</Text>
                              <Text bold={true}>{tc.name}</Text>
                              {tc.summary ? (
                                <Text dim={true}>
                                  {fitWidth(tc.summary, Math.max(12, contentWidth - 26))}
                                </Text>
                              ) : null}
                            </Box>
                            <Box paddingLeft={2} flexDirection="column">
                              {tc.inputPreview ? (
                                <Text dim={true}>
                                  in: {fitWidth(tc.inputPreview, Math.max(16, contentWidth - 8))}
                                </Text>
                              ) : null}
                              {tc.outputPreview ? (
                                <Text>
                                  out: {fitWidth(tc.outputPreview, Math.max(16, contentWidth - 8))}
                                </Text>
                              ) : null}
                              {tc.diffText ? (
                                <Ansi>{renderDiffAnsi(tc.diffText, Math.max(16, contentWidth - 4))}</Ansi>
                              ) : null}
                            </Box>
                          </Box>
                        ))}
                      </Box>
                    ) : null}
                    {fileChanges.length > 0 ? (
                      <Box flexDirection="column" marginTop={1}>
                        {fileChanges.map((change, index) => (
                          <Box key={`${change.path}:${index}`} flexDirection="row" gap={1}>
                            <Text color={THEME.cyan}>±</Text>
                            <Text wrap="truncate-end">
                              {fitWidth(change.path, Math.max(12, contentWidth - 24))}
                            </Text>
                            {typeof change.added === 'number' ? (
                              <Text color={THEME.emerald}>+{change.added}</Text>
                            ) : null}
                            {typeof change.removed === 'number' ? (
                              <Text color={THEME.coral}>-{change.removed}</Text>
                            ) : null}
                            {change.status ? <Text dim={true}>{change.status}</Text> : null}
                          </Box>
                        ))}
                      </Box>
                    ) : null}
                  </Box>
                ) : (
                  <Box
                    flexDirection="row"
                    marginBottom={msg.text ? 1 : 0}
                    onClick={() => setShowToolDetails(prev => !prev)}
                  >
                    <Text dim={true} wrap="truncate-end">{summaryLine}</Text>
                    {failedTools > 0 ? (
                      <Text color={THEME.coral}>{failureSuffix}</Text>
                    ) : null}
                  </Box>
                )
              ) : null}
              {msg.text ? (
                <Box flexDirection="column">
                  <Ansi>{renderMarkdownAnsi(msg.text, contentWidth)}</Ansi>
                </Box>
              ) : null}
              {msg.error ? <Text color={THEME.coral}>✕ {msg.error}</Text> : null}
            </Box>
          );
        })}

        {/* Streaming reply */}
        {(state.streamingText || state.streamingActivity || isRunning) && activeConv ? (
          <Box flexDirection="column" marginBottom={1}>
            <Box flexDirection="row" gap={1}>
              <Text color={THEME.emerald}>●</Text>
              <Text color={THEME.amber}>
                {fitWidth(state.streamingActivity || '正在思考...', Math.max(16, contentWidth - 8))}
              </Text>
            </Box>
            {liveToolCalls.map(tc => (
              <Box key={tc.id} flexDirection="row" gap={1}>
                <Text color={statusToneColor(tc.status)}>{statusDot(tc.status)}</Text>
                <Text dim={true} wrap="truncate-end">
                  {fitWidth(
                    `${tc.name}${tc.summary ? ` · ${tc.summary}` : ''}`,
                    Math.max(12, contentWidth - 2),
                  )}
                </Text>
              </Box>
            ))}
            {state.streamingText ? (
              <Ansi>{renderMarkdownAnsi(state.streamingText, contentWidth)}</Ansi>
            ) : null}
          </Box>
        ) : null}
      </ScrollBox>

      {/* On-demand Swarm pulse strip */}
      {showExtras && swarmStats ? (() => {
        const pulsePair = fitHeaderPair(
          `🐝 Swarm「${swarmStats.title}」· ${swarmStats.working} 运行中 · ${swarmStats.waiting} 等待${swarmStats.failed > 0 ? ` · ${swarmStats.failed} 失败` : ''}`,
          '[Ctrl+S 打开蜂群]',
          Math.max(20, columns - 2),
        );
        return (
          <Box
            flexShrink={0}
            paddingX={1}
            flexDirection="row"
            justifyContent="space-between"
            gap={1}
            onClick={() => actions.setView('swarm_overview')}
          >
            <Text color={swarmStats.failed > 0 ? THEME.coral : THEME.plum} wrap="truncate-end">
              {pulsePair.left}
            </Text>
            <Text dim={true} wrap="truncate-end">
              {pulsePair.right}
            </Text>
          </Box>
        );
      })() : null}

      {/* On-demand Pending Approval strip */}
      {activeApproval ? (() => {
        const approvalPair = fitHeaderPair(
          `⚠ 审批: ${activeApproval.summary}`,
          '[Ctrl+Y] 批准 · [Ctrl+N] 拒绝',
          Math.max(20, columns - 6),
        );
        return (
          <Box
            flexShrink={0}
            borderStyle="round"
            borderColor={THEME.amber}
            marginX={1}
            paddingX={1}
            flexDirection="row"
            justifyContent="space-between"
            gap={1}
          >
            <Text color={THEME.amber} wrap="truncate-end">
              {approvalPair.left}
            </Text>
            <Text dim={true} wrap="truncate-end">
              {approvalPair.right}
            </Text>
          </Box>
        );
      })() : null}

      {/* On-demand Pending Question / Elicitation dock */}
      {activeQuestion ? (() => {
        const qHdr = fitHeaderPair(
          `? ${activeQuestion.title || '待确认问题'}${activeQuestion.items.length > 0 ? ` (${safeQuestionItemIdx + 1}/${activeQuestion.items.length})` : ''}`,
          effectiveCustomMode
            ? 'Enter 提交 · Esc 返回/取消'
            : customAllowed
              ? '1-9 选择 · c 自填 · Esc 取消'
              : '1-9 选择 · Esc 取消',
          Math.max(20, columns - 6),
        );
        return (
          <Box
            flexShrink={0}
            borderStyle="round"
            borderColor={THEME.amber}
            marginX={1}
            paddingX={1}
            flexDirection="column"
          >
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text bold={true} color={THEME.amber} wrap="truncate-end">
                {qHdr.left}
              </Text>
              <Text dim={true} wrap="truncate-end">
                {qHdr.right}
              </Text>
            </Box>
          {currentQuestionItem ? (
            <Text bold={true}>{fitWidth(currentQuestionItem.question, contentWidth - 2)}</Text>
          ) : activeQuestion.prompt ? (
            <Text bold={true}>{fitWidth(activeQuestion.prompt, contentWidth - 2)}</Text>
          ) : null}
          {effectiveCustomMode ? (
            <Text ref={questionCursorRef} color={THEME.cyan} wrap="truncate-start">
              {currentQuestionItem?.secret ? '密钥输入: ' : '回复: '}
              {currentQuestionItem?.secret
                ? '*'.repeat(Array.from(currentCustomDraft).length)
                : currentCustomDraft}
              {chalk.hex(THEME.accent)('▌')}
            </Text>
          ) : currentQuestionItem ? (
            <>
              {visibleRows(currentQuestionItem.options, clampIndex(questionOptionIdx, currentQuestionItem.options.length), optionRows).map(({ item: opt, idx }) => {
                const picked = (questionSelections[currentQuestionItem.id] ?? []).includes(opt.label);
                const highlighted =
                  idx === clampIndex(questionOptionIdx, currentQuestionItem.options.length);
                return (
                  <Box key={opt.label} height={1} flexDirection="row" gap={1}>
                    <Text
                      wrap="truncate-end"
                      bold={highlighted}
                      color={highlighted ? THEME.accent : picked ? THEME.emerald : undefined}
                    >
                      {highlighted ? '▸' : ' '} [{idx + 1}] {picked ? '✓ ' : ''}
                      {opt.label}
                    </Text>
                    {opt.description ? (
                      <Text dim={true} wrap="truncate-end">
                        — {fitWidth(opt.description, Math.max(10, contentWidth - 28))}
                      </Text>
                    ) : null}
                  </Box>
                );
              })}
              {questionCustomInputs[currentQuestionItem.id] ? (
                <Text dim={true}>
                  已填:{' '}
                  {currentQuestionItem.secret
                    ? '*'.repeat(Array.from(questionCustomInputs[currentQuestionItem.id]!).length)
                    : fitWidth(questionCustomInputs[currentQuestionItem.id]!, contentWidth - 12)}
                </Text>
              ) : null}
            </>
          ) : null}
        </Box>
        );
      })() : null}

      {/* On-demand Session Task List strip */}
      {showTaskStrip ? (() => {
        const taskPair = fitHeaderPair(
          taskSummary,
          state.sessionPlanOpen ? '[Ctrl+Shift+T / /tasks 收起]' : '[Ctrl+Shift+T / /tasks 展开]',
          Math.max(20, columns - 4),
        );
        return (
          <Box
            flexShrink={0}
            marginX={1}
            paddingX={1}
            flexDirection="column"
            onClick={() => actions.toggleSessionPlan?.()}
          >
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text color={THEME.cyan} wrap="truncate-end">
                {taskPair.left}
              </Text>
              <Text dim={true} wrap="truncate-end">
                {taskPair.right}
              </Text>
            </Box>
            {state.sessionPlanOpen
              ? taskItems.slice(0, taskExpandedCount).map((item, idx) => {
                  const symbol =
                    item.status === 'completed'
                      ? '✓'
                      : item.status === 'in_progress'
                        ? '▸'
                        : item.status === 'pending'
                          ? '○'
                          : '×';
                  const color =
                    item.status === 'completed'
                      ? THEME.emerald
                      : item.status === 'in_progress'
                        ? THEME.accent
                        : item.status === 'failed'
                          ? THEME.coral
                          : THEME.muted;
                  const label =
                    item.status === 'in_progress' && item.activeForm
                      ? item.activeForm
                      : item.text;
                  return (
                    <Text key={item.id ?? idx} color={color} wrap="truncate-end">
                      {fitWidth(`  ${symbol} ${label}`, contentWidth)}
                    </Text>
                  );
                })
              : null}
            {taskOverflow ? (
              <Text dim={true} wrap="truncate-end">
                {fitWidth(`  … 还有 ${taskItems.length - taskExpandedCount} 项`, contentWidth)}
              </Text>
            ) : null}
          </Box>
        );
      })() : null}

      {/* On-demand Interjection Queue strip */}
      {showExtras && state.interjections.length > 0 ? (() => {
        const ijHdr = fitHeaderPair(
          `插话队列 (${state.interjections.length})`,
          '↑ 编辑末条 · Ctrl+X 取消',
          Math.max(20, columns - 4),
        );
        return (
          <Box flexShrink={0} marginX={1} paddingX={1} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text color={THEME.cyan} wrap="truncate-end">
                {ijHdr.left}
              </Text>
              <Text dim={true} wrap="truncate-end">
                {ijHdr.right}
              </Text>
            </Box>
            {state.interjections.slice(-2).map((item, idx) => (
              <Text key={item.id} dim={true}>
                {fitWidth(`  #${idx + 1} [${item.mode === 'queue' ? '下一轮 · ' : ''}${item.status}] ${item.attachmentNames?.length ? '📎 ' + item.attachmentNames.join(', ') + ' ' : ''}${item.text}`, contentWidth)}
              </Text>
            ))}
          </Box>
        );
      })() : null}

      </>}
      {/* Bottom full-width rounded PromptBox + 1-line dst footer */}
      <Box flexDirection="column" flexShrink={0} paddingX={1}>
        <PromptBox
            vim={vim}
          value={draft}
          onChange={setDraft}
          onCommandError={reportInputError}
          key={JSON.stringify([state.activeConversationId, editingInterjectionId])}
          history={activeQuestion || editingInterjectionId ? undefined : inputHistory}
          listFiles={activeQuestion || editingInterjectionId ? undefined : actions.listPromptFiles}
          allowFiles={!activeQuestion && !editingInterjectionId}
          canQueue={isRunning && !editingInterjectionId && !activeQuestion}
          onSubmit={handleSubmit}
          commands={commands}
          popupPosition="above"
          width={Math.max(1, columns - 2)}
          expanded={expanded}
          onExpand={setExpanded}
          maxRows={expanded?rows:promptRows}
          placeholder={
            editingInterjectionId
              ? '编辑插话内容，Enter 保存，Esc 取消...'
              : isRunning
                ? 'Enter 自动投递 · Tab 排到下一轮 · Esc×2 取消回复'
                : '说点什么，或输入 / 看命令...'
          }
          borderColor={editingInterjectionId ? THEME.cyan : THEME.border}
          isActive={isActive}
          declareCursor={!questionCustomCursorActive}
          onEscapeWhenEmpty={handleEscapeWhenEmpty}
          onClearDraft={handleClearDraft}
          onPaste={handlePaste}
          onUpAtTopEmpty={state.interjections.length && !editingInterjectionId ? handleUpEditInterjection : undefined}
          onExtraKey={handleExtraKey}
        />

        {!expanded && <>
        <Box flexDirection="row" paddingX={1} height={1} flexShrink={0}>
          <ContextBar usage={state.contextUsage} width={Math.max(1, columns - 4)} />
        </Box>

        <Box flexDirection="row" paddingX={1}>
          <ModelEffortControls
            modelName={modelName}
            effortName={effortName}
            columns={columns}
            onOpenModelPicker={onOpenModelPicker}
            onCycleEffort={() => void actions.cycleReasoningEffort()}
          />
        </Box>

        {(() => {
          const footerStatus = [
            boundProjectNodeId ? nodeName : null,
            state.backgroundRuns.length > 0 ? `后台 ${state.backgroundRuns.length} (/bg)` : null,
            connWarn,
            'Ctrl+S 蜂群',
          ]
            .filter(Boolean)
            .join(' · ');
          const footerPair = fitHeaderPair(
            `${activeProfile ? `${activeProfile.name} · ` : ''}${formatShortPath(activeProject?.root ?? state.cwd)}`,
            footerStatus,
            Math.max(20, columns - 4),
          );
          return (
            <Box flexDirection="row" justifyContent="space-between" paddingX={1} gap={1}>
              <Text dim={true} wrap="truncate-end">
                {footerPair.left}
              </Text>
              <Text dim={true} wrap="truncate-end">
                {footerPair.right}
              </Text>
            </Box>
          );
        })()}
        </>}
      </Box>
    </Box>
  );
}
