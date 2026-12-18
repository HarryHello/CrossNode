/** Pure Swarm helpers (no API client or React), shared by the chat, the dock and tests. */

export interface SwarmSlotInput {
  agent_profile_id: string;
  provider: 'claude' | 'codex' | 'antigravity' | 'dsh' | 'minimax' | 'zcode' | 'grok' | 'pi';
  node_id: string;
  model: string | null;
  model_provider?: string | null;
  reasoning_effort: string | null;
  max_instances: number;
  display_label: string;
}

const OPEN_STATUSES = new Set(['active', 'paused', 'needs_attention']);
const MAIN_CHAT_ACTIVE_STATUSES = new Set(['active', 'needs_attention']);
const SWARM_PROVIDERS = new Set(['claude', 'codex', 'antigravity', 'dsh', 'minimax', 'zcode', 'grok', 'pi']);

export const isSwarmOpen = (swarm?: { status: string } | null) => !!swarm && OPEN_STATUSES.has(swarm.status);

/**
 * True when the host conversation's main chat stays in Swarm mode (`active` or `needs_attention`;
 * explicitly `false` for `paused`, closed states, or absent).
 */
export function isSwarmActiveForMainChat(swarm?: { status: string } | null): boolean {
  return !!swarm && MAIN_CHAT_ACTIVE_STATUSES.has(swarm.status);
}

/** A coordinator can finish dispatching while its workers still own the current plan. */
export function conversationPlanLive(
  active: boolean,
  host: { id: string; status: string } | null | undefined,
  snapshot: { swarm: { id: string; status: string }; members: readonly { member_state: string }[] } | null | undefined,
  activity?: { swarm_id: string; status: string; working_members: number } | null,
): boolean {
  if (active) return true;
  const id = host?.id ?? activity?.swarm_id;
  if (!id || !isSwarmActiveForMainChat(host ?? activity)) return false;
  if (snapshot?.swarm.id === id)
    return (
      isSwarmActiveForMainChat(snapshot.swarm) &&
      snapshot.members.some(
        (member) =>
          member.member_state === 'working' ||
          member.member_state === 'queued' ||
          member.member_state === 'spawning',
      )
    );
  return activity?.swarm_id === id && isSwarmActiveForMainChat(activity) && activity.working_members > 0;
}

