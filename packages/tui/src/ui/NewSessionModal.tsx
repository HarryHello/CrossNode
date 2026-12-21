import { AttachmentDraft } from './AttachmentDraft.ts';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from '../ui-engine.js';
import type { TuiActions, TuiProject, TuiState } from '../core/types.js';
import { THEME, visibleRows, clampIndex, fitHeaderPair, fitWidth, formatShortPath, isModifiedKey } from './theme.js';

type ProjectChoice =
  | { kind: 'project'; project: TuiProject; label: string; detail: string }
  | { kind: 'create_cwd'; label: string; detail: string }
  | { kind: 'no_folder'; label: string; detail: string };

export interface NewSessionModalProps {
  state: TuiState;
  actions: TuiActions;
  stagedPrompt: string | null;
  columns: number;
  rows: number;
  isActive: boolean;
  onCancel: () => void;
  onSubmitted: () => void;
  onOpenRegisterAgent: () => void;
}

const DEFAULT_EFFORTS = ['low', 'medium', 'high', 'max'] as const;

export function NewSessionModal({
  state,
  actions,
  stagedPrompt,
  columns,
  rows,
  isActive,
  onCancel,
  onSubmitted,
  onOpenRegisterAgent,
}: NewSessionModalProps): React.JSX.Element {
  const needsProjectPick =
    state.cwdResolution.kind === 'ambiguous' && !state.activeProjectId;

  const [step, setStep] = useState<'project' | 'agent'>(() =>
    needsProjectPick ? 'project' : 'agent',
  );
  const [projectChoiceIdx, setProjectChoiceIdx] = useState(0);
  const [chosenProject, setChosenProject] = useState<ProjectChoice | null>(() => {
    if (state.activeProjectId) {
      const active = state.projects.find(p => p.id === state.activeProjectId);
      if (active) {
        return {
          kind: 'project',
          project: active,
          label: active.name,
          detail: formatShortPath(active.root),
        };
      }
    }
    if (state.cwdResolution.kind === 'exact_single' && state.cwdResolution.exactProject) {
      const exact = state.cwdResolution.exactProject;
      return {
        kind: 'project',
        project: exact,
        label: exact.name,
        detail: formatShortPath(exact.root),
      };
    }
    if (state.cwdResolution.kind === 'none') {
      return {
        kind: 'create_cwd',
        label: `新建项目「${state.cwd.split('/').pop() || state.cwd}」`,
        detail: formatShortPath(state.cwd),
      };
    }
    return null;
  });

  const enabledProfiles = useMemo(
    () => state.profiles.filter(p => p.enabled !== false),
    [state.profiles],
  );
  const [agentIdx, setAgentIdx] = useState(() => {
    const idx = enabledProfiles.findIndex(p => p.id === state.selectedProfileId);
    return idx >= 0 ? idx : 0;
  });
  const [selectedModel, setSelectedModel] = useState<string | null>(state.selectedModel);
  const [selectedEffort, setSelectedEffort] = useState<string | null>(
    state.selectedReasoningEffort,
  );
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const projectChoices = useMemo<ProjectChoice[]>(() => {
    const list: ProjectChoice[] = [];
    const seenIds = new Set<string>();
    for (const p of state.cwdResolution.matchingProjects) {
      seenIds.add(p.id);
      const wtTag = (p.activeWorktreeCount ?? 0) > 0 ? ` · ${p.activeWorktreeCount} 工作区` : '';
      list.push({
        kind: 'project',
        project: p,
        label: `${p.name}（匹配当前目录${wtTag}）`,
        detail: formatShortPath(p.root),
      });
    }
    if (!state.cwdResolution.exactProject) {
      list.push({
        kind: 'create_cwd',
        label: `+ 以当前目录新建项目「${state.cwd.split('/').pop() || state.cwd}」`,
        detail: formatShortPath(state.cwd),
      });
    }
    const noFolder = state.projects.find(p => p.noFolder);
    list.push(
      noFolder
        ? {
            kind: 'project',
            project: noFolder,
            label: `${noFolder.name}（内置无目录项目）`,
            detail: formatShortPath(noFolder.root),
          }
        : {
            kind: 'no_folder',
            label: 'No folder（内置无目录项目）',
            detail: '~/Crossnode/No folder',
          },
    );
    for (const p of state.projects) {
      if (seenIds.has(p.id) || p.noFolder) continue;
      list.push({
        kind: 'project',
        project: p,
        label: p.name,
        detail: formatShortPath(p.root),
      });
    }
    return list;
  }, [state.cwd, state.cwdResolution, state.projects]);

  const totalAgentRows = enabledProfiles.length + 1; // +1 for "+ 注册新 Agent 成员"
  const safeAgentIdx = clampIndex(agentIdx, totalAgentRows);
  const isRegisterRow = safeAgentIdx === enabledProfiles.length;
  const activeProfile = isRegisterRow ? null : (enabledProfiles[safeAgentIdx] ?? null);

  const availableModels = useMemo(
    () => (activeProfile ? (state.modelsByProfile[activeProfile.id] ?? []) : []),
    [activeProfile, state.modelsByProfile],
  );

  // Preload models for currently highlighted Agent Profile
  useEffect(() => {
    if (!isActive || !activeProfile) return;
    if (!state.modelsByProfile[activeProfile.id]) {
      void actions.loadProfileModels(activeProfile.id, false);
    }
  }, [isActive, activeProfile, state.modelsByProfile, actions]);

  // Sync default model & effort when moving across Agent Profiles
  const lastProfileIdRef = useRef<string | null>(activeProfile?.id ?? null);
  useEffect(() => {
    if (!activeProfile) return;
    if (lastProfileIdRef.current !== activeProfile.id) {
      lastProfileIdRef.current = activeProfile.id;
      setSelectedModel(activeProfile.model ?? null);
      setSelectedEffort(activeProfile.reasoningEffort ?? null);
    }
  }, [activeProfile]);

  const effectiveModel = selectedModel ?? activeProfile?.model ?? availableModels[0]?.id ?? '';
  const modelMeta = availableModels.find(m => m.id === effectiveModel);
  const effortChoices = useMemo(
    () =>
      modelMeta?.reasoningEfforts && modelMeta.reasoningEfforts.length > 0
        ? modelMeta.reasoningEfforts
        : [...DEFAULT_EFFORTS],
    [modelMeta],
  );
  const effectiveEffort =
    selectedEffort ??
    activeProfile?.reasoningEffort ??
    modelMeta?.defaultReasoningEffort ??
    effortChoices[0] ??
    'medium';

  const cycleModel = (dir: -1 | 1) => {
    if (availableModels.length === 0) return;
    const idx = availableModels.findIndex(m => m.id === effectiveModel);
    const nextIdx =
      idx < 0 ? 0 : (idx + dir + availableModels.length) % availableModels.length;
    const picked = availableModels[nextIdx];
    if (picked) {
      setSelectedModel(picked.id);
      if (picked.defaultReasoningEffort) {
        setSelectedEffort(picked.defaultReasoningEffort);
      }
    }
  };

  const cycleEffort = () => {
    const idx = effortChoices.indexOf(effectiveEffort);
    const next = effortChoices[(idx + 1) % effortChoices.length];
    if (next) setSelectedEffort(next);
  };

  const {files} = React.useContext(AttachmentDraft);
  const confirmCreate = () => {
    if (submittingRef.current || !activeProfile) return;
    const target = chosenProject ?? projectChoices[0];
    submittingRef.current = true;
    setSubmitting(true);
    void actions
      .createConversation({
        projectId: target?.kind === 'project' ? target.project.id : undefined,
        createCwdProject: target?.kind === 'create_cwd',
        useNoFolder: target?.kind === 'no_folder',
        profileId: activeProfile.id,
        model: effectiveModel || undefined,
        reasoningEffort: effectiveEffort || undefined,
        initialText: stagedPrompt ?? undefined,
        files: stagedPrompt !== null ? files : undefined,
      })
      .then(() => {
        onSubmitted();
      })
      .catch(error => actions.showToast(String(error), 'error'))
      .finally(() => {
        submittingRef.current = false;
        setSubmitting(false);
      });
  };

  useInput(
    (input, key, event) => {
      if (event.isPasted || key.isPasted) return;

      // Always handle Esc FIRST (vendored Ink sets key.meta=true on Esc).
      if (key.escape) {
        if (step === 'project' && chosenProject) {
          setStep('agent');
          return;
        }
        onCancel();
        return;
      }

      if (key.shift && key.tab && step === 'agent') {
        cycleEffort();
        return;
      }

      if (isModifiedKey(key)) return;

      if (step === 'project') {
        const safeIdx = clampIndex(projectChoiceIdx, projectChoices.length);
        if (key.upArrow || input === 'k') {
          setProjectChoiceIdx(prev => (prev - 1 + projectChoices.length) % projectChoices.length);
          return;
        }
        if (key.downArrow || input === 'j') {
          setProjectChoiceIdx(prev => (prev + 1) % projectChoices.length);
          return;
        }
        if (key.return) {
          const picked = projectChoices[safeIdx];
          if (picked) {
            setChosenProject(picked);
            setStep('agent');
          }
        }
        return;
      }

      // Step: Choose Main Agent + Model + Effort
      if (key.upArrow || input === 'k') {
        setAgentIdx(prev => (prev - 1 + totalAgentRows) % totalAgentRows);
        return;
      }
      if (key.downArrow || input === 'j') {
        setAgentIdx(prev => (prev + 1) % totalAgentRows);
        return;
      }
      if (input === 'p') {
        setStep('project');
        return;
      }
      if (!isRegisterRow) {
        if (key.leftArrow) {
          cycleModel(-1);
          return;
        }
        if (key.rightArrow || input === 'm') {
          cycleModel(1);
          return;
        }
        if (input === 'e') {
          cycleEffort();
          return;
        }
        if (input === 'r' && activeProfile) {
          void actions.loadProfileModels(activeProfile.id, true);
          return;
        }
      }
      if (key.return) {
        if (isRegisterRow) {
          onOpenRegisterAgent();
          return;
        }
        confirmCreate();
      }
    },
    { isActive },
  );

  const boxWidth = Math.max(1, Math.min(columns - 6, 84));
  const innerWidth = Math.max(1, boxWidth - 4);
  const maxListRows = Math.max(1, Math.min(10, rows - 14));
  const safeProjIdx = clampIndex(projectChoiceIdx, projectChoices.length);
  const projectSummary = chosenProject
    ? `${chosenProject.label} (${chosenProject.detail})`
    : state.cwdResolution.reason;
  const headerTitle =
    step === 'project'
      ? '新建会话 · 步骤 1/2 确认目标项目'
      : stagedPrompt !== null
        ? '新建会话 · 选择主 Agent 后发送'
        : '新建会话 · 选择主 Agent';
  const modalHeader = fitHeaderPair(headerTitle, 'Esc 取消', innerWidth);
  const projDetailMax = Math.min(24, Math.floor(innerWidth * 0.36));
  const projLabelMax = Math.max(12, innerWidth - projDetailMax - 2);
  const targetRow = fitHeaderPair(`目标项目: ${projectSummary}`, '[p 更换项目]', innerWidth);
  const agentDetailMax = Math.min(32, Math.floor(innerWidth * 0.46));
  const agentLabelMax = Math.max(12, innerWidth - agentDetailMax - 2);
  const summaryInner = Math.max(20, innerWidth - 4);
  const modelHintRight =
    availableModels.length > 1
      ? `←→ / m 切换 (${availableModels.length})`
      : 'r 刷新模型';
  const modelRow = fitHeaderPair(`模型: ${effectiveModel || '默认模型'}`, modelHintRight, summaryInner);
  const effortRow = fitHeaderPair(
    `思考力度: ${effectiveEffort}`,
    `e / Shift+Tab 切换 (${effortChoices.join('/')})`,
    summaryInner,
  );

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      width={columns}
      alignItems="center"
      justifyContent="center"
      paddingX={2}
    >
      <Box
        width={boxWidth}
        borderStyle="round"
        borderColor={THEME.accent}
        flexDirection="column"
        paddingX={1}
        paddingY={0}
      >
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold={true} color={THEME.accent} wrap="truncate-end">
            {modalHeader.left}
          </Text>
          <Text dim={true} wrap="truncate-end">
            {modalHeader.right}
          </Text>
        </Box>

        {stagedPrompt !== null ? (
          <Box marginTop={0} paddingX={0}>
            <Text color={THEME.amber}>暂存草稿: </Text>
            <Text>{fitWidth([files.length ? files.length + ' 个附件' : '', stagedPrompt].join(' ').trim(), innerWidth - 12)}</Text>
          </Box>
        ) : null}

        {step === 'project' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text dim={true}>{fitWidth(state.cwdResolution.reason, innerWidth)}</Text>
            <Box flexDirection="column" marginTop={1}>
              {visibleRows(projectChoices, safeProjIdx, maxListRows).map(({ item: choice, idx }) => {
                const selected = idx === safeProjIdx;
                return (
                  <Box
                    key={`${choice.kind}:${choice.label}:${idx}`}
                    flexDirection="row"
                    justifyContent="space-between"
                    onClick={() => {
                      setChosenProject(choice);
                      setStep('agent');
                    }}
                  >
                    <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                      {fitWidth(`${selected ? '▸ ' : '  '}${choice.label}`, projLabelMax)}
                    </Text>
                    <Text dim={true} wrap="truncate-end">
                      {fitWidth(choice.detail, projDetailMax)}
                    </Text>
                  </Box>
                );
              })}
            </Box>
            <Box marginTop={1}>
              <Text dim={true}>↑↓ 选择目标项目 · Enter 下一步（选主 Agent）· Esc 返回</Text>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text dim={true} wrap="truncate-end">
                {targetRow.left}
              </Text>
              <Box onClick={() => setStep('project')}>
                <Text color={THEME.cyan} wrap="truncate-end">
                  {targetRow.right}
                </Text>
              </Box>
            </Box>

            <Box flexDirection="column" marginTop={1}>
              {enabledProfiles.length === 0 ? (
                <Text color={THEME.amber}>
                  尚未注册任何 Agent 成员，请回车进入 /agents 扫描或手动注册。
                </Text>
              ) : null}
              {visibleRows(enabledProfiles, safeAgentIdx, maxListRows).map(({ item: profile, idx }) => {
                const selected = idx === safeAgentIdx;
                return (
                  <Box
                    key={profile.id}
                    flexDirection="row"
                    justifyContent="space-between"
                    onClick={() => setAgentIdx(idx)}
                  >
                    <Text bold={selected} color={selected ? THEME.accent : undefined} wrap="truncate-end">
                      {fitWidth(`${selected ? '▸ ' : '  '}${profile.name}`, agentLabelMax)}
                    </Text>
                    <Text dim={!selected} color={selected ? THEME.cyan : undefined} wrap="truncate-end">
                      {fitWidth(
                        `${profile.provider} · ${profile.model ?? 'default'} · ${profile.nodeId ?? 'local'}`,
                        agentDetailMax,
                      )}
                    </Text>
                  </Box>
                );
              })}
              <Box onClick={onOpenRegisterAgent}>
                <Text bold={isRegisterRow} color={isRegisterRow ? THEME.accent : THEME.cyan}>
                  {isRegisterRow ? '▸ ' : '  '}+ 注册或管理 Agent 成员 (/agents)
                </Text>
              </Box>
            </Box>

            {activeProfile ? (
              <Box
                flexDirection="column"
                marginTop={1}
                borderStyle="round"
                borderColor={THEME.border}
                paddingX={1}
              >
                <Box flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text bold={true} color={THEME.accent} wrap="truncate-end">
                    {modelRow.left}
                  </Text>
                  <Text dim={true} wrap="truncate-end">
                    {modelRow.right}
                  </Text>
                </Box>
                <Box flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text bold={true} color={THEME.cyan} wrap="truncate-end">
                    {effortRow.left}
                  </Text>
                  <Text dim={true} wrap="truncate-end">
                    {effortRow.right}
                  </Text>
                </Box>
              </Box>
            ) : null}

            <Box marginTop={1} flexDirection="row" justifyContent="space-between">
              <Text dim={true}>
                {submitting
                  ? '正在创建会话...'
                  : isRegisterRow
                    ? 'Enter 进入成员管理 (/agents) · Esc 取消'
                    : stagedPrompt !== null
                      ? 'Enter 创建会话并发送草稿 · ←→ 模型 · e 力度 · p 项目 · Esc 取消'
                      : 'Enter 创建空白会话 · ←→ 模型 · e 力度 · p 项目 · Esc 取消'}
              </Text>
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
}
