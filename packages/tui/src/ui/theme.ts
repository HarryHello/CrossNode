import os from 'node:os';
import { stringWidth, truncateToWidth, type Color } from '../ui-engine.js';
import type { PrimaryView } from '../core/types.js';
export { isModifiedKey } from '../core/keys.js';

export const THEME = {
  accent: '#D6FA65',
  accentSoft: '#B9E63E',
  userText: '#F08A5D',
  emerald: '#45C982',
  amber: '#E8B84B',
  coral: '#EB6565',
  cyan: '#66C7D8',
  plum: '#B492E8',
  muted: '#8B948E',
  border: '#444E48',
  borderActive: '#D6FA65',
} as const satisfies Record<string, Color>;

export const SWARM_TABS: ReadonlyArray<{ key: string; view: PrimaryView; label: string }> = [
  { key: '1', view: 'swarm_overview', label: '总览与成员' },
  { key: '2', view: 'swarm_board', label: '讨论板' },
  { key: '3', view: 'swarm_inspector', label: '实时盯屏' },
];

export function formatShortPath(fullPath: string): string {
  if (!fullPath) return '~';
  const home = os.homedir();
  if (home && fullPath === home) return '~';
  if (home && fullPath.startsWith(home + '/')) {
    return '~' + fullPath.slice(home.length);
  }
  return fullPath;
}

export function fitWidth(text: string, maxWidth: number): string {
  const singleLine = text.replace(/\r?\n/g, ' ').trim();
  const limit = Math.max(1, Math.floor(maxWidth));
  if (stringWidth(singleLine) <= limit) return singleLine;
  return truncateToWidth(singleLine, limit);
}

export function padWidth(text: string, targetWidth: number): string {
  const limit = Math.max(1, Math.floor(targetWidth));
  const clipped = fitWidth(text, limit);
  const w = stringWidth(clipped);
  if (w >= limit) return clipped;
  return clipped + ' '.repeat(limit - w);
}

/**
 * Fit a left/right pair inside a fixed inner column width so the right hint
 * never wraps or overflows past a bordered container's right edge.
 */
export function fitHeaderPair(
  left: string,
  right: string,
  maxWidth: number,
  gap = 2,
): { left: string; right: string } {
  const safeMax = Math.floor(maxWidth);
  if (safeMax <= 0) return { left: '', right: '' };
  const normalizedRight = right.replace(/\r?\n/g, ' ').trim();
  const minLeft = Math.min(20, Math.floor(safeMax * 0.4));
  const rightBudget = Math.max(8, safeMax - minLeft - gap);
  const fittedRight =
    stringWidth(normalizedRight) > rightBudget
      ? fitWidth(normalizedRight, rightBudget)
      : normalizedRight;
  const leftBudget = Math.max(4, safeMax - stringWidth(fittedRight) - gap);
  return {
    left: fitWidth(left, leftBudget),
    right: fittedRight,
  };
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  if (index < 0) return 0;
  if (index >= length) return length - 1;
  return index;
}

export function statusToneColor(status: string | undefined): Color {
  const normalized = (status ?? '').toLowerCase();
  if (
    normalized === 'working' ||
    normalized === 'running' ||
    normalized === 'active' ||
    normalized === 'connected' ||
    normalized === 'completed' ||
    normalized === 'done' ||
    normalized === 'ok'
  ) {
    return THEME.emerald;
  }
  if (
    normalized === 'waiting' ||
    normalized === 'waiting_for_user' ||
    normalized === 'queued' ||
    normalized === 'pending' ||
    normalized === 'pending_approval' ||
    normalized === 'reconnecting' ||
    normalized === 'paused' ||
    normalized === 'spawning_daemon' ||
    normalized === 'connecting'
  ) {
    return THEME.amber;
  }
  if (
    normalized === 'failed' ||
    normalized === 'error' ||
    normalized === 'disconnected' ||
    normalized === 'cancelled' ||
    normalized === 'killed'
  ) {
    return THEME.coral;
  }
  if (normalized === 'coordinator' || normalized === 'review') {
    return THEME.plum;
  }
  return THEME.muted;
}

export function statusDot(status: string | undefined): string {
  const normalized = (status ?? '').toLowerCase();
  if (
    normalized === 'working' ||
    normalized === 'running' ||
    normalized === 'active' ||
    normalized === 'connected' ||
    normalized === 'completed' ||
    normalized === 'done' ||
    normalized === 'ok'
  ) {
    return '●';
  }
  if (
    normalized === 'waiting' ||
    normalized === 'waiting_for_user' ||
    normalized === 'queued' ||
    normalized === 'pending' ||
    normalized === 'pending_approval' ||
    normalized === 'reconnecting' ||
    normalized === 'paused' ||
    normalized === 'spawning_daemon' ||
    normalized === 'connecting'
  ) {
    return '◐';
  }
  if (
    normalized === 'failed' ||
    normalized === 'error' ||
    normalized === 'disconnected' ||
    normalized === 'cancelled' ||
    normalized === 'killed'
  ) {
    return '✕';
  }
  return '○';
}

export function formatClock(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function progressBar(pct: number | null | undefined, width = 14): string {
  const safeWidth = Math.max(4, width);
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return '░'.repeat(safeWidth);
  }
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * safeWidth);
  return '█'.repeat(filled) + '░'.repeat(safeWidth - filled);
}

/** Preserve absolute indexes for keyboard selection and click handlers. */
export function visibleRows<T>(items: readonly T[], selected: number, limit: number) {
  const start = Math.max(0, selected - limit + 1);
  return items.slice(start, start + limit).map((item, i) => ({ item, idx: start + i }));
}
