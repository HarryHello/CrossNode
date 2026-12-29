export type ConnectionPhase =
  | 'connecting'
  | 'spawning_daemon'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface DaemonRuntimeMismatch {
  expectedVersion: string;
  actualVersion: string | null;
  expectedBuildId?: string | null;
  actualBuildId?: string | null;
  expectedRuntimeRoot?: string | null;
  actualRuntimeRoot?: string | null;
  reason: string;
}

export interface DaemonStatus {
  origin: string;
  pid: number | null;
  headless: boolean;
  version: string | null;
  buildId?: string | null;
  runtimeRoot?: string | null;
  canStopIdle?: boolean;
  runtimeMismatch?: DaemonRuntimeMismatch | null;
  activeClients: number;
  hasActiveWork: boolean;
  idleDurationMs: number;
  idleExitMs: number | null;
}

export type PrimaryView =
  | 'launchpad'
  | 'chat'
  | 'swarm_overview'
  | 'swarm_board'
  | 'swarm_inspector';

export type OverlayKind =
  | null
  | 'command_report'
  | 'command_palette'
  | 'new_session'
  | 'session_picker'
  | 'project_manager'
  | 'agents_manager'
  | 'background_supervisor'
  | 'quota_dashboard'
  | 'memory_history'
  | 'side_questions'
  | 'plugins'
  | 'archive'
  | 'model_picker'
  | 'node_picker'
  | 'help';

export type TuiAgentProvider =
  | 'claude'
  | 'codex'
  | 'dsh'
  | 'antigravity'
  | 'minimax'
  | 'zcode'
  | 'grok'
  | 'pi';

export interface TuiToast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warn' | 'error';
}

export interface TuiProject {
  id: string;
  name: string;
  root: string;
  nodeId: string;
  noFolder?: boolean;
  open?: boolean;
  activeWorktreeCount?: number;
  permissionMode?: string;
  updatedAt?: string;
}

export interface TuiCwdResolution {
  kind: 'exact_single' | 'none' | 'ambiguous';
  exactProject: TuiProject | null;
  matchingProjects: TuiProject[];
  reason: string;
}

export interface TuiAgentProfile {
  id: string;
  name: string;
  provider: string;
  nodeId?: string;
  executable?: string;
  model?: string;
  reasoningEffort?: string;
  revision: number;
  enabled?: boolean;
}

export interface TuiDiscoveredAgent {
  candidateId: string;
  name: string;
  provider: TuiAgentProvider;
  nodeId: string;
  executable: string | null;
  executableArgs: string[];
  version: string | null;
  supported: boolean;
  adoptable: boolean;
  requiresConfiguration: string[];
  profileDraft: {
    name: string;
    node_id: string;
    provider: TuiAgentProvider;
    executable: string;
    executable_args: string[];
    environment_keys: string[];
    web_search: 'disabled' | 'live';
  } | null;
}

export interface TuiCreateConversationOptions {
  projectId?: string;
  createCwdProject?: boolean;
  useNoFolder?: boolean;
  profileId?: string;
  model?: string;
  reasoningEffort?: string;
  title?: string;
  initialText?: string;
  files?: File[];
}

export interface TuiRegisterAgentInput {
  webSearch?: 'disabled' | 'live';
  name: string;
  provider: TuiAgentProvider;
  nodeId?: string;
  executable?: string;
  executableArgs?: string[];
  model?: string;
  reasoningEffort?: string;
}

export interface TuiModelOption {
  id: string;
  label: string;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
}

export interface TuiNode {
  id: string;
  name: string;
  kind: string;
  status: string;
  host?: string;
  platform?: string;
  cpuPct?: number | null;
  memPct?: number | null;
  latencyMs?: number | null;
}

export interface TuiConversation {
  id: string;
  projectId: string;
  title: string;
  status: string;
  revision: number;
  agentProfileId: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  activeSessionId?: string | null;
  activeTurnId?: string | null;
  updatedAt?: string;
  isRunning: boolean;
  hasSwarm?: boolean;
  pendingQuestionsCount?: number;
  pendingApprovalsCount?: number;
}

