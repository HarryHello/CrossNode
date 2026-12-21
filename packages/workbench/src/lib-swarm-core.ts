import { escapeRegExp, swarmSlotCandidates, type SlotProfile } from '../../client/src/swarm-slots.ts';
export * from '../../client/src/swarm-slots.ts';

/** Per-turn authorized slot snapshot stored on `turn.swarm.authorized_slots`. */
export interface TurnSwarmAuthorizedSlot {
  slot_id?: string;
  agent_profile_id?: string;
  provider: string;
  node_id?: string;
  model?: string | null;
  model_provider?: string | null;
  reasoning_effort?: string | null;
  max_instances?: number;
  display_label: string;
}

/** Optional metadata attached by the coordinator onto host conversation turns belonging to a Swarm. */
export interface TurnSwarmMeta {
  swarm_id: string;
  role: 'coordinator';
  phase: 'dispatch' | 'report';
  is_followup_report?: boolean;
  authorized_slots?: readonly TurnSwarmAuthorizedSlot[];
}

/** Type-safe accessor for optional `turn.swarm` metadata so callers stay decoupled from client type versions. */
export function turnSwarmMeta(turn: unknown): TurnSwarmMeta | null {
  if (!turn || typeof turn !== 'object') return null;
  const raw = (turn as { swarm?: unknown }).swarm;
  if (!raw || typeof raw !== 'object') return null;
  const meta = raw as Record<string, unknown>;
  if (typeof meta.swarm_id !== 'string' || !meta.swarm_id) return null;
  if (meta.role !== 'coordinator') return null;
  if (meta.phase !== 'dispatch' && meta.phase !== 'report') return null;
  let authorizedSlots: TurnSwarmAuthorizedSlot[] | undefined;
  if (Array.isArray(meta.authorized_slots)) {
    const parsed: TurnSwarmAuthorizedSlot[] = [];
    for (const entry of meta.authorized_slots) {
      if (!entry || typeof entry !== 'object') continue;
      const slot = entry as Record<string, unknown>;
      const provider = typeof slot.provider === 'string' ? slot.provider.trim() : '';
      const displayLabel = typeof slot.display_label === 'string' ? slot.display_label.trim() : '';
      if (!provider || !displayLabel) continue;
      parsed.push({
        ...(typeof slot.slot_id === 'string' && slot.slot_id ? { slot_id: slot.slot_id } : {}),
        ...(typeof slot.agent_profile_id === 'string' && slot.agent_profile_id
          ? { agent_profile_id: slot.agent_profile_id }
          : {}),
        provider,
        ...(typeof slot.node_id === 'string' && slot.node_id ? { node_id: slot.node_id } : {}),
        model: typeof slot.model === 'string' && slot.model.trim() ? slot.model.trim() : null,
        ...(typeof slot.model_provider === 'string' && slot.model_provider.trim()
          ? { model_provider: slot.model_provider.trim() }
          : {}),
        reasoning_effort:
          typeof slot.reasoning_effort === 'string' && slot.reasoning_effort.trim()
            ? slot.reasoning_effort.trim()
            : null,
        ...(typeof slot.max_instances === 'number' ? { max_instances: slot.max_instances } : {}),
        display_label: displayLabel,
      });
    }
    if (parsed.length > 0) authorizedSlots = parsed;
  }
  return {
    swarm_id: meta.swarm_id,
    role: 'coordinator',
    phase: meta.phase,
    ...(typeof meta.is_followup_report === 'boolean' ? { is_followup_report: meta.is_followup_report } : {}),
    ...(authorizedSlots ? { authorized_slots: authorizedSlots } : {}),
  };
}

/** Structured `@Agent` mention metadata rendered as a capsule inside sent Swarm user bubbles. */
export interface SentMentionInfo {
  label: string;
  provider: string;
  model?: string | null;
  effort?: string | null;
  authorized?: boolean;
}

export type SentMentionSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; raw: string; mention: SentMentionInfo };

