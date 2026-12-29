import { executeSessionCommand } from './session-commands.ts';
import { sessionTaskPlanFromTurns, type SessionPlanEvent } from './session-tasks.ts';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  Conversation,
  CrossnodeClient,
  RpcData,
  ConversationTurn,
  MemoryEntryRecord,
} from '../../../client/src/index.ts';
import { ensureDaemonConnection, type DaemonConnection } from '../transport/connection.ts';
import type {
  TuiActions,
  TuiState,
  TuiStore,
  TuiProject,
  TuiCwdResolution,
  TuiAgentProfile,
  TuiDiscoveredAgent,
  TuiCreateConversationOptions,
  TuiRegisterAgentInput,
  TuiConversation,
  TuiSwarmSummary,
  TuiBackgroundRun,
  TuiSwarmSnapshot,
  TuiPendingQuestion,
  TuiPendingApproval,
  TuiMemoryEntry,
  TuiTurnMessage,
  TuiToolCall,
  TuiSessionTaskPlan,
  TuiSideQuestion,
  TuiSideQuestionMessage,
  TuiPluginItem,
  TuiMarketPluginItem,
} from './types.ts';

type Client = Pick<
  CrossnodeClient,
  'uploadAttachment' | 'call' | 'managementEvents' | 'events' | 'sessionEvents' | 'close'