export interface TuiToolCall {
  id: string;
  name: string;
  summary?: string;
  status: 'running' | 'completed' | 'failed' | 'pending_approval';
  inputPreview?: string;
  outputPreview?: string;
  diffText?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface ChatFileChange {
  path: string;
  added?: number;
  removed?: number;
  status?: string;
}

export interface ContextUsageSnapshot {
  usedTokens: number | null;
  windowTokens: number | null;
  usedPercent: number | null;
  quality: 'exact' | 'estimated' | 'unavailable';
  updatedAt?: string;
}

export interface TuiTurnMessage {
  id: string;
  turnId?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  attachmentNames?: string[];
  text: string;
  createdAt?: string;
  status?: 'streaming' | 'completed' | 'failed' | 'cancelled';
  toolCalls?: TuiToolCall[];
  fileChanges?: ChatFileChange[];
  reasoning?: string;
  provider?: string;
  model?: string;
  error?: string;
}

export interface TuiInterjection {
  attachmentNames?: string[];
  id: string;
  text: string;
  mode: 'auto' | 'queue' | 'steer';
  status: string;
  createdAt?: string;
  position?: number;
}

export interface TuiQuestionItem {
  id: string;
  question: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  allowCustom?: boolean;
  secret?: boolean;
}

export interface TuiPendingQuestion {
  id: string;
  projectId: string;
  conversationId?: string;
  kind?: 'question' | 'elicitation';
  title?: string;
  prompt?: string;
  items: TuiQuestionItem[];
  createdAt?: string;
}

export interface TuiPendingApproval {
  operationId: string;
  projectId: string;
  conversationId?: string;
  toolName?: string;
  summary: string;
  detail?: string;
  riskLevel?: string;
  createdAt?: string;
}

export interface TuiSwarmSummary {
  id: string;
  projectId: string;
  hostConversationId?: string;
  title: string;
  goal?: string;
  status: string;
  memberCount: number;
  workingCount: number;
  waitingCount: number;
  failedCount: number;
  updatedAt?: string;
}

export interface TuiSwarmWorkstream {
  id: string;
  title: string;
  status: string;
  owner?: string | null;
  summary?: string;
  checkoutId?: string | null;
  verifiedTreeOid?: string | null;
}

export interface TuiSwarmMemberError {
  code?: string;
  message: string;
}

export interface TuiSwarmMember {
  name: string;
  role: 'coordinator' | 'worker';
  provider: string;
  model?: string;
  reasoningEffort?: string;
  permission?: string;
  accessScope?: import('../../../swarm/src/contracts.ts').SwarmMemberAccessScope;
  state: string;
  runtime?: string;
  checkoutId?: string;
  branch?: string;
  lastError?: TuiSwarmMemberError | null;
  lastActivity?: string;
  wakeCount?: number;
  activeSessionId?: string | null;
}

export interface TuiSwarmBoardMessage {
  seq: number;
  sender: string;
  kind: string;
  priority?: string;
  mentions: string[];
  body: string;
  replyToSeq?: number | null;
  createdAt?: string;
  evidenceOpIds?: string[];
  changedPaths?: string[];
}

export interface TuiSwarmEvidenceEntry {
  opId: string;
  kind?: string;
  summary?: string;
  status?: string;
  diff?: string;
  stdout?: string;
  stderr?: string;
  createdAt?: string;
}

export interface TuiSwarmMemberSession {
  sessionId: string;
  status?: string;
  createdAt?: string;
  preview?: string;
}

export interface TuiSwarmAuthorizedSlot {
  slotId: string;
  provider: string;
  model?: string;
  reasoningEffort?: string;
  displayLabel?: string;
  spawnedCount?: number;
}

export interface TuiSwarmSnapshot {
  id: string;
  title: string;
  goal: string;
  status: string;
  epoch?: number;
  wakeCount?: number;
  wakeLimit?: number;
  decisions: string[];
  workstreams: TuiSwarmWorkstream[];
  members: TuiSwarmMember[];
  recentMessages: TuiSwarmBoardMessage[];
  authorizedSlots?: TuiSwarmAuthorizedSlot[];
  landings?: Array<Record<string, unknown>>;
}

export interface TuiSessionTaskItem {
  id?: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'failed';
  activeForm?: string;
}

export interface TuiSessionTaskPlan {
  scope: 'session' | 'turn';
  title?: string;
  items: TuiSessionTaskItem[];
}

export interface TuiSideQuestionMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: string;
}

export interface TuiSideQuestion {
  id: string;
  conversationId: string;
  title: string;
  status: string;
  updatedAt?: string;
  messages: TuiSideQuestionMessage[];
}

export interface TuiPluginItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  source?: string;
  status?: string;
  error?: string | null;
}

export interface TuiMarketPluginItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  source?: string;
  installed?: boolean;
}

