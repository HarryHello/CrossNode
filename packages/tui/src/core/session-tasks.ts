import type { ConversationTurn } from '../../../client/src/index.ts';
import {
  buildPlanFromEvents,
  buildPlanStateFromEvents,
  resolveConversationPlan,
  seedSessionPlanBeforeTurn,
  type ConversationPlanTurnInput,
  type Plan,
  type PlanItem,
  type PlanStatus,
} from '../../../contracts/src/plan.ts';
import type { TuiSessionTaskItem, TuiSessionTaskPlan } from './types.ts';

export interface SessionPlanEvent {
  sequence: number;
  payload: unknown;
}

export interface SessionTaskPlanOptions {
  provider?: string;
  /** Live session events for the currently streaming session (already includes payload.native). */
  liveEvents?: ReadonlyArray<SessionPlanEvent> | null;
  activeSessionId?: string | null;
  active?: boolean;
  initialSeedPlan?: Plan | null;
}

const ACTIVE_TURN_STATUSES = new Set(['accepted', 'preparing', 'running', 'cancelling']);

function taskStatus(status: PlanStatus): TuiSessionTaskItem['status'] {
  if (status === 'skipped') return 'cancelled';
  return status;
}

function taskItem(item: PlanItem): TuiSessionTaskItem {
  return {
    id: item.taskId ?? item.key,
    text: item.text,
    status: taskStatus(item.status),
    ...(item.activeText ? { activeForm: item.activeText } : {}),
  };
}

/** Convert the shared plan contract into the TUI task-list shape (no parsing/synthesis). */
export function toTuiSessionTaskPlan(plan: Plan | null | undefined): TuiSessionTaskPlan | null {
  if (!plan || !plan.items.length) return null;
  return {
    scope: plan.scope === 'session' ? 'session' : 'turn',
    ...(plan.explanation ? { title: plan.explanation } : {}),
    items: plan.items.map(taskItem),
  };
}

/** Latest live plan built from session events via the shared reducer. */
export function buildLiveTaskPlan(
  provider: string,
  events: ReadonlyArray<SessionPlanEvent>,
  seedPlan?: Plan | null,
): TuiSessionTaskPlan | null {
  return toTuiSessionTaskPlan(buildPlanFromEvents(provider, events, seedPlan));
}

/** Live plan plus whether the events explicitly cleared a session task list. */
export function buildLiveTaskPlanState(
  provider: string,
  events: ReadonlyArray<SessionPlanEvent>,
  seedPlan?: Plan | null,
): { plan: TuiSessionTaskPlan | null; clearedSession: boolean } {
  const state = buildPlanStateFromEvents(provider, events, seedPlan);
  return { plan: toTuiSessionTaskPlan(state.plan), clearedSession: state.clearedSession };
}

function turnInput(turn: ConversationTurn): ConversationPlanTurnInput {
  const active = ACTIVE_TURN_STATUSES.has(turn.status);
  return {
    id: turn.id,
    sessionId: turn.session_id ?? turn.session?.id ?? null,
    contextReset: !!turn.context_reset,
    plan:
      turn.assistant_output?.plan ??
      (turn as unknown as { plan?: Plan | null }).plan ??
      null,
    carriedSessionPlan: turn.carried_session_plan ?? null,
    active,
    interrupted:
      !active && (turn.status === 'failed' || turn.status === 'cancelled' || turn.status === 'unknown' || !!turn.error),
    swarmId: turn.swarm?.swarm_id ?? null,
    swarmPhase: turn.swarm?.phase ?? null,
  };
}

/**
 * Resolve the current conversation's authoritative task list from persisted turns,
 * overlaying the live streaming session's events through the shared plan reducers.
 */
export function sessionTaskPlanFromTurns(
  turns: ReadonlyArray<ConversationTurn>,
  options: SessionTaskPlanOptions = {},
): TuiSessionTaskPlan | null {
  if (!turns.length && !(options.liveEvents?.length && options.activeSessionId)) return null;
  const provider = options.provider ?? '';
  const inputs = turns.map(turnInput);
  const liveSessionId = options.activeSessionId ?? null;
  const liveEvents = options.liveEvents ?? [];
  let liveOverlay: {
    sessionId: string;
    plan: Plan | null;
    clearedSession?: boolean;
  } | null = null;
  let hasLiveTurn = false;
  if (liveSessionId && liveEvents.length) {
    hasLiveTurn = inputs.some((turn) => turn.sessionId === liveSessionId);
    const liveIndex = inputs.findLastIndex((turn) => turn.sessionId === liveSessionId);
    const seed = seedSessionPlanBeforeTurn(
      inputs,
      liveIndex >= 0 ? liveIndex : inputs.length,
      options.initialSeedPlan,
    );
    const live = buildPlanStateFromEvents(provider, liveEvents, seed);
    liveOverlay = {
      sessionId: liveSessionId,
      plan: live.plan,
      ...(live.clearedSession ? { clearedSession: true } : {}),
    };
    if (!hasLiveTurn) {
      inputs.push({
        id: 'live:' + liveSessionId,
        sessionId: liveSessionId,
        contextReset: false,
        plan: null,
        active: true,
      });
    }
  }
  const active =
    options.active ?? (inputs.some((turn) => turn.active) || (liveEvents.length > 0 && !!liveSessionId));
  const resolved = resolveConversationPlan(inputs, {
    active,
    liveOverlay,
    initialSeedPlan: options.initialSeedPlan ?? null,
  });
  return toTuiSessionTaskPlan(resolved?.plan);
}