>;
type Snapshot = RpcData<'swarm.snapshot'>;
type Project = RpcData<'projects.list'>[number];
type Options = {
  cwd?: string;
  project?: string;
  conversation?: string;
  client?: Client;
  connection?: DaemonConnection;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function textDelta(kind: string, payload: Record<string, unknown>) {
  if (kind === 'message.delta' && typeof payload.text === 'string') return payload.text;
  if (kind !== 'stream.event') return '';
  const frame = object(object(payload.native).event);
  const delta = object(frame.delta);
  return frame.type === 'content_block_delta' &&
    delta.type === 'text_delta' &&
    typeof delta.text === 'string'
    ? delta.text
    : '';
}

function conversation(c: Conversation): TuiConversation {
  return {
    id: c.id,
    title: c.title,
    projectId: c.project_id,
    revision: c.revision,
    status: c.status,
    agentProfileId: c.agent_profile_id,
    provider: c.agent_profile?.provider,
    model: c.runtime_options?.model ?? c.agent_profile?.model,
    reasoningEffort: c.runtime_options?.reasoning_effort ?? c.agent_profile?.reasoning_effort,
    activeSessionId: c.active_session_id,
    activeTurnId: c.active_session_id,
    updatedAt: c.updated_at,
    hasSwarm: !!c.swarm_activity,
    isRunning: !!c.active_session_id,
  };
}

interface ToolReceipt {
  sessionId: string;
  turnId?: string;
  sequence: number;
  createdAt: string;
  call: TuiToolCall;
}

function messages(
  turns: ConversationTurn[],
  active: string | null | undefined,
  receipts?: Map<string, ToolReceipt>,
) {
  const byTurn = new Map(turns.map((t) => [t.id, t]));
  const bySession = new Map(turns.map((t) => [t.session_id, t]));
  const calls = new Map<string, TuiToolCall[]>();
  for (const receipt of receipts?.values() ?? []) {
    const turn = (receipt.turnId && byTurn.get(receipt.turnId)) || bySession.get(receipt.sessionId);
    // A session can start streaming before its turn snapshot arrives.
    const owner =
      turn?.id ??
      (receipt.sessionId === active
        ? active
        : (turns.find((t) =>
            t.assistant_output?.messages.some((m) => m.event_sequence === receipt.sequence),
          )?.id ??
          turns.findLast(
            (t) =>
              Date.parse(t.created_at) <= Date.parse(receipt.createdAt) &&
              Date.parse(receipt.createdAt) <= Date.parse(t.updated_at),
          )?.id));
    if (!owner) continue;
    const list = calls.get(owner) ?? [];
    list.push(receipt.call);
    calls.set(owner, list);
  }
  const rows: TuiTurnMessage[] = [];
  for (const turn of turns) {
    const base = { turnId: turn.id, createdAt: turn.created_at };
    if (turn.kind === 'compact') {
      const label =
        turn.status === 'succeeded'
          ? '上下文已压缩'
          : turn.status === 'failed'
            ? '上下文压缩失败'
            : turn.status === 'cancelled'
              ? '压缩已取消'
              : '正在压缩上下文…';
      rows.push({
        ...base,
        id: turn.id,
        role: 'assistant',
        text: label,
        error: turn.error?.message,
      });
      continue;
    }
    if (turn.text || turn.attachments?.length) rows.push({
      ...base, id: turn.id + ':user', role: 'user', text: turn.text,
      attachmentNames: turn.attachments?.map(a => a.name ?? a.artifact_id),
    });
    const toolCalls = calls.get(turn.id);
    const streaming = turn.session_id === active;
    const text =
      turn.assistant_text || turn.assistant_output?.messages.map((m) => m.text).join('\n') || '';
    if (toolCalls || turn.changes_summary?.files.length || (!streaming && (text || turn.error)))
      rows.push({
        ...base,
        id: turn.id,
        role: 'assistant',
        text: streaming ? '' : text,
        error: turn.error?.message,
        status: streaming
          ? 'streaming'
          : turn.status === 'failed' || turn.status === 'cancelled'
            ? turn.status
            : 'completed',
        toolCalls,
        fileChanges: turn.changes_summary?.files.map((file) => ({
          path: file.path,
          added: file.additions ?? undefined,
          removed: file.deletions ?? undefined,
          status: file.kind,
        })),
      });
  }
  if (active && !bySession.has(active) && calls.has(active))
    rows.push({
      id: active,
      turnId: active,
      role: 'assistant',
      status: 'streaming',
      text: '',
      toolCalls: calls.get(active),
    });
  return rows;
}

function boardRow(m: Snapshot['recent_messages'][number]) {
  return {
    seq: m.seq,
    sender: m.sender_name ?? 'system',
    kind: m.kind,
    priority: m.priority,
    mentions: m.mentions,
    body: m.body,
    replyToSeq: m.reply_to_seq,
    createdAt: m.created_at,
    evidenceOpIds: m.attested_evidence?.operations.map((op) => op.op_id),
    changedPaths: m.attested_evidence?.changed_paths,
  };
}

function snapshot({ swarm: s, members, member_summaries, recent_messages, landings, authorized_slots }: Snapshot): TuiSwarmSnapshot {
  return {
    id: s.id,
    title: s.title || s.id,
    goal: s.overview.goal || s.goal || '',
    status: s.status,
    epoch: s.epoch,
    wakeCount: s.epoch_wake_count,
    wakeLimit: s.epoch_wake_limit,
    decisions: s.overview.decisions,
    workstreams: s.overview.workstreams.map((w) => ({
      ...w,
      checkoutId: w.checkout_id,
      verifiedTreeOid: w.verified_tree_oid,
    })),
    members: members.map((m) => ({
      name: m.name,
      role: m.role,
      provider: m.provider,
      model: m.model ?? undefined,
      reasoningEffort: m.reasoning_effort ?? undefined,
      permission: m.permission,
      accessScope: member_summaries?.[m.name]?.access_scope,
      state: m.member_state,
      runtime: m.runtime_state,
      checkoutId: m.checkout_id,
      activeSessionId: m.active_session_id,
      lastActivity: m.updated_at,
      lastError: m.last_error
        ? {
            message: String(m.last_error.message ?? m.last_error.code ?? ''),
            code: typeof m.last_error.code === 'string' ? m.last_error.code : undefined,
          }
        : null,
    })),
    recentMessages: recent_messages.map(boardRow),
    authorizedSlots: (Array.isArray(authorized_slots) ? authorized_slots : [])
      .filter((slot) => !(slot.max_instances <= 0))
      .map((slot, index) => ({
        slotId: String(slot.slot_id || slot.agent_profile_id || `slot-${index}`),
        provider: String(slot.provider || ''),
        ...(slot.model ? { model: String(slot.model) } : {}),
        ...(slot.reasoning_effort ? { reasoningEffort: String(slot.reasoning_effort) } : {}),
        ...(slot.display_label ? { displayLabel: String(slot.display_label) } : {}),
        spawnedCount: typeof slot.spawned_count === 'number' ? slot.spawned_count : 0,
      })),
    landings: landings.map((l) => ({ ...l })),
  };
}

function memory(m: MemoryEntryRecord): TuiMemoryEntry {
  return {
    scopeKind: m.scope_kind,
    slug: m.slug,
    title: m.title,
    summary: m.summary,
    revision: m.current_rev,
    tags: m.tags,
    updatedAt: m.updated_at,
    content: m.content,
  };
}

function pluginItem(p: RpcData<'plugins.list'>[number]): TuiPluginItem {
  return {
    id: p.id,
    name: p.name || p.id,
    ...(p.version ? { version: p.version } : {}),
    ...(p.description ? { description: p.description } : {}),
    enabled: p.enabled,
    source: p.source,
    ...(p.host && p.host !== 'none' ? { status: p.host } : {}),
    error: p.error ?? null,
  };
}

function marketPluginItem(
  p: RpcData<'plugins.market.list'>['plugins'][number],
  installed: ReadonlySet<string>,
): TuiMarketPluginItem {
  return {
    id: p.id,
    name: p.name || p.id,
    ...(p.version ? { version: p.version } : {}),
    ...(p.description ? { description: p.description } : {}),
    source: p.install_source || p.id,
    installed: installed.has(p.id),
  };
}

function sideQuestionMessages(turns: ConversationTurn[]): TuiSideQuestionMessage[] {
  const out: TuiSideQuestionMessage[] = [];
  for (const turn of turns) {
    if (turn.text)
      out.push({ id: turn.id + ':user', role: 'user', text: turn.text, createdAt: turn.created_at });
    const text =
      turn.assistant_text ||
      turn.assistant_output?.messages.map((message) => message.text).join('\n') ||
      '';
    if (text)
      out.push({
        id: turn.id + ':assistant',
        role: 'assistant',
        text,
        createdAt: turn.updated_at,
      });
  }
  return out;
}

async function listConversations(client: Client) {
  const all: Conversation[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await client.call('conversations.list', { limit: 200, before });
    all.push(...page);
    if (page.length < 200)
      return all.sort((a, b) =>
        (b.last_activity_at ?? b.updated_at ?? '').localeCompare(
          a.last_activity_at ?? a.updated_at ?? '',
        ),
      );
    before = page.at(-1)!.id;
  }
}

type Question = RpcData<'questions.list'>[number];
type Elicitation = NonNullable<Question['elicitation']>;
type Answers = Parameters<TuiActions['answerQuestion']>[1];

function questionItems(q: Question) {
  const request = q.elicitation;
  if (!request)
    return q.questions.map((item) => ({
      id: item.id,
      question: item.question,
      secret: item.secret,
      options: item.options ?? [],
      multiSelect: item.multi_select,
      allowCustom: item.allow_custom,
    }));
  const fields = request.mode === 'form' ? Object.entries(request.requested_schema.properties) : [];
  if (!fields.length)
    return [
      {
        id: 'response',
        question: request.message + (request.mode === 'url' ? '\n' + request.url : ''),
        options: [{ label: 'accept' }, { label: 'decline' }],
        multiSelect: false,
        allowCustom: false,
      },
    ];
  return fields.map(([id, field]) => {
    const choices =
      field.type === 'string'
        ? field.oneOf
        : field.type === 'array'
          ? field.items.anyOf
          : undefined;
    const values =
      field.type === 'boolean'
        ? ['true', 'false']
        : field.type === 'string'
          ? field.enum
          : field.type === 'array'
            ? field.items.enum
            : undefined;
    const options =
      choices?.map((v) => ({ label: v.const, description: v.title })) ??
      values?.map((label) => ({ label })) ??
      [];
    return {
      id,
      question: field.title || id,
      multiSelect: field.type === 'array',
      allowCustom: !options.length,
      options,
    };
  });
}

function responseFor(request: Elicitation, answers: Answers) {
  if (request.mode === 'url' || !Object.keys(request.requested_schema.properties).length) {
    if (answers[0]?.selected[0] !== 'accept') return { action: 'decline' as const };
    return request.mode === 'url'
      ? { action: 'accept' as const }
      : { action: 'accept' as const, content: {} };
  }
  const entries = answers.map((answer) => {
    const field = request.requested_schema.properties[answer.id];
    const text = answer.custom ?? answer.selected[0] ?? '';
    const value =
      field.type === 'array'
        ? answer.selected
        : field.type === 'boolean'
          ? text === 'true'
          : field.type === 'string'
            ? text
            : Number(text);
    if (typeof value === 'number' && (!text.trim() || !Number.isFinite(value)))
      throw new Error('请填写有效数字');
    return [answer.id, value] as const;
  });
  return { action: 'accept' as const, content: Object.fromEntries(entries) };
}

async function pending(client: Client, project: Project, chats: Conversation[]) {
  const projectId = project.id;
  const params = { project_id: projectId };
  const [questions, approvals] = await Promise.all([
    client.call('questions.list', params),
    client.call('approvals.list', params),
  ]);
  return {
    elicitations: questions.flatMap((q) => (q.elicitation ? [[q.id, q.elicitation] as const] : [])),
    questions: questions.map((q): TuiPendingQuestion => ({
      id: q.id,
      kind: q.elicitation ? 'elicitation' : 'question',
      projectId,
      conversationId: q.conversation_id ?? undefined,
      createdAt: q.created_at,
      title: q.elicitation?.server_name ?? q.questions[0]?.header,
      prompt: q.elicitation?.message ?? q.questions[0]?.detail,
      items: questionItems(q),
    })),
    approvals: approvals.map((a): TuiPendingApproval => ({
      operationId: a.operation_id,
      projectId,
      toolName: a.tool,
      createdAt: a.created_at,
      conversationId:
        'conversation_id' in a && typeof a.conversation_id === 'string'
          ? a.conversation_id
          : chats.find((c) => a.session_id && c.active_session_id === a.session_id)?.id,
      summary: a.approval_reason ? String(a.approval_reason) : a.tool,
      detail: JSON.stringify(a.request, null, 2),
    })),
  };
}

export async function loadActivity(client: Client) {
  const [projects, chats, { swarms: records }] = await Promise.all([
    client.call('projects.list', {}),
    listConversations(client),
    client.call('swarm.list', { include_closed: false }),
  ]);
  const inbox = await Promise.all(
    projects.filter((p) => p.open).map((p) => pending(client, p, chats)),
  );
  const questions = inbox.flatMap((i) => i.questions);
  const approvals = inbox.flatMap((i) => i.approvals);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const backgroundRuns: TuiBackgroundRun[] = [];
  const conversations = chats.map((c) => {
    const row = conversation(c);
    const q = questions.filter((v) => v.conversationId === c.id).length;
    const a = approvals.filter((v) => v.conversationId === c.id).length;
    const waiting = c.usage_limit_continue_state?.state;
    if (
      row.isRunning ||
      q ||
      a ||
      waiting === 'scheduled' ||
      waiting === 'ready' ||
      c.background_resume_state?.state === 'waiting'
    ) {
      backgroundRuns.push({
        id: c.id,
        kind: 'conversation',
        projectId: c.project_id,
        projectName: names.get(c.project_id) ?? c.project_id,
        conversationId: c.id,
        title: c.title,
        status: waiting ?? c.status,
        attentionCount: q + a,
        attentionKind: q ? 'question' : a ? 'approval' : null,
        updatedAt: c.updated_at,
      });
    }
    return { ...row, pendingQuestionsCount: q, pendingApprovalsCount: a };
  });
  for (const p of projects) {
    const orphan = (item: TuiPendingQuestion | TuiPendingApproval) =>
      item.projectId === p.id && !item.conversationId;
    const q = questions.filter(orphan).length,
      a = approvals.filter(orphan).length;
    if (q + a)
      backgroundRuns.push({
        id: 'pending-' + p.id,
        kind: 'conversation',
        projectId: p.id,
        projectName: p.name,
        title: p.name,
        status: 'pending',
        attentionCount: q + a,
        attentionKind: q ? 'question' : 'approval',
      });
  }
  const swarms = records.map((s): TuiSwarmSummary => {
    const activity = chats.find((c) => c.id === s.host_conversation_id)?.swarm_activity;
    const workingCount = activity?.working_members ?? 0;
    if (s.status === 'active' || s.status === 'needs_attention')
      backgroundRuns.push({
        id: s.id,
        kind: 'swarm',
        projectId: s.project_id,
        projectName: names.get(s.project_id) ?? s.project_id,
        conversationId: s.host_conversation_id,
        swarmId: s.id,
        title: s.title || s.goal || s.id,
        status: s.status,
        activeCount: workingCount,
        attentionKind: s.attention_reason ? 'error' : null,
        summary: s.attention_reason ?? undefined,
        updatedAt: s.updated_at,
      });
    return {
      id: s.id,
      projectId: s.project_id,
      hostConversationId: s.host_conversation_id,
      title: s.title || s.id,
      goal: s.goal ?? undefined,
      status: s.status,
      workingCount,
      memberCount: workingCount,
      waitingCount: 0,
      failedCount: 0,
      updatedAt: s.updated_at,
    };
  });
  return {
    projects,
    conversations,
    swarms,
    backgroundRuns,
    questions,
    approvals,
    elicitations: new Map(inbox.flatMap((i) => i.elicitations)),
  };
}

const inspector = {
  inspectorMemberName: null,
  inspectorLiveText: '',
  inspectorEvents: [],
  inspectorEvidence: [],
  inspectorSessions: [],
  inspectorLoading: false,
};
const emptyChat = {
  activeConversationId: null,
  contextUsage: null,
  messages: [],
  streamingText: '',
  streamingActivity: null,
  interjections: [],
  activeSwarmId: null,
  swarmSnapshot: null,
  boardMessages: [],
  sessionPlan: null as TuiSessionTaskPlan | null,
  sessionPlanOpen: false,
  sideQuestions: [] as TuiSideQuestion[],
  sideQuestionsLoading: false,
  ...inspector,
};

export function resolveCwdProjects(cwd: string, projects: TuiProject[]): TuiCwdResolution {
  const normalizedCwd = path.resolve(cwd);
  const folderProjects = projects.filter((p) => !p.noFolder);
  const matchingProjects = folderProjects
    .filter((p) => {
      const rel = path.relative(path.resolve(p.root), normalizedCwd);
      return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
    })
    .sort((a, b) => {
      const aExact = path.relative(path.resolve(a.root), normalizedCwd) === '' ? 1 : 0;
      const bExact = path.relative(path.resolve(b.root), normalizedCwd) === '' ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return b.root.length - a.root.length;
    });

  if (matchingProjects.length === 0) {
    const dirName = path.basename(normalizedCwd) || normalizedCwd;
    return {
      kind: 'none',
      exactProject: null,
      matchingProjects: [],
      reason: `未关联项目 · 直接对话将以当前目录「${dirName}」新建项目`,
    };
  }

  const exactMatches = matchingProjects.filter(
    (p) => path.relative(path.resolve(p.root), normalizedCwd) === '',
  );
  const single = matchingProjects[0]!;
  if (
    matchingProjects.length === 1 &&
    exactMatches.length === 1 &&
    (single.activeWorktreeCount ?? 0) === 0
  ) {
    return {
      kind: 'exact_single',
      exactProject: single,
      matchingProjects,
      reason: `当前目录已匹配项目「${single.name}」· 直接对话将在此项目下新建会话`,
    };
  }

  const reason =
    matchingProjects.length > 1
      ? `当前目录归属 ${matchingProjects.length} 个项目 · 发送时将交互提醒选择项目`
      : (single.activeWorktreeCount ?? 0) > 0
        ? `项目「${single.name}」包含多个工作区目录 · 发送时将交互提醒确认项目`
        : `当前目录位于项目「${single.name}」子目录 · 发送时将交互提醒选择项目或新建`;

  return {
    kind: 'ambiguous',
    exactProject: exactMatches[0] ?? null,
    matchingProjects,
    reason,
  };
}

export function createTuiStore(options: Options = {}): TuiStore {
  const cwd = path.resolve(options.project ?? options.cwd ?? process.cwd());
  let state: TuiState = {
    connectionPhase: 'connecting',
    connectionError: null,
    daemonStatus: null,
    cwd,
    view: 'launchpad',
    overlay: null,
    rightRailOpen: true,
    toast: null,
    previousLocation: null,
    projects: [],
    cwdResolution: resolveCwdProjects(cwd, []),
    activeProjectId: null,
    conversations: [],
    allConversations: [],
    ...emptyChat,
    isSending: false,
    pendingQuestions: [],
    pendingApprovals: [],
    profiles: [],
    discoveredAgents: [],
    discoveringAgents: false,
    selectedProfileId: null,
    selectedModel: null,
    selectedReasoningEffort: null,
    modelsByProfile: {},
    nodes: [],
    swarms: [],
    inspectorFollowActive: true,
    backgroundRuns: [],
    quotaProviders: [],
    dashboardLoading: false,
    memories: [],
    selectedMemory: null,
    historyHits: [],
    selectedHistory: null,
    memoryLoading: false,
    plugins: [],
    marketPlugins: [],
    pluginsLoading: false,
    archivedConversations: [],
    archiveLoading: false,
  };
  const listeners = new Set<() => void>();
  const lifetime = new AbortController();
  let startup: Promise<void> | undefined;
  let connection = options.connection;
  let client: Client;
  let activity: Awaited<ReturnType<typeof loadActivity>>;
  let profiles: RpcData<'agent_profiles.list'> = [];
  let memoryRequest = 0;
  let contextRequest = 0;
  let contextTurn: string | undefined;
  // The conversation snapshot has file summaries but no receipts. Keep streamed
  // receipts scoped to their conversation when navigating away and back.
  const receipts = new Map<string, Map<string, ToolReceipt>>();
  let liveTurn: ConversationTurn | undefined;
  let activeTurns: ConversationTurn[] = [];
  const livePlanEvents = new Map<string, SessionPlanEvent[]>();
  let toastId = 0,
    generation = 0,
    navigation = 0,
    detail = 0,
    swarmRequest = 0,
    sideQuestionsRequest = 0,
    pluginsRequest = 0,
    archiveRequest = 0;
  let refreshTimer: NodeJS.Timeout | undefined, poll: NodeJS.Timeout | undefined;
  let boardFilter: { sender?: string; limit?: number } = {};
  const subscriptions = new Map<string, AbortController>();
  const interrupted = new Set<string>();
  function patch(data: Partial<TuiState>) {
    if (lifetime.signal.aborted) return;
    if ('activeConversationId' in data) {
      data.controls = undefined;
      data.commandReport = undefined;
      activeTurns = [];
      livePlanEvents.clear();
      data.sessionPlan = data.sessionPlan ?? null;
      data.sessionPlanOpen = data.sessionPlanOpen ?? false;
      data.sideQuestions = data.sideQuestions ?? [];
      data.sideQuestionsLoading = data.sideQuestionsLoading ?? false;
      contextRequest++;
      contextTurn = undefined;
      liveTurn = undefined;
    }
    state = { ...state, ...data };
    for (const listener of listeners) listener();
  }
  function report(error: unknown) {
    if (!lifetime.signal.aborted)
      actions.showToast(error instanceof Error ? error.message : String(error), 'error');
  }
  function active() {
    const chat = state.conversations.find((c) => c.id === state.activeConversationId);
    if (!chat) throw new Error('请先选择会话');
    return chat;
  }
  function project() {
    if (!state.activeProjectId) throw new Error('请先选择项目');
    return state.activeProjectId;
  }
  function swarm() {
    if (!state.activeSwarmId) throw new Error('请先选择 Swarm');
    return state.activeSwarmId;
  }
  function schedule() {
    if (refreshTimer || lifetime.signal.aborted) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh().catch(report);
    }, 180);
  }
  async function watch(key: string, signal: AbortSignal) {
    const [kind, id] = key.split(':');
    const events = kind === 'system' || kind === 'project';
    let text = '',
      timer: NodeJS.Timeout | undefined;
    const recent: string[] = [];
    function flushSoon() {
      timer ??= setTimeout(() => {
        timer = undefined;
        if (signal.aborted) return;
        if (kind === 'member') patch({ inspectorLiveText: text, inspectorEvents: [...recent] });
        else patch({ streamingText: text });
      }, 33);
    }
    try {
      const cursor = events
        ? await client.call(
            'events.state',
            kind === 'system' ? { source: 'system' } : { source: 'project', project_id: id },
          )
        : null;
      if (signal.aborted) return;
      // A snapshot after the new cursor covers events committed during a disconnect.
      if (interrupted.delete(key)) schedule();
      const stream =
        kind === 'system'
          ? client.managementEvents(cursor!.last_sequence, signal)
          : kind === 'project'
            ? client.events(id, cursor!.last_sequence, signal)
            : client.sessionEvents(id, 0, signal);
      for await (const event of stream) {
        if (signal.aborted) return;
        const payload = object('payload' in event ? event.payload : null);
        const delta = !events && textDelta(event.kind, payload);
        if (delta) {
          text += delta;
          flushSoon();
          continue;
        }
        if (
          kind === 'session' &&
          event.kind !== 'message.delta' &&
          payload.native &&
          typeof payload.native === 'object'
        ) {
          const planEvents = livePlanEvents.get(id) ?? [];
          planEvents.push({ sequence: event.sequence, payload });
          if (planEvents.length > 2000) planEvents.splice(0, planEvents.length - 2000);
          livePlanEvents.set(id, planEvents);
          updateLivePlan(id);
        }
        if (kind === 'member') {
          recent.push(
            typeof payload.tool === 'string' ? event.kind + ' · ' + payload.tool : event.kind,
          );
          if (recent.length > 100) recent.shift();
          flushSoon();
        }
        if (
          kind === 'session' &&
          event.kind === 'tool.requested' &&
          typeof payload.tool === 'string'
        )
          patch({ streamingActivity: payload.tool });
        if (kind === 'session' && event.kind === 'session.activity')
          patch({ streamingActivity: String(payload.label ?? payload.phase ?? event.kind) });
        if (
          kind === 'session' &&
          event.kind === 'host.tool_result' &&
          typeof payload.tool === 'string'
        ) {
          const result = object(object(payload.result).data);
          const chat = state.activeConversationId;
          if (!chat || state.conversations.find((c) => c.id === chat)?.activeSessionId !== id)
            continue;
          const operation =
            result.operation_id ??
            result.operationId ??
            result.id ??
            payload.operation_id ??
            payload.operationId ??
            payload.id;
          const key = typeof operation === 'string' ? operation : 'receipt:' + event.sequence;
          const failed =
            !!result.error ||
            result.status === 'failed' ||
            (typeof result.exit_code === 'number' && result.exit_code !== 0);
          const history = receipts.get(chat) ?? new Map<string, ToolReceipt>();
          const receiptId = id + ':' + key;
          if ((history.get(receiptId)?.sequence ?? -1) > event.sequence) continue;
          const receipt: ToolReceipt = {
            sessionId: id,
            turnId: typeof payload.turn_id === 'string' ? payload.turn_id : undefined,
            sequence: event.sequence,
            createdAt: event.created_at,
            call: {
              id: receiptId,
              name: payload.tool,
              status: failed ? 'failed' : result.status === 'running' ? 'running' : 'completed',
              summary: typeof result.status === 'string' ? result.status : undefined,
              outputPreview: JSON.stringify(result),
            },
          };
          history.set(receiptId, receipt);
          receipts.set(chat, history);
          const turnId = receipt.turnId ?? (liveTurn?.session_id === id ? liveTurn.id : id);
          const rows = [...state.messages];
          const index = rows.findLastIndex(
            (row) => row.role === 'assistant' && row.turnId === turnId,
          );
          const row: TuiTurnMessage = rows[index] ?? {
            id: turnId,
            turnId,
            role: 'assistant',
            status: 'streaming',
            text: '',
          };
          const calls = [...(row.toolCalls ?? [])];
          const previous = calls.findIndex((call) => call.id === receiptId);
          if (previous < 0) calls.push(receipt.call);
          else calls[previous] = receipt.call;
          rows[index < 0 ? rows.length : index] = { ...row, toolCalls: calls };
          patch({ messages: rows });
        }
        if (
          /^(turn\.finished|swarm\.|conversation\.|session\.(started|finished)|questions?|approvals?|operation\.|user_input)/.test(
            event.kind,
          )
        )
          schedule();
      }
    } catch (error) {
      if (!signal.aborted) report(error);
    } finally {
      clearTimeout(timer);
      if (!signal.aborted) {
        subscriptions.delete(key);
        interrupted.add(key);
      }
    }
  }
  function syncStreams() {
    if (lifetime.signal.aborted) return;
    const keys = new Set(['system']);
    if (state.activeProjectId) keys.add('project:' + state.activeProjectId);
    const session = state.conversations.find(
      (c) => c.id === state.activeConversationId,
    )?.activeSessionId;
    if (session) keys.add('session:' + session);
    const member = state.swarmSnapshot?.members.find((m) => m.name === state.inspectorMemberName);
    if (state.view === 'swarm_inspector' && member?.activeSessionId)
      keys.add('member:' + member.activeSessionId);
    for (const key of interrupted) if (!keys.has(key)) interrupted.delete(key);
    for (const [key, controller] of subscriptions)
      if (!keys.has(key)) {
        controller.abort();
        subscriptions.delete(key);
      }
    for (const key of keys)
      if (!subscriptions.has(key)) {
        const controller = new AbortController();
        subscriptions.set(key, controller);
        void watch(key, controller.signal);
      }
  }

  function showProject() {
    const id = state.activeProjectId;
    const visible = (v: TuiPendingQuestion | TuiPendingApproval) =>
      v.projectId === id &&
      (!state.activeConversationId ||
        !v.conversationId ||
        v.conversationId === state.activeConversationId);
    patch({
      conversations: id ? activity.conversations.filter((c) => c.projectId === id) : [],
      allConversations: activity.conversations,
      swarms: id ? activity.swarms.filter((s) => s.projectId === id) : activity.swarms,
      pendingQuestions: activity.questions.filter(visible),
      pendingApprovals: activity.approvals.filter(visible),
    });
  }
  async function refresh() {
    const request = ++generation;
    if (lifetime.signal.aborted) return;
    const next = await loadActivity(client);
    if (request !== generation || lifetime.signal.aborted) return;
    activity = next;
    const mappedProjects: TuiProject[] = next.projects.map((p) => ({
      id: p.id,
      root: p.root,
      name: p.name,
      nodeId: p.node_id,
      noFolder: p.no_folder,
      open: p.open,
      activeWorktreeCount: p.active_worktree_count,
    }));
    patch({
      backgroundRuns: next.backgroundRuns,
      projects: mappedProjects,
      cwdResolution: resolveCwdProjects(cwd, mappedProjects),
    });
    showProject();
    syncStreams();
    if (state.activeConversationId) await loadChat(state.activeConversationId);
  }
  async function loadChat(conversation_id: string) {
    const request = ++detail;
    const params = { conversation_id };
    const [info, turns, queue] = await Promise.all([
      client.call('conversations.get', params),
      client.call('conversations.messages', params),
      client.call('conversations.interjections', params),
    ]);
    if (request !== detail || state.activeConversationId !== conversation_id) return;
    const c = conversation(info);
    const row = state.conversations.find((v) => v.id === c.id);
    if (lifetime.signal.aborted) return;
    const live = turns.find((t) => t.session_id === c.activeSessionId);
    liveTurn = live;
    activeTurns = turns;
    const provider = c.provider ?? profiles.find((p) => p.id === c.agentProfileId)?.provider ?? '';
    const sessionPlan = sessionTaskPlanFromTurns(turns, {
      provider,
      active: !!c.activeSessionId,
      activeSessionId: c.activeSessionId,
      liveEvents: c.activeSessionId ? (livePlanEvents.get(c.activeSessionId) ?? null) : null,
    });
    const selected = state.swarms.find((s) => s.hostConversationId === c.id);
    const activeSwarmId = info.swarm_activity?.swarm_id ?? selected?.id ?? null;
    patch({
      conversations: row
        ? state.conversations.map((v) => (v.id === c.id ? { ...v, ...c } : v))
        : [c, ...state.conversations],
      messages: messages(turns, c.activeSessionId, receipts.get(conversation_id)),
      streamingText: live ? state.streamingText || live.assistant_text : '',
      streamingActivity: live ? state.streamingActivity : null,
      sessionPlan,
      interjections: queue
        .filter((q) => q.status !== 'accepted' && q.status !== 'cancelled')
        .map((q) => ({
          id: q.id,
          text: q.text,
          attachmentNames: q.attachments?.map(a => a.name ?? a.artifact_id),
          status: q.status,
          createdAt: q.created_at,
          position: q.sequence,
          mode: q.delivery === 'current_turn' ? 'steer' : q.delivery ? 'queue' : 'auto',
        })),
      ...(activeSwarmId !== state.activeSwarmId
        ? { activeSwarmId, swarmSnapshot: null, boardMessages: [], ...inspector }
        : {}),
    });
    syncStreams();
    const latest = turns.at(-1);
    const marker = JSON.stringify([latest?.id, latest?.status, c.activeSessionId]);
    if (contextTurn !== marker) {
      contextTurn = marker;
      void actions.refreshContextUsage(conversation_id);
    }
    if (activeSwarmId) await actions.refreshSwarm(activeSwarmId);
  }
  function updateLivePlan(sessionId: string) {
    const chat = state.conversations.find((c) => c.id === state.activeConversationId);
    if (!chat || chat.activeSessionId !== sessionId) return;
    const provider = chat.provider ?? profiles.find((p) => p.id === chat.agentProfileId)?.provider ?? '';
    patch({
      sessionPlan: sessionTaskPlanFromTurns(activeTurns, {
        provider,
        active: true,
        activeSessionId: sessionId,
        liveEvents: livePlanEvents.get(sessionId) ?? null,
      }),
    });
  }
  async function navigate(
    projectId: string,
    conversationId?: string,
    latest = false,
    view: TuiState['view'] = 'chat',
  ) {
    const nav = ++navigation;
    boardFilter = {};
    memoryRequest++;
    const p = activity.projects.find((p) => p.id === projectId);
    if (!p?.open) await client.call('projects.open', { project_id: projectId });
    if (navigation !== nav) return;
    patch({
      ...emptyChat,
      activeProjectId: projectId,
      overlay: null,
      view: 'launchpad',
      selectedMemory: null,
      selectedHistory: null,
      memories: [],
      historyHits: [],
      memoryLoading: false,
      quotaProviders: [],
    });
    if (!p?.open) await refresh();
    if (navigation !== nav) return;
    showProject();
    const id = conversationId ?? (latest ? state.conversations[0]?.id : undefined);
    if (id) {
      patch({ activeConversationId: id, view });
      showProject();
      await loadChat(id);
    } else syncStreams();
  }
  function remember() {
    patch({
      previousLocation: {
        projectId: state.activeProjectId,
        conversationId: state.activeConversationId,
        view: state.view,
      },
    });
  }
  async function nodes() {
    const rows = await client.call('nodes.list', {});
    patch({
      nodes: await Promise.all(
        rows.map(async (n) => {
          const stats = n.connected
            ? await client.call('nodes.telemetry.get', { node_id: n.id }).catch(() => null)
            : null;
          return {
            id: n.id,
            name: n.name,
            kind: 'ssh',
            status: n.lifecycle.state,
            host: n.host,
            platform: n.remote_platform,
            cpuPct: stats?.snapshot?.cpu.used_percent,
            memPct: stats?.snapshot?.memory?.used_percent,
          };
        }),
      ),
    });
  }
  function cwdProject() {
    const res = resolveCwdProjects(cwd, state.projects);
    return res.kind === 'exact_single' ? res.exactProject : undefined;
  }

  function initializeSelection() {
    if (state.profiles.some((p) => p.id === state.selectedProfileId && p.enabled)) return;
    const projectId = state.activeProjectId ?? cwdProject()?.id;
    const recent = options.conversation
      ? activity.conversations.find((c) => c.id === options.conversation)
      : activity.conversations.find((c) => c.projectId === projectId);
    const profile =
      state.profiles.find((p) => p.enabled && p.id === recent?.agentProfileId) ??
      state.profiles.find((p) => p.enabled) ??
      state.profiles[0];
    const last = profile && profile.id === recent?.agentProfileId ? recent : undefined;
    patch({
      selectedProfileId: profile?.id ?? null,
      selectedModel: last?.model ?? profile?.model ?? null,
      selectedReasoningEffort: last?.reasoningEffort ?? profile?.reasoningEffort ?? null,
    });
  }

  async function createChat(
    profileId = state.selectedProfileId,
    overrides?: { projectId?: string; model?: string; reasoningEffort?: string },
  ) {
    const profile = profileId ? state.profiles.find((p) => p.id === profileId) : state.profiles[0];
    if (!profile) throw new Error('请先注册 Agent 成员（输入 /agents）');
    const selected = profile.id === state.selectedProfileId;
    const model = overrides?.model ?? (selected ? state.selectedModel : profile.model);
    const effort =
      overrides?.reasoningEffort ??
      (selected ? state.selectedReasoningEffort : profile.reasoningEffort);
    return client.call('conversations.create', {
      project_id: overrides?.projectId ?? project(),
      id: 'chat-' + randomUUID(),
      agent_profile_id: profile.id,
      expected_profile_revision: profile.revision,
      runtime_options: {
        ...(model && { model }),
        ...(effort && { reasoning_effort: effort }),
      },
    });
  }

  function turn(text: string) {
    const c = active();
    return {
      conversation_id: c.id,
      expected_revision: c.revision,
      id: 'turn-' + randomUUID(),
      text,
      idempotency_key: randomUUID(),
    };
  }
  const uploaded = new WeakMap<File, Map<string, string>>();
  async function upload(projectId: string, files: File[] = []) {
    const attachments = [];
    for (const file of files) {
      const ids = uploaded.get(file) ?? new Map<string, string>();
      uploaded.set(file, ids);
      let id = ids.get(projectId);
      if (!id) {
        const result = await client.uploadAttachment(projectId, file, randomUUID());
        id = result.id;
        ids.set(projectId, id);
      }
      attachments.push({ artifact_id: id });
    }
    return attachments.length ? { attachments } : {};
  }
  async function sendTurn(text: string, files?: File[]) {
    const params = { ...turn(text), ...await upload(project(), files) };
    const result = await client.call('conversations.send', params);
    if (state.activeConversationId === params.conversation_id) {
      const chat = conversation(result.conversation);
      patch({
        conversations: state.conversations.map((c) => (c.id === chat.id ? chat : c)),
        streamingText: '',
      });
      syncStreams();
    }
    // The Host accepted the message. A failed display refresh must not invite a duplicate send.
    await refresh().catch(report);
  }

  async function chatDashboard(project_id: string, conversation_id: string, force = false) {
    const request = ++contextRequest;
    const data = await client.call(force ? 'dashboard.quota.refresh' : 'dashboard.get', {
      project_id,
      conversation_id,
    });
    const context = data.context;
    if (
      context &&
      request === contextRequest &&
      state.activeConversationId === conversation_id &&
      state.activeProjectId === project_id
    ) {
      const { used_tokens, window_tokens, quality } = context;
      patch({
        contextUsage: {
          usedTokens: used_tokens,
          windowTokens: window_tokens,
          usedPercent:
            quality === 'unavailable'
              ? null
              : (context.used_percent ??
                (used_tokens != null && window_tokens != null && window_tokens > 0
                  ? (used_tokens / window_tokens) * 100
                  : null)),
          quality: quality === 'reported' ? 'exact' : quality,
          updatedAt: context.observed_at ?? undefined,
        },
      });
    }
    return data;
  }

  let controlsRequest = 0;
  let commandFeatures: RpcData<'system.capabilities'>['features'] | undefined;
  const actions: TuiActions = {
    setView(view) {
      // Returning home uses the new-chat draft and picker, independent of the last conversation.
      if (view === 'launchpad') {
        navigation++;
        patch({ ...emptyChat, view });
        if (activity) showProject();
      } else patch({ view });
      syncStreams();
      if (view === 'swarm_board' && state.activeSwarmId)
        void actions.loadSwarmBoard().catch(report);
      if (view === 'swarm_inspector' && state.activeSwarmId)
        void actions.refreshSwarm().catch(report);
    },
    setOverlay(overlay) {
      patch({ overlay });
    },
    toggleRightRail() {
      patch({ rightRailOpen: !state.rightRailOpen });
    },
    showToast(text, tone = 'info') {
      patch({ toast: { text, tone, id: ++toastId } });
    },
    clearToast() {
      patch({ toast: null });
    },
    async refreshAll() {
      await Promise.all([
        refresh(),
        nodes().catch(report),
        client.call('agent_profiles.list', {}).then((list) => {
          profiles = list;
          patch({
            profiles: list.map((p) => ({
              id: p.id,
              name: p.name,
              revision: p.revision,
              provider: p.provider,
              nodeId: p.node_id,
              executable: p.executable,
              model: p.model,
              reasoningEffort: p.reasoning_effort,
              enabled: !p.archived_at,
            })),
          });
        }),
      ]);
      initializeSelection();
    },
    async selectProject(id, opts) {
      await navigate(id, undefined, opts?.openLatestConversation);
    },
    async registerCwdProject() {
      await actions.registerProject(cwd);
    },
    async registerProject(rootPath, name) {
      const resolved = path.resolve(rootPath);
      const registered = await client.call('projects.register', {
        id: 'project-' + randomUUID(),
        name: (name?.trim() || path.basename(resolved) || resolved).slice(0, 100),
        root: resolved,
      });
      await refresh();
      await navigate(registered.id);
      return registered.id;
    },
    async ensureNoFolderProject() {
      const scratch = await client.call('projects.ensure_scratch', {});
      await refresh();
      await navigate(scratch.id);
      return scratch.id;
    },
    async removeProject(projectId) {
      await client.call('projects.remove', { project_id: projectId });
      if (state.activeProjectId === projectId) {
        patch({ ...emptyChat, activeProjectId: null, view: 'launchpad' });
      }
      await refresh();
    },
    async selectConversation(id, opts) {
      const projectId =
        activity.conversations.find((c) => c.id === id)?.projectId ??
        (await client.call('conversations.get', { conversation_id: id })).project_id;
      if (opts?.rememberReturn) remember();
      await navigate(projectId, id, false, opts?.targetView);
    },
    async createConversation(opts?: TuiCreateConversationOptions) {
      await startup;
      if (lifetime.signal.aborted) return;
      patch({ isSending: Boolean(opts?.initialText?.trim() || opts?.files?.length) });
      try {
        let targetProjectId = opts?.projectId;
        if (!targetProjectId) {
          if (opts?.useNoFolder) {
            targetProjectId = await actions.ensureNoFolderProject();
          } else if (opts?.createCwdProject) {
            targetProjectId = await actions.registerProject(cwd);
          } else if (state.activeProjectId) {
            targetProjectId = state.activeProjectId;
          } else {
            const exact = cwdProject();
            targetProjectId = exact ? exact.id : await actions.registerProject(cwd);
          }
        }
        const targetObj = activity?.projects.find((p) => p.id === targetProjectId);
        if (!targetObj?.open) {
          await client.call('projects.open', { project_id: targetProjectId });
        }
        await upload(targetProjectId, opts?.files);
        const created = await createChat(opts?.profileId, {
          projectId: targetProjectId,
          model: opts?.model,
          reasoningEffort: opts?.reasoningEffort,
        });
        if (opts?.title) {
          await client.call('conversations.update', {
            conversation_id: created.id,
            expected_revision: created.revision,
            title: opts.title,
          });
        }
        const chat = conversation(created);
        if (opts?.profileId) {
          patch({
            selectedProfileId: opts.profileId,
            ...(opts.model ? { selectedModel: opts.model } : {}),
            ...(opts.reasoningEffort ? { selectedReasoningEffort: opts.reasoningEffort } : {}),
          });
        }
        patch({
          ...emptyChat,
          activeProjectId: targetProjectId,
          view: 'chat',
          overlay: null,
          activeConversationId: chat.id,
          conversations: [chat, ...state.conversations.filter((c) => c.id !== chat.id)],
          pendingQuestions: [],
          pendingApprovals: [],
        });
        syncStreams();
        if (opts?.initialText?.trim() || opts?.files?.length) {
          await sendTurn(opts.initialText?.trim() ?? '', opts.files);
        } else {
          await refresh();
          await loadChat(chat.id);
        }
      } finally {
        patch({ isSending: false });
      }
    },
    async startChatWithMessage(text) {
      await actions.createConversation({
        initialText: text,
        profileId: state.selectedProfileId ?? undefined,
        model: state.selectedModel ?? undefined,
        reasoningEffort: state.selectedReasoningEffort ?? undefined,
      });
    },
    async selectAgentProfile(profileId) {
      const profile = state.profiles.find((p) => p.id === profileId);
      if (!profile) throw new Error('Agent 不存在');
      patch({
        selectedProfileId: profile.id,
        selectedModel: profile.model ?? null,
        selectedReasoningEffort: profile.reasoningEffort ?? null,
      });
      await actions.loadProfileModels(profileId).catch(() => {});
    },
    async discoverAgents(nodeId = 'local') {
      patch({ discoveringAgents: true });
      try {
        const report = await client.call('agent_profiles.discover', { node_id: nodeId });
        const list: TuiDiscoveredAgent[] = report.candidates.map((c) => ({
          candidateId: c.candidate_id,
          name: c.name,
          provider: c.provider,
          nodeId: c.node_id,
          executable: c.executable,
          executableArgs: c.executable_args,
          version: c.version,
          supported: c.supported,
          adoptable: c.adoptable,
          requiresConfiguration: c.requires_configuration,
          profileDraft: c.profile_draft,
        }));
        patch({ discoveredAgents: list });
      } finally {
        patch({ discoveringAgents: false });
      }
    },
    async registerAgentProfile(input: TuiRegisterAgentInput): Promise<TuiAgentProfile> {
      const created = await client.call('agent_profiles.create', {
        id: 'agent-' + randomUUID().slice(0, 8),
        name: input.name.trim(),
        node_id: input.nodeId?.trim() || 'local',
        provider: input.provider,
        ...(input.executable?.trim() ? { executable: input.executable.trim() } : {}),
        executable_args: input.executableArgs ?? [],
        ...(input.model?.trim() ? { model: input.model.trim() } : {}),
        ...(input.reasoningEffort?.trim()
          ? { reasoning_effort: input.reasoningEffort.trim() }
          : {}),
        web_search: input.webSearch ?? 'disabled',
        environment_keys: [],
      });
      await actions.refreshAll();
      const mapped: TuiAgentProfile = {
        id: created.id,
        name: created.name,
        provider: created.provider,
        nodeId: created.node_id,
        executable: created.executable,
        model: created.model,
        reasoningEffort: created.reasoning_effort,
        revision: created.revision,
        enabled: !created.archived_at,
      };
      return mapped;
    },
    async deleteAgentProfile(profileId) {
      const found = profiles.find((p) => p.id === profileId);
      if (!found) throw new Error('Agent 不存在');
      await client.call('agent_profiles.delete', {
        id: found.id,
        expected_revision: found.revision,
      });
      await actions.refreshAll();
    },
    async probeAgentProfile(profileId) {
      const report = await client.call('agent_profiles.probe', { id: profileId });
      const rec = object(report);
      const ok = rec.ready === true || rec.ok === true || rec.available === true;
      const ver =
        typeof rec.cli_version === 'string'
          ? rec.cli_version
          : typeof rec.version === 'string'
            ? rec.version
            : '';
      const msg =
        typeof rec.message === 'string'
          ? rec.message
          : typeof rec.reason === 'string'
            ? rec.reason
            : '';
      const summary = [ok ? '可用' : '需检查', ver, msg].filter(Boolean).join(' · ');
      actions.showToast(`成员检测: ${summary || '已完成'}`, ok ? 'success' : 'warn');
      return summary;
    },
    async cycleReasoningEffort() {
      const chat = state.view === 'chat' && state.activeConversationId ? active() : null;
      const id = chat?.agentProfileId ?? state.selectedProfileId;
      const profile = state.profiles.find((p) => p.id === id);
      const model = (chat ? chat.model : state.selectedModel) ?? profile?.model;
      const current =
        (chat ? chat.reasoningEffort : state.selectedReasoningEffort) ?? profile?.reasoningEffort;
      const choices = id
        ? state.modelsByProfile[id]?.find((m) => m.id === model)?.reasoningEfforts
        : undefined;
      const efforts = choices?.length ? choices : ['low', 'medium', 'high', 'max'];
      const next = efforts[(efforts.indexOf(current ?? '') + 1) % efforts.length];
      if (chat) await actions.updateConversationModel(model ?? '', next);
      else patch({ selectedReasoningEffort: next });
    },
    async jumpToBackgroundRun(run) {
      remember();
      await navigate(
        run.projectId,
        run.conversationId,
        false,
        run.swarmId ? 'swarm_overview' : 'chat',
      );
      if (run.swarmId && state.activeSwarmId !== run.swarmId)
        await actions.refreshSwarm(run.swarmId);
    },
    async returnToPreviousLocation() {
      const prev = state.previousLocation;
      if (!prev) return;
      if (prev.projectId)
        await navigate(prev.projectId, prev.conversationId ?? undefined, false, prev.view);
      else {
        patch({ ...emptyChat, activeProjectId: null, overlay: null, view: 'launchpad' });
        showProject();
        syncStreams();
      }
      patch({ previousLocation: null });
    },
    async loadControls(id, agent_profile_id) {
      const request = ++controlsRequest;
      patch({ controls: undefined });
      try {
        const [controls, flags] = await Promise.all([
          client.call('agent_profiles.controls', { agent_profile_id }),
          commandFeatures ??
            client.call('system.capabilities', {}).then((server) => server.features),
        ]);
        if (
          request !== controlsRequest ||
          state.activeConversationId !== id ||
          active().agentProfileId !== agent_profile_id
        )
          return;
        commandFeatures = flags;
        const { plan, compact, goal } = controls.functions;
        patch({
          controls: {
            ...controls,
            functions: {
              plan: { ...plan, supported: plan.supported && flags.conversation_plan_mode },
              compact: {
                ...compact,
                supported: compact.supported && flags.conversation_native_compaction,
              },
              goal: { ...goal, supported: goal.supported && flags.conversation_goals },
            },
          },
        });
      } catch (error) {
        if (request === controlsRequest && state.activeConversationId === id) report(error);
      }
    },
    async readSidecar(conversation_id) {
      const turns = await client.call('conversations.messages', { conversation_id, limit: 50 });
      const done =
        turns.length > 0 &&
        !['accepted', 'preparing', 'running', 'cancelling'].includes(turns.at(-1)!.status);
      return {
        done,
        text: turns
          .map((t) => t.text + '\n\n' + (t.assistant_text || t.error?.message || t.status))
          .join('\n\n'),
      };
    },
    async runCommand(name, arg = '', ceiling, files) {
      const id = state.activeConversationId;
      if (!id || state.view !== 'chat') {
        actions.showToast('请先打开会话', 'warn');
        return false;
      }
      if (state.isSending) {
        actions.showToast('正在提交，请稍候', 'warn');
        return false;
      }
      if (name === 'side' && !arg.trim()) {
        patch({ overlay: 'side_questions' });
        await actions.refreshSideQuestions?.(id).catch(report);
        return true;
      }
      patch({ isSending: true, overlay: null });
      try {
        const result = await executeSessionCommand(
          client,
          id,
          name,
          arg,
          state.controls,
          profiles,
          ceiling,
          files?.length ? projectId => upload(projectId, files) : undefined,
        );
        if (state.activeConversationId !== id) return true;
        if (name === 'side') {
          await actions.refreshSideQuestions?.(id).catch(report);
        }
        if (result) {
          patch({ commandReport: result, overlay: 'command_report' });
          return !result.swarmTask;
        }
        actions.showToast('/' + name + ' 已提交', 'success');
        await refresh().catch(report);
        if (name === 'swarm' && state.activeConversationId === id && state.activeSwarmId)
          actions.setView('swarm_overview');
        return true;
      } catch (error) {
        report(error);
        return false;
      } finally {
        patch({ isSending: false });
      }
    },
    async sendMessage(text, files) {
      patch({ isSending: true });
      try {
        await sendTurn(text, files);
      } finally {
        patch({ isSending: false });
      }
    },
    async cancelActiveTurn() {
      await client.call('conversations.cancel', { conversation_id: active().id });
      await refresh();
    },
    async listPromptFiles(path) {
      const { entries } = await client.call('files.list', { project_id: project(), path });
      return entries.map(entry => entry.path + (entry.kind === 'directory' ? '/' : ''));
    },
    async interject(text, mode = 'auto', files) {
      await client.call('conversations.interject', {
        ...turn(text), mode, ...await upload(project(), files),
      });
      await refresh().catch(report);
    },
    async interjectionAction(id, action, text) {
      const params = { id, conversation_id: active().id };
      if (action === 'edit')
        await client.call('conversations.interjection.edit', { ...params, text: text ?? '' });
      else await client.call(`conversations.interjection.${action}`, params);
      await refresh();
    },
    async answerQuestion(question_id, answers) {
      const project_id = project();
      const request = activity.elicitations.get(question_id);
      if (request)
        await client.call('questions.respond', {
          project_id,
          question_id,
          response: responseFor(request, answers),
        });
      else await client.call('questions.answer', { project_id, question_id, answers });
      await refresh();
    },
    async cancelQuestion(question_id) {
      const project_id = project();
      if (activity.elicitations.has(question_id))
        await client.call('questions.respond', {
          project_id,
          question_id,
          response: { action: 'cancel' },
        });
      else await client.call('questions.cancel', { project_id, question_id });
      await refresh();
    },
    async decideApproval(operation_id, approved, note) {
      await client.call('approvals.decide', {
        project_id: project(),
        operation_id,
        approved,
        note: note?.trim() || (approved ? 'Approved in TUI' : 'Denied in TUI'),
      });
      await refresh();
    },
    async loadProfileModels(id, refresh = false) {
      if (!refresh && state.modelsByProfile[id]) return;
      const found = profiles.find((p) => p.id === id);
      if (!found) throw new Error('Agent 不存在');
      const { revision, created_at, updated_at, archived_at, ...profile } = found;
      const result = await client.call('agent_profiles.models', { profile, refresh });
      patch({
        modelsByProfile: {
          ...state.modelsByProfile,
          [id]: result.models.map((m) => ({
            id: m.id,
            label: m.name,
            reasoningEfforts: m.reasoning_efforts.map((e) => e.id),
            defaultReasoningEffort: m.default_reasoning_effort ?? undefined,
          })),
        },
      });
    },
    async updateConversationModel(model, reasoning_effort) {
      if (state.view === 'launchpad') {
        patch({ selectedModel: model || null, selectedReasoningEffort: reasoning_effort ?? null });
        return;
      }
      const c = active();
      const info = await client.call('conversations.get', { conversation_id: c.id });
      await client.call('conversations.update', {
        conversation_id: c.id,
        expected_revision: c.revision,
        runtime_options: { ...info.runtime_options, model: model || undefined, reasoning_effort },
      });
      await refresh();
    },
    async connectNode(node_id) {
      await client.call('nodes.connect', { node_id, use_saved_credentials: true });
      await nodes();
    },
    async disconnectNode(node_id) {
      await client.call('nodes.disconnect', { node_id });
      await nodes();
    },
    async refreshSwarm(id = swarm()) {
      if (lifetime.signal.aborted) return;
      const request = ++swarmRequest,
        nav = navigation;
      const data = snapshot(await client.call('swarm.snapshot', { swarm_id: id }));
      if (request !== swarmRequest || nav !== navigation || lifetime.signal.aborted) return;
      const count = (status: string) => data.members.filter((m) => m.state === status).length;
      if (state.activeSwarmId !== id) {
        boardFilter = {};
        patch(inspector);
      }
      patch({
        activeSwarmId: id,
        swarmSnapshot: data,
        swarms: state.swarms.map((s) =>
          s.id === id
            ? {
                ...s,
                memberCount: data.members.length,
                workingCount: count('working'),
                waitingCount: count('waiting') + count('waiting_for_user'),
                failedCount: count('failed'),
              }
            : s,
        ),
        boardMessages: data.recentMessages,
      });
      const member = data.members.find((m) => m.name === state.inspectorMemberName);
      const follow = state.inspectorFollowActive && state.view === 'swarm_inspector';
      const target =
        follow && !member?.activeSessionId
          ? (data.members.find((m) => m.activeSessionId) ?? member ?? data.members[0])
          : member;
      if (target && target.name !== state.inspectorMemberName)
        await actions.selectInspectorMember(target.name);
      else if (!member && state.inspectorMemberName) patch(inspector);
      syncStreams();
      if (state.view === 'swarm_board') await actions.loadSwarmBoard(boardFilter);
    },
    async loadSwarmBoard(opts = {}) {
      boardFilter = opts;
      const swarm_id = swarm();
      const board = await client.call('swarm.board_read', { swarm_id, ...opts });
      if (state.activeSwarmId === swarm_id && opts === boardFilter)
        patch({ boardMessages: board.messages.map(boardRow) });
    },
    async selectInspectorMember(member_name) {
      const swarm_id = swarm();
      patch({
        ...inspector,
        view: 'swarm_inspector',
        inspectorMemberName: member_name,
        inspectorLoading: true,
      });
      syncStreams();
      try {
        const result = await client.call('swarm.member_sessions', { swarm_id, member_name });
        if (state.activeSwarmId !== swarm_id || state.inspectorMemberName !== member_name) return;
        patch({
          inspectorSessions: result.sessions.map((v) => ({
            sessionId: v.session_id,
            status: v.status,
            createdAt: v.created_at,
            preview: v.assistant_text,
          })),
        });
        await actions.inspectSwarmEvidence(member_name);
      } finally {
        if (state.inspectorMemberName === member_name) patch({ inspectorLoading: false });
      }
    },
    toggleInspectorFollowActive() {
      patch({ inspectorFollowActive: !state.inspectorFollowActive });
    },
    async inspectSwarmEvidence(member_name, op_id) {
      const swarm_id = swarm();
      const result = await client.call('swarm.inspect_evidence', {
        swarm_id,
        member_name,
        op_id,
        include_output: !!op_id,
      });
      if (state.activeSwarmId !== swarm_id || state.inspectorMemberName !== member_name) return;
      patch({
        inspectorEvidence: result.operations.map((op) => ({
          opId: op.op_id,
          kind: op.tool,
          status: op.status,
          createdAt: op.created_at,
          summary: op.command_summary?.executable ?? op.changed_paths.join(', '),
          ...(op.op_id === result.output?.operation_id
            ? { stdout: result.output.stdout, stderr: result.output.stderr }
            : {}),
          diff: op.op_id === result.diff_output?.operation_id ? result.diff_output.diff : undefined,
        })),
      });
    },
    async sendSwarmMemberMessage(member_name, text) {
      await client.call('swarm.member_message', {
        swarm_id: swarm(),
        member_name,
        text,
        idempotency_key: randomUUID(),
      });
      await refresh();
    },
    async cancelSwarmMember(target_name, reason) {
      await client.call('swarm.member_cancel', {
        swarm_id: swarm(),
        target_name,
        reason,
        idempotency_key: randomUUID(),
      });
      await refresh();
    },
    async killSwarmMember(target_name) {
      await client.call('swarm.member_kill', {
        swarm_id: swarm(),
        target_name,
        worktree_action: 'require_landed',
        idempotency_key: randomUUID(),
      });
      await refresh();
    },
    async switchSwarmMemberModel(target_name, model, reasoning_effort) {
      await client.call('swarm.member_switch_model', {
        swarm_id: swarm(),
        target_name,
        model,
        reasoning_effort,
        idempotency_key: randomUUID(),
      });
      await refresh();
    },
    async runSwarmLandPlan(member_names) {
      return JSON.stringify(
        await client.call('swarm.land_plan', { swarm_id: swarm(), member_names }),
        null,
        2,
      );
    },
    async runSwarmLandExecute(member_names) {
      const { snapshot: updated, ...result } = await client.call('swarm.land_execute', {
        swarm_id: swarm(),
        member_names,
        idempotency_key: randomUUID(),
      });
      if (updated.swarm.id === state.activeSwarmId) patch({ swarmSnapshot: snapshot(updated) });
      return JSON.stringify(result, null, 2);
    },
    async refreshContextUsage(conversationId = state.activeConversationId ?? undefined) {
      if (
        !conversationId ||
        state.activeConversationId !== conversationId ||
        !state.activeProjectId
      )
        return;
      await chatDashboard(state.activeProjectId, conversationId).catch(() => undefined);
    },
    async refreshDashboard(force = false) {
      const project_id = project();
      patch({ dashboardLoading: true });
      try {
        const chat = state.activeConversationId;
        const readings = await Promise.all(
          profiles.map(async (p) => {
            const current = chat && p.id === active().agentProfileId;
            const data = current
              ? await chatDashboard(project_id, chat, force)
              : await client.call('dashboard.profile_quota', {
                  project_id,
                  agent_profile_id: p.id,
                  refresh: force,
                });
            const q = data.quota;
            return {
              id: p.id,
              provider: p.provider,
              label: p.name,
              status: q.status,
              usedPct: q.windows[0]?.used_percent,
              resetAt: q.windows[0]?.resets_at ?? undefined,
              detail:
                q.reason ??
                q.windows
                  .map(
                    (w) =>
                      (w.label ?? w.id) +
                      ' ' +
                      (w.used_percent == null ? (w.remaining ?? '—') : w.used_percent + '%'),
                  )
                  .join(' · '),
            };
          }),
        );
        if (state.activeProjectId === project_id && state.activeConversationId === chat)
          patch({ quotaProviders: readings });
      } finally {
        patch({ dashboardLoading: false });
      }
    },
    async searchMemoryAndHistory(query) {
      const request = ++memoryRequest;
      patch({ memoryLoading: true });
      try {
        const [entries, results] = await Promise.all([
          client.call('memory.list', {
            query: query.trim() || undefined,
            project_id: state.activeProjectId ?? undefined,
            agent_profile_id: state.conversations.find((c) => c.id === state.activeConversationId)
              ?.agentProfileId,
          }),
          query.trim() ? client.call('history.search', { query }) : null,
        ]);
        if (request !== memoryRequest) return;
        patch({
          memories: entries
            .filter(
              (m) =>
                m.scope_kind === 'global' ||
                m.scope_id === state.activeProjectId ||
                m.scope_id ===
                  state.conversations.find((c) => c.id === state.activeConversationId)
                    ?.agentProfileId,
            )
            .map(memory),
          historyHits: (results?.hits ?? []).map((h) => ({
            docId: h.doc_id,
            projectId: h.project_id,
            conversationId: h.conversation_id ?? undefined,
            title: h.title,
            snippet: h.snippet,
            createdAt: h.created_at,
            kind: h.source_kind,
          })),
        });
      } finally {
        if (request === memoryRequest) patch({ memoryLoading: false });
      }
    },
    async readMemory(scope_kind, slug) {
      const scope_id =
        scope_kind === 'global'
          ? undefined
          : scope_kind === 'project'
            ? project()
            : active().agentProfileId;
      const result = await client.call('memory.get', { scope_kind, scope_id, slug });
      patch({ selectedMemory: result ? memory(result) : null });
    },
    async readHistory(doc_id) {
      const h = await client.call('history.get', { doc_id });
      patch({
        selectedHistory: {
          docId: doc_id,
          title: h.title,
          content: h.text,
          snippet: h.text,
          projectId: h.project_id,
          conversationId: h.conversation_id ?? undefined,
          kind: h.source_kind,
          createdAt: h.created_at,
        },
      });
    },
    toggleSessionPlan() {
      patch({ sessionPlanOpen: !state.sessionPlanOpen });
    },
    async refreshSideQuestions(conversationId = state.activeConversationId ?? undefined) {
      if (!conversationId) return;
      const request = ++sideQuestionsRequest;
      patch({ sideQuestionsLoading: true });
      try {
        const { items } = await client.call('conversations.side_questions.list', {
          conversation_id: conversationId,
        });
        const sideQuestions = await Promise.all(
          (items ?? []).map(async (item): Promise<TuiSideQuestion> => {
            let turns: ConversationTurn[] = [];
            if (item.sidecar_conversation_id) {
              turns = await client
                .call('conversations.messages', {
                  conversation_id: item.sidecar_conversation_id,
                  limit: 50,
                })
                .catch(() => []);
            }
            return {
              id: item.id,
              conversationId: item.host_conversation_id || conversationId,
              title: item.title || '旁路提问',
              status: item.status || 'empty',
              ...(item.updated_at ? { updatedAt: item.updated_at } : {}),
              messages: sideQuestionMessages(Array.isArray(turns) ? turns : []),
            };
          }),
        );
        if (
          request !== sideQuestionsRequest ||
          (state.activeConversationId && state.activeConversationId !== conversationId)
        )
          return;
        patch({ sideQuestions });
      } finally {
        if (request === sideQuestionsRequest) patch({ sideQuestionsLoading: false });
      }
    },
    async createSideQuestion(prompt, quoteText) {
      const conversation_id = active().id;
      const text = prompt.trim();
      if (!text) return;
      const quoted_text = quoteText?.trim() ?? '';
      const created = await client.call('conversations.side_questions.create', {
        conversation_id,
        id: 'sq-' + randomUUID(),
        quoted_text,
      });
      await client.call('conversations.side_questions.send', {
        conversation_id,
        side_question_id: created.id,
        id: 'turn-' + randomUUID(),
        idempotency_key: randomUUID(),
        text,
        ...(quoted_text ? { quoted_text } : {}),
      });
      await actions.refreshSideQuestions?.(conversation_id);
    },
    async sendSideQuestion(sideQuestionId, prompt) {
      const conversation_id = active().id;
      const text = prompt.trim();
      if (!text) return;
      await client.call('conversations.side_questions.send', {
        conversation_id,
        side_question_id: sideQuestionId,
        id: 'turn-' + randomUUID(),
        idempotency_key: randomUUID(),
        text,
      });
      await actions.refreshSideQuestions?.(conversation_id);
    },
    async cancelSideQuestion(sideQuestionId) {
      const conversation_id = active().id;
      await client.call('conversations.side_questions.cancel', {
        conversation_id,
        side_question_id: sideQuestionId,
      });
      await actions.refreshSideQuestions?.(conversation_id);
    },
    async deleteSideQuestion(sideQuestionId) {
      const conversation_id = active().id;
      await client.call('conversations.side_questions.delete', {
        conversation_id,
        side_question_id: sideQuestionId,
      });
      await actions.refreshSideQuestions?.(conversation_id);
    },
    async refreshPlugins(includeMarket = true) {
      const request = ++pluginsRequest;
      patch({ pluginsLoading: true });
      try {
        const [plugins, market] = await Promise.all([
          client.call('plugins.list', {}),
          includeMarket
            ? client
                .call('plugins.market.list', {})
                .catch((error) => {
                  report(error);
                  return null;
                })
            : Promise.resolve(null),
        ]);
        if (request !== pluginsRequest) return;
        const installed = (Array.isArray(plugins) ? plugins : []).map(pluginItem);
        const installedIds = new Set(installed.map((p) => p.id));
        patch({
          plugins: installed,
          ...(market && Array.isArray(market.plugins)
            ? { marketPlugins: market.plugins.map((p) => marketPluginItem(p, installedIds)) }
            : {}),
        });
      } finally {
        if (request === pluginsRequest) patch({ pluginsLoading: false });
      }
    },
    async setPluginEnabled(id, enabled) {
      const updated = pluginItem(await client.call('plugins.set_enabled', { id, enabled }));
      const list = state.plugins ?? [];
      patch({
        plugins: list.some((p) => p.id === updated.id)
          ? list.map((p) => (p.id === updated.id ? updated : p))
          : [...list, updated],
      });
    },
    async reloadPlugin(id) {
      const updated = pluginItem(await client.call('plugins.reload', { id }));
      const list = state.plugins ?? [];
      patch({
        plugins: list.some((p) => p.id === updated.id)
          ? list.map((p) => (p.id === updated.id ? updated : p))
          : [...list, updated],
      });
    },
    async installPlugin(source) {
      const installed = pluginItem(await client.call('plugins.install', { source }));
      const list = state.plugins ?? [];
      patch({
        plugins: [...list.filter((p) => p.id !== installed.id), installed],
        marketPlugins: (state.marketPlugins ?? []).map((p) =>
          p.id === installed.id ? { ...p, installed: true } : p,
        ),
      });
    },
    async removePlugin(id) {
      await client.call('plugins.remove', { id });
      patch({
        plugins: (state.plugins ?? []).filter((p) => p.id !== id),
        marketPlugins: (state.marketPlugins ?? []).map((p) =>
          p.id === id ? { ...p, installed: false } : p,
        ),
      });
    },
    async refreshArchivedConversations() {
      const request = ++archiveRequest;
      patch({ archiveLoading: true });
      try {
        const rows = await client.call('conversations.list_archived', {
          ...(state.activeProjectId ? { project_id: state.activeProjectId } : {}),
        });
        if (request !== archiveRequest) return;
        patch({
          archivedConversations: (Array.isArray(rows) ? rows : []).map(conversation),
        });
      } finally {
        if (request === archiveRequest) patch({ archiveLoading: false });
      }
    },
    async archiveConversation(conversationId) {
      const known =
        state.conversations.find((c) => c.id === conversationId) ??
        state.allConversations.find((c) => c.id === conversationId) ??
        state.archivedConversations?.find((c) => c.id === conversationId);
      const revision =
        known?.revision ??
        (await client.call('conversations.get', { conversation_id: conversationId })).revision;
      const result = await client.call('conversations.archive', {
        conversation_id: conversationId,
        expected_revision: revision,
        archived: true,
      });
      const archived = conversation(result);
      const remaining = state.conversations.filter((c) => c.id !== conversationId);
      const remainingAll = state.allConversations.filter((c) => c.id !== conversationId);
      const archivedConversations = [
        archived,
        ...(state.archivedConversations ?? []).filter((c) => c.id !== conversationId),
      ];
      if (activity)
        activity.conversations = activity.conversations.filter((c) => c.id !== conversationId);
      if (state.activeConversationId === conversationId) {
        const next = remaining[0] ?? null;
        patch({
          ...emptyChat,
          conversations: remaining,
          allConversations: remainingAll,
          archivedConversations,
          activeConversationId: next?.id ?? null,
          view: next ? 'chat' : 'launchpad',
        });
        if (next) await loadChat(next.id);
        else syncStreams();
      } else {
        patch({ conversations: remaining, allConversations: remainingAll, archivedConversations });
      }
    },
    async restoreConversation(conversationId) {
      const known =
        state.archivedConversations?.find((c) => c.id === conversationId) ??
        state.conversations.find((c) => c.id === conversationId) ??
        state.allConversations.find((c) => c.id === conversationId);
      const revision =
        known?.revision ??
        (await client.call('conversations.get', { conversation_id: conversationId })).revision;
      const result = await client.call('conversations.archive', {
        conversation_id: conversationId,
        expected_revision: revision,
        archived: false,
      });
      const final =
        result && typeof result.id === 'string' && result.archived !== true
          ? result
          : await client.call('conversations.restore', {
              conversation_id: conversationId,
              expected_revision:
                typeof result?.revision === 'number' ? result.revision : revision,
            });
      const restored = conversation(final);
      const archivedConversations = (state.archivedConversations ?? []).filter(
        (c) => c.id !== conversationId,
      );
      const allConversations = [
        restored,
        ...state.allConversations.filter((c) => c.id !== conversationId),
      ];
      if (activity && !activity.conversations.some((c) => c.id === restored.id)) {
        activity.conversations = [
          { ...restored, pendingQuestionsCount: 0, pendingApprovalsCount: 0 },
          ...activity.conversations,
        ];
      }
      patch({
        archivedConversations,
        allConversations,
        ...(restored.projectId === state.activeProjectId
          ? {
              conversations: [
                restored,
                ...state.conversations.filter((c) => c.id !== conversationId),
              ],
            }
          : {}),
      });
    },
    async clearArchivedConversations() {
      const list = await client.call('conversations.list_archived', {
        ...(state.activeProjectId ? { project_id: state.activeProjectId } : {}),
      });
      const items = Array.isArray(list) ? list : [];
      const remaining: TuiConversation[] = [];
      let cleared = 0;
      for (const item of items) {
        try {
          const deleted = await client.call('conversations.delete', {
            conversation_id: item.id,
            expected_revision: item.revision,
          });
          await client.call('conversations.purge', {
            conversation_id: item.id,
            expected_revision:
              typeof deleted?.revision === 'number' ? deleted.revision : item.revision + 1,
          });
          cleared++;
        } catch {
          remaining.push(conversation(item));
        }
      }
      patch({ archivedConversations: remaining });
      if (remaining.length)
        throw new Error(`已清理 ${cleared} 个归档会话，${remaining.length} 个未能清理`);
    },
  };
  function stopStreams() {
    for (const controller of subscriptions.values()) controller.abort();
    subscriptions.clear();
    interrupted.clear();
  }
  async function heartbeat() {
    if (!connection || lifetime.signal.aborted) return;
    try {
      patch({
        daemonStatus: await connection.pollStatus(),
        connectionPhase: 'connected',
        connectionError: null,
      });
      syncStreams();
    } catch {
      stopStreams();
      patch({ connectionPhase: 'reconnecting' });
      try {
        connection = await connection.reconnect();
        client = connection.client;
        if (lifetime.signal.aborted) return connection.close();
        patch({
          connectionPhase: 'connected',
          daemonStatus: connection.status,
          connectionError: null,
        });
        await actions.refreshAll();
      } catch (error) {
        patch({ connectionPhase: 'disconnected', connectionError: String(error) });
      }
    }
    if (!lifetime.signal.aborted) poll = setTimeout(heartbeat, 5000);
  }
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions: new Proxy(actions, {
      get(target, key: keyof TuiActions) {
        const action = target[key];
        return (...args: unknown[]) => {
          if (typeof action !== 'function') return undefined;
          const result: unknown = Reflect.apply(action, target, args);
          if (result instanceof Promise) void result.catch(report);
          return result;
        };
      },
    }),
    start() {
      return (startup ??= (async () => {
        try {
          if (!options.client)
            connection ??= await ensureDaemonConnection({
              signal: lifetime.signal,
              onPhase: (connectionPhase) => patch({ connectionPhase }),
            });
          client = options.client ?? connection!.client;
          if (lifetime.signal.aborted) return client.close();
          patch({ connectionPhase: 'connected', daemonStatus: connection?.status ?? null });
          if (connection) poll = setTimeout(heartbeat, 5000);
          syncStreams();
          await actions.refreshAll();
          if (options.conversation) return await actions.selectConversation(options.conversation);
          const match = cwdProject();
          if (match) await navigate(match.id);
        } catch (error) {
          patch({ connectionPhase: 'error', connectionError: String(error) });
          throw error;
        }
      })());
    },
    async dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      clearTimeout(refreshTimer);
      clearTimeout(poll);
      stopStreams();
      listeners.clear();
      if (connection) connection.close();
      else client?.close();
    },
    getExitSummary() {
      const activeBackgroundCount = state.backgroundRuns.length;
      return {
        hasActiveWork:
          !!state.daemonStatus?.hasActiveWork ||
          activeBackgroundCount > 0 ||
          state.conversations.some((c) => c.isRunning),
        activeBackgroundCount,
        headless: !!state.daemonStatus?.headless,
      };
    },
  };
}