export interface TuiBackgroundRun {
  id: string;
  kind: 'conversation' | 'swarm';
  projectId: string;
  projectName: string;
  conversationId?: string;
  swarmId?: string;
  title: string;
  status: string;
  activeCount?: number;
  attentionCount?: number;
  attentionKind?: 'question' | 'approval' | 'error' | null;
  summary?: string;
  updatedAt?: string;
}

export interface TuiQuotaProvider {
  id: string;
  provider: string;
  label: string;
  status: string;
  usedPct?: number | null;
  remainingText?: string;
  resetAt?: string;
  detail?: string;
}

export interface TuiMemoryEntry {
  scopeKind: 'project' | 'profile' | 'global';
  slug: string;
  title: string;
  summary: string;
  revision?: number;
  updatedAt?: string;
  tags?: string[];
  content?: string;
}

export interface TuiHistoryHit {
  docId: string;
  conversationId?: string;
  projectId?: string;
  title?: string;
  snippet: string;
  kind?: string;
  createdAt?: string;
  content?: string;
}

export interface TuiReturnLocation {
  projectId: string | null;
  conversationId: string | null;
  view: PrimaryView;
}

export interface TuiState {
  controls?: import('./session-commands.ts').Controls;
  commandReport?: import('./session-commands.ts').CommandReport;
  connectionPhase: ConnectionPhase;
  connectionError: string | null;
  daemonStatus: DaemonStatus | null;
  cwd: string;
  view: PrimaryView;
  overlay: OverlayKind;
  rightRailOpen: boolean;
  toast: TuiToast | null;
  previousLocation: TuiReturnLocation | null;

  projects: TuiProject[];
  cwdResolution: TuiCwdResolution;
  activeProjectId: string | null;
  conversations: TuiConversation[];
  allConversations: TuiConversation[];
  activeConversationId: string | null;

  messages: TuiTurnMessage[];
  streamingText: string;
  streamingActivity: string | null;
  isSending: boolean;

  interjections: TuiInterjection[];
  pendingQuestions: TuiPendingQuestion[];
  pendingApprovals: TuiPendingApproval[];

  profiles: TuiAgentProfile[];
  discoveredAgents: TuiDiscoveredAgent[];
  discoveringAgents: boolean;
  selectedProfileId: string | null;
  selectedModel: string | null;
  selectedReasoningEffort: string | null;
  modelsByProfile: Record<string, TuiModelOption[]>;
  nodes: TuiNode[];

  swarms: TuiSwarmSummary[];
  activeSwarmId: string | null;
  swarmSnapshot: TuiSwarmSnapshot | null;
  boardMessages: TuiSwarmBoardMessage[];

  inspectorMemberName: string | null;
  inspectorFollowActive: boolean;
  inspectorLiveText: string;
  inspectorEvents: string[];
  inspectorEvidence: TuiSwarmEvidenceEntry[];
  inspectorSessions: TuiSwarmMemberSession[];
  inspectorLoading: boolean;

  backgroundRuns: TuiBackgroundRun[];
  contextUsage: ContextUsageSnapshot | null;
  quotaProviders: TuiQuotaProvider[];
  dashboardLoading: boolean;

  memories: TuiMemoryEntry[];
  selectedMemory: TuiMemoryEntry | null;
  historyHits: TuiHistoryHit[];
  selectedHistory: TuiHistoryHit | null;
  memoryLoading: boolean;

  sessionPlan?: TuiSessionTaskPlan | null;
  sessionPlanOpen?: boolean;
  sideQuestions?: TuiSideQuestion[];
  sideQuestionsLoading?: boolean;
  plugins?: TuiPluginItem[];
  marketPlugins?: TuiMarketPluginItem[];
  pluginsLoading?: boolean;
  archivedConversations?: TuiConversation[];
  archiveLoading?: boolean;
}

export interface TuiActions {
  setView(view: PrimaryView): void;
  setOverlay(overlay: OverlayKind): void;
  toggleRightRail(): void;
  showToast(text: string, tone?: TuiToast['tone']): void;
  clearToast(): void;

