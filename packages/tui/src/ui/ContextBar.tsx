import React from 'react';
import { Box, Text, stringWidth } from '../ui-engine.js';
import type { ContextUsageSnapshot } from '../core/types.js';
import { THEME, fitWidth } from './theme.js';

const TRACK_COLOR = '#3B4252';
const WARN_COLOR = '#F59E0B';
const CRITICAL_COLOR = '#EF4444';

function formatTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(value)}`;
}

export function ContextBar({
  usage,
  width,
}: {
  usage: ContextUsageSnapshot | null;
  width: number;
}): React.JSX.Element {
  const available = Math.max(1, Math.floor(width));
  const usable = Boolean(
    usage &&
      usage.quality !== 'unavailable' &&
      usage.usedPercent !== null &&
      usage.usedPercent !== undefined,
  );
  const percent = usable
    ? Math.max(0, Math.min(100, usage!.usedPercent!))
    : null;
  const readout = usable
    ? `${formatTokens(usage!.usedTokens ?? null)}/${formatTokens(usage!.windowTokens ?? null)} ${percent!.toFixed(1)}%`
    : 'ctx —';
  const readoutWidth = stringWidth(readout);
  const barWidth = Math.max(0, available - readoutWidth - 1);
  const usedColor =
    percent === null
      ? TRACK_COLOR
      : percent < 75
        ? THEME.accent
        : percent < 90
          ? WARN_COLOR
          : CRITICAL_COLOR;
  let filled = percent === null || barWidth === 0
    ? 0
    : Math.round((percent / 100) * barWidth);
  if (percent !== null && percent > 0 && barWidth > 0 && filled === 0) filled = 1;
  filled = Math.min(filled, barWidth);
  const readoutColor =
    percent === null
      ? THEME.muted
      : percent >= 90
        ? CRITICAL_COLOR
        : percent >= 75
          ? WARN_COLOR
          : THEME.muted;

  return (
    <Box flexDirection="row" height={1} width={available} justifyContent="space-between">
      <Box flexDirection="row" width={barWidth} flexShrink={0}>
        {barWidth > 0 ? (
          <>
            <Text color={usedColor}>{'━'.repeat(filled)}</Text>
            <Text color={TRACK_COLOR}>{'━'.repeat(barWidth - filled)}</Text>
          </>
        ) : null}
      </Box>
      <Text color={readoutColor} wrap="truncate-end">
        {fitWidth(readout, available)}
      </Text>
    </Box>
  );
}
