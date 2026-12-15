import type { RefCallback } from 'react';
import { stringWidth, wrapAnsi } from '../ui-engine.js';
import type { DOMElement } from '../ink/dom.js';
import { useDeclaredCursor } from '../ink/hooks/use-declared-cursor.js';

export const INPUT_WRAP_OPTIONS = { hard: true, wordWrap: false, trim: false } as const;

export interface CaretOffset {
  line: number;
  column: number;
}

/**
 * Caret cell at the end of rendered input text (including a one-cell painted
 * caret) after hard wrapping to `width` columns.
 */
export function measureEndCaret(textBeforeCaret: string, width: number): CaretOffset {
  const lines = wrapAnsi(
    textBeforeCaret + '▌',
    Math.max(1, width),
    INPUT_WRAP_OPTIONS,
  ).split('\n');
  const last = lines[lines.length - 1] ?? '';
  return {
    line: Math.max(0, lines.length - 1),
    column: Math.max(0, stringWidth(last) - stringWidth('▌')),
  };
}

/** Declare the native terminal cursor cell for a focused text input. */
export function useInputCursor(
  active: boolean,
  line: number,
  column: number,
): RefCallback<DOMElement> {
  return useDeclaredCursor({ line, column, active, visible: true });
}
