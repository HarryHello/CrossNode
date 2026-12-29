import { AttachmentDraft } from './AttachmentDraft.ts';
import { localFile, preview } from '../core/clipboard.ts';
import {sessionCommands} from '../core/session-commands.ts';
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
import type { OverlayKind, TuiStore } from '../core/types.js';
import { ChatView } from './ChatView.js';
import { LaunchpadView } from './LaunchpadView.js';
import { Overlays } from './Overlays.js';
import type { SlashCommandItem } from './PromptBox.js';
import { SwarmViews } from './SwarmViews.js';
import { THEME, fitWidth } from './theme.js';

export function App({
  store,
  onExit,
  initialOverlay,
  initialStagedPrompt,
}: {
  store: TuiStore;
  onExit: () => void;
  initialOverlay?: OverlayKind;
  initialStagedPrompt?: string | null;
}): React.JSX.Element {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { columns, rows } = useTerminalSize();
  const [modelPickerTargetMember, setModelPickerTargetMember] = useState<string | null>(null);
  const [stagedPrompt, setStagedPrompt] = useState<string | null>(initialStagedPrompt ?? null);
  const [returnToNewSessionAfterAgents, setReturnToNewSessionAfterAgents] = useState(false);
  const [vim,setVim]=useState(false);
  const [homeDraft, setHomeDraft] = useState(initialStagedPrompt ?? '');
  const appliedInitialOverlayRef = useRef(false);

  useEffect(() => {
    if (appliedInitialOverlayRef.current || !initialOverlay) return;
    appliedInitialOverlayRef.current = true;
    store.actions.setOverlay(initialOverlay);
    if (initialOverlay === 'quota_dashboard') {
      void store.actions.refreshDashboard(false);
    }
  }, [initialOverlay, store.actions]);
  const [draftsByConversation, setDraftsByConversation] = useState<Record<string, string>>({});
  const [editingInterjectionByConv, setEditingInterjectionByConv] = useState<Record<string, string>>(
    {},
  );
  const lastCtrlCRef = useRef(0);

  const draftKey = state.activeConversationId ?? '__default__';
  const [attachments, setAttachments] = useState<Record<string, File[]>>({});
  const fileKey = state.view === 'launchpad' ? '__home__' : draftKey;
  const draftFiles = useMemo(() => ({
    files: attachments[fileKey] ?? [],
    add: (files: File[]) => setAttachments(prev => ({
      ...prev, [fileKey]: [...(prev[fileKey] ?? []), ...files],
    })),
    remove: (files: File[]) => setAttachments(prev => ({
      ...prev, [fileKey]: (prev[fileKey] ?? []).filter(file => !files.includes(file)),
    })),
  }), [attachments, fileKey]);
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

  const handleRequestNewSession = useCallback(
    (stagedText?: string) => {
      setStagedPrompt(stagedText ?? null);
      setReturnToNewSessionAfterAgents(false);
      store.actions.setOverlay('new_session');
    },
    [store.actions],
  );

  const handleCancelNewSession = useCallback(() => {
    setStagedPrompt(null);
    setReturnToNewSessionAfterAgents(false);
    store.actions.setOverlay(null);
  }, [store.actions]);

  const handleNewSessionSubmitted = useCallback(() => {
    const sent = stagedPrompt;
    setStagedPrompt(null);
    setReturnToNewSessionAfterAgents(false);
    if (sent !== null) {
      draftFiles.remove(draftFiles.files);
      setHomeDraft(prev => (prev.trim() === sent.trim() ? '' : prev));
    }
  }, [stagedPrompt, draftFiles]);

  const handleOpenAgentsFromNewSession = useCallback(() => {
    setReturnToNewSessionAfterAgents(true);
    store.actions.setOverlay('agents_manager');
  }, [store.actions]);

  const handleCloseAgentsManager = useCallback(() => {
    if (returnToNewSessionAfterAgents) {
      setReturnToNewSessionAfterAgents(false);
      store.actions.setOverlay('new_session');
    } else {
      store.actions.setOverlay(null);
    }
  }, [returnToNewSessionAfterAgents, store.actions]);

  const profileRevision = state.profiles.find((p) => p.id === activeConv?.agentProfileId)?.revision;
  useEffect(() => {
    if (state.view === 'chat' && activeConv?.agentProfileId)
      void store.actions.loadControls(activeConv.id, activeConv.agentProfileId);
  }, [
    state.view,
    activeConv?.id,
    activeConv?.agentProfileId,
    activeConv?.model,
    profileRevision,
    store.actions,
  ]);

  const commands = useMemo<ReadonlyArray<SlashCommandItem>>(
    () => [
      {
        cmd: '/vim', desc: vim?'关闭 Vim 编辑模式':'开启 Vim 编辑模式', noArgs:true,
        run: ()=>setVim(prev=>!prev),
      },
      {
        cmd: '/attach', desc: '添加本机文件 <路径>', required: true,
        run: async path => {
          draftFiles.add([await localFile(path!)]);
          return true;
        },
      },
      {
        cmd: '/detach', desc: '移除附件 [编号，默认最后一个，all 全部]',
        run: async index => {
          if (index === 'all') draftFiles.remove(draftFiles.files);
          else {
            const file = draftFiles.files[Number(index ?? draftFiles.files.length) - 1];
            if (!file) throw Error('没有这个附件');
            draftFiles.remove([file]);
          }
          return true;
        },
      },
      {
        cmd: '/preview', desc: '预览图片 [附件编号，默认最后一个]',
        run: async index => {
          const file = draftFiles.files[Number(index ?? draftFiles.files.length) - 1];
          if (!file) throw Error('没有这个附件');
          await preview(file);
          return true;
        },
      },
      {
        cmd: '/new',
        aliases: ['/chat', '/clear'],
        desc: '新建对话（选择主 Agent 与模型）',
        run: () => handleRequestNewSession(undefined),
      },
      ...(state.view === 'chat'
        ? sessionCommands(state.controls)
            .filter((item) => item.name !== 'side')
            .map((item): SlashCommandItem => ({
              cmd: '/' + item.name,
              aliases: item.aliases?.map((alias) => '/' + alias),
              desc: item.description,
              required: item.required,
              noArgs: item.noArgs,
              run: (arg) => store.actions.runCommand(item.name, arg),
            }))
        : []),
      {
        cmd: '/side',
        desc: '旁路提问面板 · /side <问题> 快速提问',
        run: (argsText?: string) => store.actions.runCommand('side', argsText?.trim() ?? ''),
      },
      {
        cmd: '/tasks',
        desc: '展开或收起当前会话任务清单 (Ctrl+Shift+T)',
        run: () => {
          if (!state.sessionPlan || state.sessionPlan.items.length === 0) {
            store.actions.showToast('当前会话暂无任务清单', 'info');
            return;
          }
          store.actions.toggleSessionPlan?.();
        },
      },
      {
        cmd: '/plugins',
        aliases: ['/plugin'],
        desc: '插件与插件市场',
        run: () => store.actions.setOverlay('plugins'),
      },
      {
        cmd: '/archive',
        aliases: ['/archived'],
        desc: '查看与恢复已归档会话',
        run: () => store.actions.setOverlay('archive'),
      },
      {
        cmd: '/resume',
        aliases: ['/sessions', '/ls'],
        desc: '恢复或切换会话',
        run: (argsText?: string) => {
          const targetId = argsText?.trim();
          if (targetId) {
            store.actions.setOverlay(null);
            void store.actions.selectConversation(targetId, { targetView: 'chat' });
            return;
          }
          store.actions.setOverlay('session_picker');
        },
      },
      {
        cmd: '/projects',
        aliases: ['/project', '/proj'],
        desc: '管理与注册项目目录',
        run: (argsText?: string) => {
          const arg = argsText?.trim();
          if (arg?.startsWith('add ')) {
            const targetPath = arg.slice(4).trim();
            if (targetPath) {
              store.actions.setOverlay(null);
              void store.actions.registerProject(targetPath).then(() => {
                store.actions.showToast(`已注册项目: ${targetPath}`, 'success');
              });
              return;
            }
          }
          store.actions.setOverlay('project_manager');
        },
      },
      {
        cmd: '/agents',
        aliases: ['/members', '/profiles'],
        desc: '扫描、注册与管理 Agent 成员',
        run: () => {
          setReturnToNewSessionAfterAgents(false);
          store.actions.setOverlay('agents_manager');
        },
      },
      {
        cmd: '/model',
        aliases: ['/models'],
        desc: '切换当前会话模型与思考力度',
        run: (arg) =>
          arg ? store.actions.runCommand('model', arg) : handleOpenModelPicker(undefined),
      },
      {
        cmd: '/effort',
        desc: '设置思考力度 [级别]',
        run: (arg) =>
          arg ? store.actions.runCommand('effort', arg) : handleOpenModelPicker(undefined),
      },
      {
        cmd: '/swarm',
        aliases: ['/swarms', '/team'],
        desc: '蜂群面板 · /swarm <任务> 启动或追加任务',
        run: (arg) => {
          if (arg) return store.actions.runCommand('swarm', arg, undefined, draftFiles.files).then(ok => {
            if (ok) draftFiles.remove(draftFiles.files);
            return ok;
          });
          store.actions.setOverlay(null);
          if (!state.activeSwarmId && state.swarms[0]) {
            void store.actions.refreshSwarm(state.swarms[0].id);
          }
          store.actions.setView('swarm_overview');
        },
      },
      {
        cmd: '/nodes',
        aliases: ['/node', '/ssh'],
        desc: '管理本地与 SSH 远程节点',
        run: () => store.actions.setOverlay('node_picker'),
      },
      {
        cmd: '/bg',
        aliases: ['/background', '/ps'],
        desc: '全局后台任务监管 (Ctrl+G)',
        run: () => store.actions.setOverlay('background_supervisor'),
      },
      {
        cmd: '/quota',
        aliases: ['/dashboard'],
        desc: '各厂商额度面板 (Ctrl+D)',
        run: () => {
          store.actions.setOverlay('quota_dashboard');
          void store.actions.refreshDashboard(false);
        },
      },
      {
        cmd: '/memory',
        aliases: ['/mem', '/history', '/search'],
        desc: '搜索记忆与历史 (Ctrl+M)',
        run: (argsText?: string) => {
          store.actions.setOverlay('memory_history');
          if (argsText?.trim()) {
            void store.actions.searchMemoryAndHistory(argsText.trim());
          }
        },
      },
      {
        cmd: '/cancel',
        aliases: ['/stop', '/abort'],
        desc: '取消当前运行中的回复',
        run: () => {
          store.actions.setOverlay(null);
          void store.actions.cancelActiveTurn();
        },
      },
      {
        cmd: '/home',
        desc: '返回启动首页',
        run: () => {
          store.actions.setOverlay(null);
          store.actions.setView('launchpad');
        },
      },
      {
        cmd: '/help',
        aliases: ['/?', '/keys'],
        desc: '快捷键与命令速查',
        run: () => store.actions.setOverlay('help'),
      },
      {
        cmd: '/quit',
        aliases: ['/exit', '/q'],
        desc: '退出 TUI（后台任务继续运行）',
        run: onExit,
      },
    ],
    [
      vim,
      draftFiles,
      state.controls,
      state.view,
      state.sessionPlan,
      handleRequestNewSession,
      store.actions,
      handleOpenModelPicker,
      state.activeSwarmId,
      state.swarms,
      onExit,
    ],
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

      if (key.shift && key.tab && state.overlay === null && state.view === 'chat') {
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

  const runtimeMismatch = state.daemonStatus?.runtimeMismatch ?? null;
  const viewRows = Math.max(
    1,
    rows - (state.connectionError || state.toast || runtimeMismatch ? 1 : 0),
  );
  const overlayActive = state.overlay !== null;

  return (
    <AttachmentDraft.Provider value={draftFiles}>
    <AlternateScreen mouseTracking={true}>
      <Box flexDirection="column" height={rows} width={columns}>
        {overlayActive ? (
          <Overlays
            stageCommand={(cmd) => {
              store.actions.setOverlay(null);
              if (activeChatDraft.trim())
                store.actions.showToast('请先处理当前草稿，再输入 ' + cmd, 'warn');
              else setActiveChatDraft(cmd + ' ');
            }}
            clearSwarmDraft={(task) =>
              setActiveChatDraft((prev) =>
                prev.trim().replace(/^\/(swarm|swarms|team)\s+/i, '') === task ? '' : prev,
              )
            }
            state={state}
            actions={store.actions}
            commands={commands}
            columns={columns}
            rows={viewRows}
            modelPickerTargetMember={modelPickerTargetMember}
            stagedPrompt={stagedPrompt}
            onCancelNewSession={handleCancelNewSession}
            onNewSessionSubmitted={handleNewSessionSubmitted}
            onOpenNewSession={() => handleRequestNewSession(undefined)}
            onOpenAgentsFromNewSession={handleOpenAgentsFromNewSession}
            onCloseAgentsManager={handleCloseAgentsManager}
          />
        ) : state.view === 'launchpad' ? (
          <LaunchpadView
            state={state}
            actions={store.actions}
            commands={commands}
            vim={vim}
            draft={homeDraft}
            setDraft={setHomeDraft}
            columns={columns}
            rows={viewRows}
            isActive={!overlayActive}
            onRequestNewSession={handleRequestNewSession}
            onOpenModelPicker={() => handleOpenModelPicker()}
          />
        ) : state.view === 'chat' ? (
          <ChatView
            state={state}
            actions={store.actions}
            commands={commands}
            vim={vim}
            draft={activeChatDraft}
            setDraft={setActiveChatDraft}
            editingInterjectionId={activeEditingInterjectionId}
            setEditingInterjectionId={setActiveEditingInterjectionId}
            columns={columns}
            rows={viewRows}
            isActive={!overlayActive}
            onRequestNewSession={handleRequestNewSession}
            onOpenModelPicker={() => handleOpenModelPicker()}
          />
        ) : (
          <SwarmViews
            state={state}
            actions={store.actions}
            columns={columns}
            rows={viewRows}
            isActive={!overlayActive}
            onOpenModelPicker={handleOpenModelPicker}
            onExitSwarm={exitSwarmToPrevious}
          />
        )}

        {state.connectionError ? (
          <Box flexShrink={0} height={1} paddingX={2}>
            <Text bold={true} color={THEME.coral}>
              ✕ {fitWidth(state.connectionError, Math.max(1, columns - 6))}
            </Text>
          </Box>
        ) : state.toast ? (
          <Box flexShrink={0} height={1} paddingX={2} justifyContent="center">
            <Text color={toastColor}>
              {fitWidth(`● ${state.toast.text}`, Math.max(1, columns - 6))}
            </Text>
          </Box>
        ) : runtimeMismatch ? (
          <Box flexShrink={0} height={1} paddingX={2}>
            <Text color={THEME.amber}>
              {fitWidth(
                `▲ Host 与 TUI ${runtimeMismatch.reason}（Host ${runtimeMismatch.actualVersion ?? '未知'} / TUI ${runtimeMismatch.expectedVersion}）`,
                Math.max(1, columns - 6),
              )}
            </Text>
          </Box>
        ) : null}
      </Box>
    </AlternateScreen>
    </AttachmentDraft.Provider>
  );
}