export interface SwarmMentionsSnapshotLike {
  swarm: { id: string };
  authorized_slots?: ReadonlyArray<{
    slot_id?: string;
    epoch?: number;
    agent_profile_id?: string;
    provider: string;
    model?: string | null;
    reasoning_effort?: string | null;
    display_label: string;
  }> | null;
}

const LEADING_SWARM_SLASH_RE = /^[ \t]*\/swarm(?:[ \t\r\n]|$)/i;

function resolveSlotMentionLabel(
  slot: {
    agent_profile_id?: string | null;
    display_label?: string | null;
    model?: string | null;
  },
  profilesById: ReadonlyMap<string, SlotProfile>,
): string {
  const raw = typeof slot.display_label === 'string' ? slot.display_label.trim() : '';
  const model = typeof slot.model === 'string' ? slot.model.trim() : '';
  if (raw) {
    if (model) {
      const suffix = ` · ${model}`;
      if (raw.endsWith(suffix) && raw.length > suffix.length) {
        return raw.slice(0, -suffix.length).trim();
      }
      const profileName = slot.agent_profile_id
        ? profilesById.get(slot.agent_profile_id)?.name?.trim()
        : '';
      if (profileName && raw.startsWith(`${profileName} · `)) {
        return profileName;
      }
    }
    return raw;
  }
  return slot.agent_profile_id ? (profilesById.get(slot.agent_profile_id)?.name?.trim() ?? '') : '';
}

/**
 * Resolves `@Agent` mention capsules to display for a sent user turn.
 * Only activates for Swarm user turns (`turn.swarm.phase === 'dispatch'` or leading `/swarm`),
 * so ordinary chat turns containing `@...` remain plain text.
 */
export function resolveTurnSentMentions<P extends SlotProfile>(
  turn: { text?: string | null; swarm?: unknown } | null | undefined,
  swarmSnapshot?: SwarmMentionsSnapshotLike | null,
  profiles: readonly P[] = [],
): SentMentionInfo[] {
  if (!turn) return [];
  const text = typeof turn.text === 'string' ? turn.text : '';
  const swarmMeta = turnSwarmMeta(turn);
  const isSwarmUserTurn = swarmMeta?.phase === 'dispatch' || LEADING_SWARM_SLASH_RE.test(text);
  if (!isSwarmUserTurn) return [];

  const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));

  // Priority 1: exact per-turn slots attached to `turn.swarm.authorized_slots`.
  if (swarmMeta?.authorized_slots && swarmMeta.authorized_slots.length > 0) {
    const exact: SentMentionInfo[] = [];
    for (const slot of swarmMeta.authorized_slots) {
      const label = resolveSlotMentionLabel(slot, profilesById);
      if (!label) continue;
      exact.push({
        label,
        provider: slot.provider,
        model: slot.model ?? null,
        effort: slot.reasoning_effort ?? null,
        authorized: true,
      });
    }
    if (exact.length > 0) return exact;
  }

  // Priority 2: historical fallback from `swarmSnapshot.authorized_slots` (latest epoch / last entry per label).
  const byLabel = new Map<string, { epoch: number; mention: SentMentionInfo }>();
  if (
    swarmSnapshot &&
    (!swarmMeta || swarmSnapshot.swarm.id === swarmMeta.swarm_id) &&
    Array.isArray(swarmSnapshot.authorized_slots)
  ) {
    for (const slot of swarmSnapshot.authorized_slots) {
      const label = resolveSlotMentionLabel(slot, profilesById);
      if (!label) continue;
      const slotEpoch = typeof slot.epoch === 'number' ? slot.epoch : 0;
      const prev = byLabel.get(label);
      if (!prev || slotEpoch >= prev.epoch) {
        byLabel.set(label, {
          epoch: slotEpoch,
          mention: {
            label,
            provider: slot.provider,
            model: slot.model ?? null,
            effort: slot.reasoning_effort ?? null,
            authorized: true,
          },
        });
      }
    }
  }

  const resolved: SentMentionInfo[] = Array.from(byLabel.values(), (entry) => entry.mention);

  // Priority 3: profile fallback for older closed swarms not present in `swarmSnapshot`.
  for (const profile of swarmSlotCandidates(profiles)) {
    const label = profile.name.trim();
    if (!label || byLabel.has(label)) continue;
    const mention: SentMentionInfo = {
      label,
      provider: profile.provider,
      model: profile.model ?? null,
      effort: profile.reasoning_effort ?? null,
      authorized: true,
    };
    byLabel.set(label, { epoch: -1, mention });
    resolved.push(mention);
  }

  return resolved;
}

