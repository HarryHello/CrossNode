import React from 'react';
import { Box, Text } from '../ui-engine.js';
import { THEME, fitWidth } from './theme.js';

export interface ModelEffortControlsProps {
  modelName: string;
  effortName: string;
  columns?: number;
  maxModelWidth?: number;
  onOpenModelPicker: () => void;
  onCycleEffort: () => void;
}

/** Clickable model / reasoning-effort controls below the prompt input. */
export function ModelEffortControls({
  modelName,
  effortName,
  columns,
  maxModelWidth,
  onOpenModelPicker,
  onCycleEffort,
}: ModelEffortControlsProps): React.JSX.Element {
  const budget = columns === undefined ? 24 : Math.max(4, Math.floor((columns - 23) / 2));
  const modelWidth = maxModelWidth ?? Math.min(24, budget);
  const effortWidth = Math.max(4, Math.min(16, budget));
  return (
    <Box flexDirection="row" gap={1}>
      <Box paddingX={1} onClick={() => onOpenModelPicker()}>
        <Text bold={true} color={THEME.cyan} wrap="truncate-end">
          模型: {fitWidth(modelName, modelWidth)} ▾
        </Text>
      </Box>
      <Box paddingX={1} onClick={() => onCycleEffort()}>
        <Text bold={true} color={THEME.accent} wrap="truncate-end">
          思考: {fitWidth(effortName, effortWidth)} ⟳
        </Text>
      </Box>
    </Box>
  );
}