/** The conversation's current Swarm: the open one if any, otherwise the most recent one. */
export function pickConversationSwarm<T extends { status: string; created_at: string }>(swarms: readonly T[]): T | null {
  let best: T | null = null;
  for (const swarm of swarms) {
    if (!best) {
      best = swarm;
      continue;
    }
    const open = isSwarmOpen(swarm);
    const bestOpen = isSwarmOpen(best);
    if (open !== bestOpen ? open : swarm.created_at > best.created_at) best = swarm;
  }
  return best;
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The agent-profile fields a slot needs; `Profile` from the profile list satisfies it. */
export type SlotProfile = {
  id: string;
  name: string;
  provider: string;
  node_id: string;
  archived_at?: string | null;
  model?: string | null;
  model_provider?: string | null;
  reasoning_effort?: string | null;
};

/** Profiles that can be authorized as Swarm slots. */
export function swarmSlotCandidates<P extends SlotProfile>(profiles: readonly P[]): P[] {
  return profiles.filter((profile) => !profile.archived_at && SWARM_PROVIDERS.has(profile.provider));
}

/** Structured `@Agent` selection carried from the rich composer (may override model/effort). */
export interface SwarmMentionOverride {
  profileId: string;
  model?: string | null;
  modelProvider?: string | null;
  effort?: string | null;
}

/**
 * `@Agent Name` tokens in the /swarm text become authorized slots: the coordinator may spawn
 * those agents (other vendors or nodes) in addition to copies of itself. An e-mail style
 * `name@host` is not a mention. Structured `mentions` (from interactive inline pills) take
 * precedence so user-selected model & reasoning_effort overrides are preserved verbatim.
 */
export function extractSwarmSlots<P extends SlotProfile>(
  text: string,
  profiles: readonly P[],
  mentions: readonly SwarmMentionOverride[] = [],
): { slots: SwarmSlotInput[]; mentioned: P[] } {
  const candidates = swarmSlotCandidates(profiles);
  const byId = new Map(candidates.map((profile) => [profile.id, profile]));
  const slots: SwarmSlotInput[] = [];
  const mentioned: P[] = [];
  const mentionedIds = new Set<string>();
  const slotKeys = new Set<string>();
  let rest = text;

  const addSlot = (slot: SwarmSlotInput) => {
    const key = JSON.stringify([
      slot.agent_profile_id,
      slot.model,
      slot.model_provider ?? null,
      slot.reasoning_effort,
    ]);
    if (slotKeys.has(key)) return;
    slotKeys.add(key);
    slots.push(slot);
  };

  for (const mention of mentions) {
    const profile = byId.get(mention.profileId);
    if (!profile) continue;
    const slot = swarmSlotFromProfile(profile, {
      model: mention.model,
      modelProvider: mention.modelProvider,
      effort: mention.effort,
    });
    addSlot(slot);
    if (!mentionedIds.has(profile.id)) {
      mentionedIds.add(profile.id);
      mentioned.push(profile);
    }
    // Strip one `@Name` per structured mention so plain text can authorize the default separately.
    const singlePattern = new RegExp(
      '(^|[^A-Za-z0-9._%+-])[@＠]' + escapeRegExp(profile.name) + '(?![A-Za-z0-9_-])',
      'u',
    );
    rest = rest.replace(singlePattern, '$1');
  }

  // Longer names first so "@Claude Code Max" never also matches "@Claude Code".
  const ordered = [...candidates].sort((a, b) => b.name.length - a.name.length);
  for (const profile of ordered) {
    const globalPattern = new RegExp(
      '(^|[^A-Za-z0-9._%+-])[@＠]' + escapeRegExp(profile.name) + '(?![A-Za-z0-9_-])',
      'gu',
    );
    const next = rest.replace(globalPattern, '$1');
    if (next === rest) continue;
    if (!mentionedIds.has(profile.id)) {
      mentionedIds.add(profile.id);
      mentioned.push(profile);
    }
    addSlot(swarmSlotFromProfile(profile));
    rest = next;
  }
  return { slots, mentioned };
}

export interface SwarmCallSeatLike {
  profile: { id: string; provider: string; name: string };
  model?: string | null;
  modelProvider?: string | null;
  effort?: string | null;
  text: string;
  attachmentIds?: readonly string[];
}

/**
 * Merges any Call capsules (`callSeats`) into a `/swarm` or active-Swarm submission so a user who
 * typed `@Agent ...` before adding `/swarm` at the start never loses the capsule's text,
 * model/reasoning_effort selection, or attachments.
 */
export function mergeCallSeatsIntoSwarmInput(
  text: string,
  attachmentIds: readonly string[],
  mentions: readonly SwarmMentionOverride[] | undefined,
  seats: readonly SwarmCallSeatLike[],
): { text: string; attachmentIds: string[]; mentions: SwarmMentionOverride[] } {
  const mergedMentions: SwarmMentionOverride[] = [...(mentions ?? [])];
  const mergedAttachmentIds: string[] = [...attachmentIds];
  const seenAttachmentIds = new Set(mergedAttachmentIds);
  const parts: string[] = [];
  if (text.trim()) parts.push(text.trim());

  for (const seat of seats) {
    mergedMentions.push({
      profileId: seat.profile.id,
      ...(seat.model ? { model: seat.model } : {}),
      ...(seat.modelProvider ? { modelProvider: seat.modelProvider } : {}),
      ...(seat.effort ? { effort: seat.effort } : {}),
    });
    const seatBody = seat.text.trim();
    parts.push(seatBody ? `@${seat.profile.name} ${seatBody}` : `@${seat.profile.name}`);
    for (const id of seat.attachmentIds ?? []) {
      if (!seenAttachmentIds.has(id)) {
        seenAttachmentIds.add(id);
        mergedAttachmentIds.push(id);
      }
    }
  }

  return {
    text: parts.join(' ').trim(),
    attachmentIds: mergedAttachmentIds,
    mentions: mergedMentions,
  };
}

/** One authorized slot for an agent profile mentioned as `@Name`, with optional per-mention overrides. */
export function swarmSlotFromProfile(
  profile: SlotProfile,
  override?: { model?: string | null; modelProvider?: string | null; effort?: string | null },
): SwarmSlotInput {
  const overrideModel =
    typeof override?.model === 'string' && override.model.trim()
      ? override.model.trim().slice(0, 200)
      : null;
  const profileModel =
    typeof profile.model === 'string' && profile.model.trim()
      ? profile.model.trim().slice(0, 200)
      : null;
  const model = overrideModel ?? profileModel;
  const overrideModelProvider =
    typeof override?.modelProvider === 'string' && override.modelProvider.trim()
      ? override.modelProvider.trim().slice(0, 100)
      : null;
  const profileModelProvider =
    typeof profile.model_provider === 'string' && profile.model_provider.trim()
      ? profile.model_provider.trim().slice(0, 100)
      : null;
  const modelProvider =
    profile.provider === 'dsh' ? (overrideModelProvider ?? profileModelProvider) : null;
  const overrideEffort =
    typeof override?.effort === 'string' && override.effort.trim()
      ? override.effort.trim().slice(0, 64)
      : null;
  const profileEffort =
    typeof profile.reasoning_effort === 'string' && profile.reasoning_effort.trim()
      ? profile.reasoning_effort.trim().slice(0, 64)
      : null;
  // When the user explicitly overrides the model without picking an effort, do not leak an
  // incompatible effort default from the profile's original model.
  const effort = overrideModel ? overrideEffort : (overrideEffort ?? profileEffort);
  return {
    agent_profile_id: profile.id,
    provider: profile.provider as SwarmSlotInput['provider'],
    node_id: profile.node_id,
    model,
    ...(modelProvider ? { model_provider: modelProvider } : {}),
    reasoning_effort: effort,
    max_instances: 1,
    display_label: [profile.name, model].filter(Boolean).join(' · ').slice(0, 200),
  };
}