/**
 * Splits sent message text into alternating plain-text and matched `@Agent` mention segments,
 * respecting email boundaries (`user@host`), Chinese punctuation (`，@Agent`), full-width `＠`,
 * adjacent `@A@B`, longest-label-first matching, and sequential per-label consumption.
 */
export function splitTextWithSentMentions(
  text: string,
  mentions: readonly SentMentionInfo[],
): SentMentionSegment[] {
  if (!text) return [];
  if (!mentions.length) return [{ type: 'text', text }];

  const queues = new Map<string, SentMentionInfo[]>();
  const cursors = new Map<string, number>();
  for (const mention of mentions) {
    const label = mention.label.trim();
    if (!label) continue;
    const list = queues.get(label);
    if (list) list.push(mention);
    else queues.set(label, [mention]);
  }
  if (queues.size === 0) return [{ type: 'text', text }];

  const sortedLabels = Array.from(queues.keys()).sort((a, b) => b.length - a.length);
  const alternation = sortedLabels.map(escapeRegExp).join('|');
  const pattern = new RegExp(`[@＠](${alternation})(?![A-Za-z0-9_-])`, 'gu');

  const segments: SentMentionSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const prevWasMention =
      start === lastIndex &&
      segments.length > 0 &&
      segments[segments.length - 1]!.type === 'mention';
    if (start > 0 && !prevWasMention && /[A-Za-z0-9._%+-]/.test(text[start - 1]!)) {
      continue;
    }
    const label = match[1]!;
    const queue = queues.get(label);
    if (!queue || queue.length === 0) continue;
    const cursor = cursors.get(label) ?? 0;
    const mention = queue[Math.min(cursor, queue.length - 1)]!;
    cursors.set(label, cursor + 1);

    if (start > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, start) });
    }
    segments.push({
      type: 'mention',
      raw: match[0],
      mention,
    });
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return segments;
}

/** True when a Swarm coordinator turn is a follow-up acceptance/report with no new user message to show. */
export function shouldHideSwarmUserBubble(turn: {
  text?: string | null;
  attachments?: readonly unknown[] | null;
}): boolean {
  const meta = turnSwarmMeta(turn);
  if (!meta) return false;
  if (meta.is_followup_report) return true;
  const hasText = typeof turn.text === 'string' && turn.text.trim().length > 0;
  const hasAttachments = Array.isArray(turn.attachments) && turn.attachments.length > 0;
  return !hasText && !hasAttachments;
}

const FINISHED_WORKSTREAM_STATUSES = new Set<string>(['verified', 'landed', 'completed']);
const TERMINAL_WORKSTREAM_STATUSES = new Set([...FINISHED_WORKSTREAM_STATUSES, 'cancelled']);
const ACTIVE_MEMBER_STATES = new Set(['spawning', 'queued', 'working']);
const PROBLEM_MEMBER_STATES = new Set(['failed', 'unknown']);

export interface SwarmStandbySnapshotLike {
  swarm: {
    status: string;
    attention_reason?: string | null;
    overview?: { workstreams?: ReadonlyArray<{ status: string; owner?: string | null }> } | null;
  };
  members: ReadonlyArray<{
    name?: string;
    role?: string;
    member_state: string;
    runtime_state?: string | null;
    pending_wake_seq?: number;
    delivered_seq?: number;
  }>;
  landings?: ReadonlyArray<{ status: string }>;
  active_loop_edges?: ReadonlyArray<{ paused: boolean }>;
  budget?: { exhausted?: boolean };
}

