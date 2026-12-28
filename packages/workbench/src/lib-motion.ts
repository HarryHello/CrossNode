/** Small maths shared by the drawn glyphs of the live row (lib-claude-mark, lib-antigravity-crystal). */
import { getPowerState, subscribePowerState } from './lib-power.ts';

export const TAU = Math.PI * 2;
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
export const easeIn = (x: number) => x ** 3;
/** Progress of `t` through a..b, eased. */
export const seg = (t: number, a: number, b: number, ease: (x: number) => number = easeInOut) => ease(clamp((t - a) / (b - a)));
/** Rises from 0 to 1 and back again between a and b. */
export const bump = (t: number, a: number, b: number) => Math.sin(Math.PI * clamp((t - a) / (b - a)));

/** Cap live glyph canvas/SVG repaint cadence to ~24fps to avoid 120fps ProMotion wakeups. */
const FRAME_INTERVAL_MS = 42;
const callbacks = new Set<(ms: number) => void>();
let timer: number | undefined;
let last = 0;
let unsubPower: (() => void) | null = null;

function stopLoop() {
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timer = undefined;
  }
}

function tick() {
  timer = undefined;
  if (!callbacks.size || getPowerState() !== 'active') return;
  const now = performance.now();
  // A tab that was in the background resumes where it stopped instead of jumping ahead.
  const ms = Math.min(64, Math.max(1, now - last));
  last = now;
  for (const callback of callbacks) callback(ms);
  if (callbacks.size && getPowerState() === 'active') {
    timer = window.setTimeout(tick, FRAME_INTERVAL_MS);
  }
}

function syncLoop() {
  if (!callbacks.size) {
    stopLoop();
    unsubPower?.();
    unsubPower = null;
    return;
  }
  if (getPowerState() !== 'active') {
    stopLoop();
    return;
  }
  if (timer === undefined) {
    last = performance.now();
    timer = window.setTimeout(tick, FRAME_INTERVAL_MS);
  }
}

/** Calls back on active frames (~24fps, paused when unfocused or hidden); all glyphs share one loop. */
export function onFrame(callback: (ms: number) => void): () => void {
  callbacks.add(callback);
  if (!unsubPower) {
    unsubPower = subscribePowerState(syncLoop);
  }
  syncLoop();
  return () => {
    callbacks.delete(callback);
    if (!callbacks.size) syncLoop();
  };
}