  refreshAll(): Promise<void>;
  selectProject(projectId: string, opts?: { openLatestConversation?: boolean }): Promise<void>;
  registerCwdProject(): Promise<void>;
  registerProject(rootPath: string, name?: string): Promise<string>;
  ensureNoFolderProject(): Promise<string>;
  removeProject(projectId: string): Promise<void>;
  selectConversation(
    conversationId: string,
    opts?: { rememberReturn?: boolean; targetView?: PrimaryView },
  ): Promise<void>;
  createConversation(opts?: TuiCreateConversationOptions): Promise<void>;
  startChatWithMessage(text: string): Promise<void>;
  selectAgentProfile(profileId: string): Promise<void>;
  discoverAgents(nodeId?: string): Promise<void>;
  registerAgentProfile(input: TuiRegisterAgentInput): Promise<TuiAgentProfile>;
  deleteAgentProfile(profileId: string): Promise<void>;
  probeAgentProfile(profileId: string): Promise<string>;
  cycleReasoningEffort(): Promise<void>;
  jumpToBackgroundRun(run: TuiBackgroundRun): Promise<void>;
  returnToPreviousLocation(): Promise<void>;

  runCommand(
    name: string,
    arg?: string,
    ceiling?: 'read_only' | 'workspace_full',
    files?: File[],
  ): Promise<boolean>;
  loadControls(id: string, profile: string): Promise<void>;
  readSidecar(id: string): Promise<{ done: boolean; text: string }>;
  sendMessage(text: string, files?: File[]): Promise<void>;
  cancelActiveTurn(): Promise<void>;
  listPromptFiles(path: string): Promise<string[]>;
  interject(text: string, mode?: 'auto' | 'queue' | 'steer', files?: File[]): Promise<void>;
  interjectionAction(
    interjectionId: string,
    action: 'pause' | 'resume' | 'cancel' | 'send_now' | 'edit',
    text?: string,
  ): Promise<void>;

  answerQuestion(
    questionId: string,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ): Promise<void>;
  cancelQuestion(questionId: string): Promise<void>;
  decideApproval(operationId: string, approved: boolean, note?: string): Promise<void>;

  loadProfileModels(profileId: string, refresh?: boolean): Promise<void>;
  updateConversationModel(model: string, reasoningEffort?: string): Promise<void>;
  connectNode(nodeId: string): Promise<void>;
  disconnectNode(nodeId: string): Promise<void>;

  refreshSwarm(swarmId?: string): Promise<void>;
  loadSwarmBoard(opts?: { sender?: string; limit?: number }): Promise<void>;
  selectInspectorMember(memberName: string): Promise<void>;
  toggleInspectorFollowActive(): void;
  inspectSwarmEvidence(memberName: string, opId?: string): Promise<void>;
  sendSwarmMemberMessage(memberName: string, text: string): Promise<void>;
  cancelSwarmMember(memberName: string, reason?: string): Promise<void>;
  killSwarmMember(memberName: string): Promise<void>;
  switchSwarmMemberModel(
    memberName: string,
    model: string,
    reasoningEffort?: string,
  ): Promise<void>;
  runSwarmLandPlan(memberNames: string[]): Promise<string>;
  runSwarmLandExecute(memberNames: string[]): Promise<string>;

  refreshContextUsage(conversationId?: string): Promise<void>;
  refreshDashboard(forceQuotaRefresh?: boolean): Promise<void>;
  searchMemoryAndHistory(query: string): Promise<void>;
  readMemory(scopeKind: 'project' | 'profile' | 'global', slug: string): Promise<void>;
  readHistory(docId: string): Promise<void>;

  toggleSessionPlan(): void;
  refreshSideQuestions(conversationId?: string): Promise<void>;
  createSideQuestion(prompt: string, quoteText?: string): Promise<void>;
  sendSideQuestion(sideQuestionId: string, prompt: string): Promise<void>;
  cancelSideQuestion(sideQuestionId: string): Promise<void>;
  deleteSideQuestion(sideQuestionId: string): Promise<void>;
  refreshPlugins(includeMarket?: boolean): Promise<void>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<void>;
  reloadPlugin(pluginId: string): Promise<void>;
  installPlugin(source: string): Promise<void>;
  removePlugin(pluginId: string): Promise<void>;
  refreshArchivedConversations(): Promise<void>;
  archiveConversation(conversationId: string): Promise<void>;
  restoreConversation(conversationId: string): Promise<void>;
  clearArchivedConversations(): Promise<void>;
}

export interface TuiStore {
  getState(): TuiState;
  subscribe(listener: () => void): () => void;
  actions: TuiActions;
  start(): Promise<void>;
  dispose(): Promise<void>;
  getExitSummary(): { hasActiveWork: boolean; activeBackgroundCount: number; headless: boolean };
}