function hasUndeliveredWake(member: { pending_wake_seq?: number; delivered_seq?: number }): boolean {
  return (
    typeof member.pending_wake_seq === 'number' &&
    typeof member.delivered_seq === 'number' &&
    member.pending_wake_seq > member.delivered_seq
  );
}

export function countSwarmAttentionItems(snapshot: SwarmStandbySnapshotLike): number {
  const budgetOut = snapshot.budget?.exhausted || snapshot.swarm.attention_reason === 'EPOCH_WAKE_BUDGET_EXHAUSTED';
  return snapshot.members.filter((m) => PROBLEM_MEMBER_STATES.has(m.member_state)).length
    + (snapshot.landings?.filter((l) => l.status === 'held_for_user' || l.status === 'conflict').length ?? 0)
    + (snapshot.active_loop_edges?.filter((e) => e.paused).length ?? 0)
    + (budgetOut ? 1 : 0);
}

function isSwarmSettled(snapshot: SwarmStandbySnapshotLike): boolean {
  if (snapshot.swarm.status !== 'active' || countSwarmAttentionItems(snapshot)) return false;
  let hasMember = false;
  for (const member of snapshot.members) {
    if (member.member_state === 'killed') continue;
    hasMember = true;
    if (ACTIVE_MEMBER_STATES.has(member.member_state) || member.member_state === 'killing' ||
        member.runtime_state === 'active' || member.runtime_state === 'reconnecting' || hasUndeliveredWake(member)) {
      return false;
    }
  }
  return hasMember;
}

/**
 * True when an active Swarm has completed its current round and is standing by for the owner:
 * no member is working/queued/spawning/reconnecting/waking, none is failed/unknown, no attention
 * blocker is active, and every tracked workstream is terminal (or no workstreams are tracked and
 * the coordinator settled into `waiting_for_user`).
 */
export function isSwarmRoundStandby(snapshot: SwarmStandbySnapshotLike | null | undefined): boolean {
  if (!snapshot || !isSwarmSettled(snapshot)) return false;
  const workstreams = snapshot.swarm.overview?.workstreams ?? [];
  return workstreams.length > 0
    ? workstreams.every((ws) => TERMINAL_WORKSTREAM_STATUSES.has(ws.status))
    : snapshot.members.some((m) => m.role === 'coordinator' && m.member_state === 'waiting_for_user');
}

export interface SwarmIdleUnfinishedSummary {
  count: number;
  blocked: number;
  review: number;
  pending: number;
}

/**
 * Derived UI state for an active, settled Swarm where no member is running/waking and no
 * higher-priority attention blocker applies, yet non-terminal workstreams remain.
 */
export function deriveSwarmIdleUnfinished(
  snapshot: SwarmStandbySnapshotLike | null | undefined,
  workstreamSummary?: SwarmWorkstreamSummary,
): SwarmIdleUnfinishedSummary | null {
  if (!snapshot || !isSwarmSettled(snapshot)) return null;
  const summary = workstreamSummary ?? summarizeSwarmWorkstreams(
    (snapshot.swarm.overview?.workstreams ?? []) as readonly SwarmWorkstreamLike[],
    snapshot.members.filter((m): m is typeof m & { name: string } => typeof m.name === 'string'),
  );
  if (summary.unfinished === 0) return null;
  const blocked = summary.attention + summary.stopped;
  const review = summary.items.filter((item) => item.effectiveStatus === 'review').length;
  return { count: summary.unfinished, blocked, review, pending: summary.unfinished - blocked - review };
}

export interface SwarmStandbyMemberLike {
  role: string;
  member_state: string;
  runtime_state?: string | null;
}

/**
 * True when `@coordinator` is in `waiting_for_user` purely as calm post-completion standby
 * awaiting the user's next instruction — NOT because of a blocker, held landing, paused
 * loop, exhausted budget, troubled worker, or unfinished/blocked workstream.
 */
export function isCoordinatorCalmStandby(
  member: SwarmStandbyMemberLike,
  snapshot: SwarmStandbySnapshotLike | null | undefined,
): boolean {
  return member.role === 'coordinator' && member.member_state === 'waiting_for_user' && isSwarmRoundStandby(snapshot);
}

/** Summarizes workstream completion progress for the Overview bar and inline Swarm status chip. */
export function countWorkstreamProgress(workstreams: ReadonlyArray<{ status: string }>): {
  done: number;
  cancelled: number;
  unfinished: number;
  total: number;
  active: number;
  blocked: number;
} {
  let done = 0;
  let cancelled = 0;
  let active = 0;
  let blocked = 0;
  for (const ws of workstreams) {
    if (FINISHED_WORKSTREAM_STATUSES.has(ws.status)) done += 1;
    else if (ws.status === 'cancelled') cancelled += 1;
    else if (ws.status === 'in_progress' || ws.status === 'review') active += 1;
    else if (ws.status === 'blocked' || ws.status === 'failed') blocked += 1;
  }
  return {
    done,
    cancelled,
    unfinished: workstreams.length - done - cancelled,
    total: workstreams.length,
    active,
    blocked,
  };
}

export type SwarmWorkstreamStatus =
  | 'pending'
  | 'in_progress'
  | 'review'
  | 'verified'
  | 'landed'
  | 'completed'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export type EffectiveWorkstreamStatus = SwarmWorkstreamStatus | 'stopped';

export interface SwarmWorkstreamLike {
  status: SwarmWorkstreamStatus;
  owner?: string | null;
}

export interface SwarmWorkstreamOwnerLike {
  name: string;
  member_state: string;
}

export interface SummarizedSwarmWorkstream<
  W extends SwarmWorkstreamLike = SwarmWorkstreamLike,
  M extends SwarmWorkstreamOwnerLike = SwarmWorkstreamOwnerLike,
> {
  workstream: W;
  owner: M | undefined;
  effectiveStatus: EffectiveWorkstreamStatus;
  finished: boolean;
}

export interface SwarmWorkstreamSummary<
  W extends SwarmWorkstreamLike = SwarmWorkstreamLike,
  M extends SwarmWorkstreamOwnerLike = SwarmWorkstreamOwnerLike,
> {
  items: Array<SummarizedSwarmWorkstream<W, M>>;
  total: number;
  done: number;
  cancelled: number;
  unfinished: number;
  active: number;
  attention: number;
  stopped: number;
  pending: number;
}

/**
 * Derives a workstream's display status from its recorded status and its owner's live state.
 * Terminal / already-problem statuses are never overwritten; only `in_progress` / `review`
 * reflect a failed, blocked, or stopped owner (normal `waiting` is not overridden).
 */
export function effectiveWorkstreamStatus(
  ws: Pick<SwarmWorkstreamLike, 'status'>,
  owner?: Pick<SwarmWorkstreamOwnerLike, 'member_state'> | null,
): EffectiveWorkstreamStatus {
  if (TERMINAL_WORKSTREAM_STATUSES.has(ws.status) || ws.status === 'blocked' || ws.status === 'failed') {
    return ws.status;
  }
  if ((ws.status === 'in_progress' || ws.status === 'review') && owner) {
    if (owner.member_state === 'failed') return 'failed';
    if (owner.member_state === 'unknown' || owner.member_state === 'waiting_for_user') return 'blocked';
    if (
      owner.member_state === 'stopped' ||
      owner.member_state === 'killed' ||
      owner.member_state === 'killing'
    ) {
      return 'stopped';
    }
  }
  return ws.status;
}

/** Single-source-of-truth workstream derivation for Overview progress header and task rows. */
export function summarizeSwarmWorkstreams<
  W extends SwarmWorkstreamLike,
  M extends SwarmWorkstreamOwnerLike,
>(workstreams: readonly W[], members: readonly M[]): SwarmWorkstreamSummary<W, M> {
  const membersByName = new Map<string, M>();
  for (const member of members) membersByName.set(member.name, member);

  const items: Array<SummarizedSwarmWorkstream<W, M>> = [];
  let done = 0;
  let cancelled = 0;
  let active = 0;
  let attention = 0;
  let stopped = 0;
  let pending = 0;

  for (const workstream of workstreams) {
    const owner = workstream.owner ? membersByName.get(workstream.owner) : undefined;
    const effectiveStatus = effectiveWorkstreamStatus(workstream, owner);
    const finished = FINISHED_WORKSTREAM_STATUSES.has(effectiveStatus);
    items.push({ workstream, owner, effectiveStatus, finished });

    if (finished) done += 1;
    else if (effectiveStatus === 'cancelled') cancelled += 1;
    else if (effectiveStatus === 'in_progress' || effectiveStatus === 'review') active += 1;
    else if (effectiveStatus === 'failed' || effectiveStatus === 'blocked') attention += 1;
    else if (effectiveStatus === 'stopped') stopped += 1;
    else if (effectiveStatus === 'pending') pending += 1;
  }

  return {
    items,
    total: workstreams.length,
    done,
    cancelled,
    unfinished: workstreams.length - done - cancelled,
    active,
    attention,
    stopped,
    pending,
  };
}

export interface SwarmBoardMessageLike {
  seq: number;
  sender_name: string | null;
  kind: string;
  priority: string;
  mentions: readonly string[];
  body: string;
  attested_evidence?: {
    changed_paths?: readonly string[];
  } | null;
}

const BOARD_ATTENTION_KINDS = new Set([
  'blocker',
  'question',
  'review_request',
  'circuit_breaker',
  'system_fallback',
]);

/** Pure Agent Board filter: hides owner directives (`sender_name === null && kind === 'directive'`) and applies attention/member/search filters. */
export function filterSwarmBoardMessages<M extends SwarmBoardMessageLike>(
  messages: readonly M[],
  options: {
    mode: 'all' | 'attention';
    member?: string | null;
    query?: string;
  },
): M[] {
  const member = options.member?.trim() || null;
  const q = options.query?.trim().toLowerCase() ?? '';
  return messages.filter((message) => {
    if (message.sender_name === null && message.kind === 'directive') return false;
    if (options.mode === 'attention' && !BOARD_ATTENTION_KINDS.has(message.kind) && message.priority !== 'urgent') {
      return false;
    }
    if (member) {
      const senderMatch = message.sender_name === member;
      const mentionMatch = message.mentions.includes(member);
      if (!senderMatch && !mentionMatch) return false;
    }
    if (q) {
      const seqStr = `#${message.seq}`;
      const senderStr = message.sender_name ? `@${message.sender_name}`.toLowerCase() : 'system 系统';
      const mentionsStr = message.mentions.map((n) => `@${n}`).join(' ').toLowerCase();
      const pathsStr = (message.attested_evidence?.changed_paths ?? []).join(' ').toLowerCase();
      const haystack = `${seqStr} ${senderStr} ${mentionsStr} ${message.kind.toLowerCase()} ${message.body.toLowerCase()} ${pathsStr}`;
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

/** Returns a new array of board messages sorted newest-first (`seq` descending). */
export function sortSwarmBoardMessagesNewestFirst<M extends { seq: number }>(
  messages: readonly M[],
): M[] {
  return [...messages].sort((a, b) => b.seq - a.seq);
}

/**
 * Computes the immediately preceding contiguous `swarm.board_read` window before `oldestLoadedSeq`.
 * Returns `null` once seq #1 is already loaded.
 */
export function computeSwarmBoardOlderPageQuery(
  oldestLoadedSeq: number,
  pageSize = 50,
): { from_seq: number; to_seq: number; limit: number } | null {
  if (!Number.isFinite(oldestLoadedSeq) || oldestLoadedSeq <= 1) return null;
  const oldest = Math.floor(oldestLoadedSeq);
  const limit = Math.max(1, Math.floor(pageSize));
  return {
    from_seq: Math.max(1, oldest - limit),
    to_seq: oldest - 1,
    limit,
  };
}

/**
 * Merges two board message lists by `seq` (preferring `incoming` on collision) and returns them
 * sorted ascending by `seq`, preserving messages that slid out of a newer snapshot window.
 */
export function mergeSwarmBoardMessages<M extends { seq: number }>(
  existing: readonly M[],
  incoming: readonly M[],
): M[] {
  const bySeq = new Map<number, M>();
  for (const message of existing) bySeq.set(message.seq, message);
  for (const message of incoming) bySeq.set(message.seq, message);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

const LEADING_DONE_TAG_RE =
  /^[ \t]*(?:\*\*`\[done\]`\*\*|\*\*\[done\]\*\*|`\[done\]`|\[done\])[ \t]*(?:(?:[:：]|[-—–])[ \t]*)?(?:\r?\n+)?/i;

/**
 * Detects and strips a leading `[done]` team-closure protocol prefix (including markdown
 * inline-code or bold variants like `` `[done]` `` and `**[done]**`) so the Board UI can
 * render a clean completion badge in the header instead of raw ASCII `[done]` in the body.
 */
export function parseSwarmBoardBodyPrefix(body: string): { done: boolean; body: string } {
  if (!body) return { done: false, body: '' };
  const match = LEADING_DONE_TAG_RE.exec(body);
  if (!match) return { done: false, body };
  return {
    done: true,
    body: body.slice(match[0].length),
  };
}

export interface SwarmMemberTierLike {
  name: string;
  role: string;
  depth: number;
  spawned_by?: string | null;
  member_state: string;
  checkout_id?: string | null;
}

export interface SwarmWorkstreamTierRef {
  owner?: string | null;
  checkout_id?: string | null;
}

export interface PartitionedSwarmMembers<T extends SwarmMemberTierLike = SwarmMemberTierLike> {
  current: T[];
  standby: T[];
  retired: T[];
}

const CURRENT_ROUND_BUSY_OR_ISSUE_STATES = new Set([
  'working',
  'queued',
  'spawning',
  'killing',
  'failed',
  'unknown',
]);

/**
 * Partitions Swarm members into three UI tiers (`current`, `standby`, `retired`) using only
 * live member state and active workstream references (never guessing from `epoch`).
 * Preserves each member's original order within its tier.
 */
export function partitionSwarmMembers<T extends SwarmMemberTierLike>(
  members: readonly T[],
  workstreams: readonly SwarmWorkstreamTierRef[],
): PartitionedSwarmMembers<T> {
  const referencedOwners = new Set<string>();
  const referencedCheckouts = new Set<string>();
  for (const ws of workstreams) {
    if (ws.owner) referencedOwners.add(ws.owner);
    if (ws.checkout_id && ws.checkout_id !== 'primary') {
      referencedCheckouts.add(ws.checkout_id);
    }
  }

  const noWorkstreams = workstreams.length === 0;
  const currentNames = new Set<string>();
  for (const member of members) {
    if (member.member_state === 'killed') continue;
    const isCoordinator = member.role === 'coordinator' || member.depth === 0;
    const isBusyOrIssue = CURRENT_ROUND_BUSY_OR_ISSUE_STATES.has(member.member_state);
    const isReferenced =
      referencedOwners.has(member.name) ||
      (Boolean(member.checkout_id) &&
        member.checkout_id !== 'primary' &&
        referencedCheckouts.has(member.checkout_id!));
    if (isCoordinator || isBusyOrIssue || noWorkstreams || isReferenced) {
      currentNames.add(member.name);
    }
  }

  const current: T[] = [];
  const standby: T[] = [];
  const retired: T[] = [];
  for (const member of members) {
    if (member.member_state === 'killed') {
      retired.push(member);
      continue;
    }
    const helperUnderCurrent =
      member.depth === 2 && Boolean(member.spawned_by) && currentNames.has(member.spawned_by!);
    if (currentNames.has(member.name) || helperUnderCurrent) {
      current.push(member);
    } else {
      standby.push(member);
    }
  }

  return { current, standby, retired };
}

