import chalk from 'chalk';
import React, { useMemo, useState } from 'react';
import {
  Ansi,
  Box,
  Text,
  stringWidth,
  wrapAnsi,
  useInput,
  type Color,
  type InputEvent,
  type Key,
} from '../ui-engine.js';
import { THEME, visibleRows, clampIndex, fitWidth, isModifiedKey } from './theme.js';
import {
  INPUT_WRAP_OPTIONS,
  useInputCursor,
  type CaretOffset,
} from './input-cursor.ts';

export interface SlashCommandItem {
  cmd: string;
  aliases?: readonly string[];
  desc: string;
  run: (argsText?: string) => void;
}

export interface PromptBoxProps {
  value: string;
  onChange: (next: string | ((prev: string) => string)) => void;
  onSubmit: (trimmedText: string) => void;
  commands: ReadonlyArray<SlashCommandItem>;
  popupPosition: 'above' | 'below';
  width: number;
  maxRows: number;
  placeholder?: string;
  borderColor?: Color;
  isActive: boolean;
  declareCursor?: boolean;
  onEscapeWhenEmpty?: () => void;
  onClearDraft?: () => void;
  onPaste?: (text: string) => boolean;
  onUpAtTopEmpty?: () => void;
  onDownAtBottom?: () => void;
  onShiftTab?: () => void;
  onExtraKey?: (input: string, key: Key, event: InputEvent) => boolean;
}

function deletePrevCodePoint(text: string, cursor: number): { text: string; cursor: number } {
  if (cursor <= 0) return { text, cursor: 0 };
  const chars = Array.from(text.slice(0, cursor));
  const removed = chars.pop() ?? '';
  const nextCursor = cursor - removed.length;
  return {
    text: text.slice(0, nextCursor) + text.slice(cursor),
    cursor: nextCursor,
  };
}

function deleteNextCodePoint(text: string, cursor: number): { text: string; cursor: number } {
  if (cursor >= text.length) return { text, cursor };
  const chars = Array.from(text.slice(cursor));
  const removed = chars[0] ?? '';
  return {
    text: text.slice(0, cursor) + text.slice(cursor + removed.length),
    cursor,
  };
}

function moveCursorHorizontal(text: string, cursor: number, dir: -1 | 1): number {
  if (dir < 0) {
    if (cursor <= 0) return 0;
    const chars = Array.from(text.slice(0, cursor));
    const last = chars.pop() ?? '';
    return cursor - last.length;
  }
  if (cursor >= text.length) return text.length;
  const chars = Array.from(text.slice(cursor));
  const first = chars[0] ?? '';
  return cursor + first.length;
}

function getLineCol(text: string, cursor: number): { lines: string[]; lineIdx: number; col: number } {
  const before = text.slice(0, cursor);
  const beforeLines = before.split('\n');
  const lineIdx = beforeLines.length - 1;
  const col = (beforeLines[lineIdx] ?? '').length;
  return { lines: text.split('\n'), lineIdx, col };
}

function cursorFromLineCol(lines: string[], targetLine: number, targetCol: number): number {
  const clampedLine = Math.max(0, Math.min(lines.length - 1, targetLine));
  let offset = 0;
  for (let i = 0; i < clampedLine; i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  const lineLen = lines[clampedLine]?.length ?? 0;
  return offset + Math.min(targetCol, lineLen);
}

function fuzzyMatch(query: string, target: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (t.includes(q)) return true;
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi++;
  }
  return qi === q.length;
}

function renderInputDisplay(
  value: string,
  cursor: number,
  focused: boolean,
  placeholder: string,
): string {
  const promptPrefix = chalk.hex(THEME.accent)('❯ ');
  if (!value) {
    return (
      promptPrefix +
      (focused ? chalk.hex(THEME.accent)('▌') : '') +
      chalk.hex(THEME.muted)(placeholder)
    );
  }
  if (!focused) {
    return value
      .split('\n')
      .map((line, i) => (i === 0 ? promptPrefix + line : '  ' + line))
      .join('\n');
  }
  const before = value.slice(0, cursor);
  const after = value.slice(cursor);
  const chars = Array.from(after);
  const currentChar = chars[0];
  let withCursor: string;
  if (!currentChar || currentChar === '\n') {
    withCursor = before + chalk.hex(THEME.accent)('▌') + after;
  } else {
    withCursor = before + chalk.inverse(currentChar) + after.slice(currentChar.length);
  }
  return withCursor
    .split('\n')
    .map((line, i) => (i === 0 ? promptPrefix + line : '  ' + line))
    .join('\n');
}

function measurePromptCaret(
  value: string,
  cursor: number,
  focused: boolean,
  innerWidth: number,
): CaretOffset {
  if (!value) return { line: 0, column: stringWidth('❯ ') };
  const before = value.slice(0, cursor);
  const beforeLines = before.split('\n');
  const cursorLine = beforeLines.length - 1;
  const colInLine = (beforeLines[cursorLine] ?? '').length;
  const logicalLines = value.split('\n');
  let rowBase = 0;
  for (let i = 0; i <= cursorLine; i++) {
    const line = logicalLines[i] ?? '';
    const prefix = i === 0 ? '❯ ' : '  ';
    const atLineEnd = i === cursorLine && (cursor >= value.length || value[cursor] === '\n');
    const marker = focused && atLineEnd ? '▌' : '';
    const wrapped = wrapAnsi(
      prefix + line + marker,
      Math.max(1, innerWidth),
      INPUT_WRAP_OPTIONS,
    ).split('\n');
    if (i < cursorLine) {
      rowBase += wrapped.length;
      continue;
    }
    const caretOffset = stringWidth(prefix) + stringWidth(line.slice(0, colInLine));
    let acc = 0;
    for (let j = 0; j < wrapped.length; j++) {
      const segmentWidth = stringWidth(wrapped[j] ?? '');
      if (caretOffset < acc + segmentWidth || j === wrapped.length - 1) {
        return {
          line: rowBase + j,
          column: Math.max(0, Math.min(segmentWidth, caretOffset - acc)),
        };
      }
      acc += segmentWidth;
    }
  }
  return { line: 0, column: 0 };
}

export function PromptBox({
  value,
  onChange,
  onSubmit,
  commands,
  popupPosition,
  width,
  maxRows,
  placeholder = '说点什么，或输入 / 看命令...',
  borderColor = THEME.border,
  isActive,
  declareCursor,
  onEscapeWhenEmpty,
  onClearDraft,
  onPaste,
  onUpAtTopEmpty,
  onDownAtBottom,
  onShiftTab,
  onExtraKey,
}: PromptBoxProps): React.JSX.Element {
  const [cursor, setCursor] = useState(() => value.length);
  const [cmdIdx, setCmdIdx] = useState(0);
  const safeCursor = Math.min(cursor, value.length);

  const slashQuery = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n')) return null;
    const afterSlash = value.slice(1);
    if (afterSlash.includes(' ')) return null;
    return afterSlash;
  }, [value]);

  const matchedCommands = useMemo(() => {
    if (slashQuery === null) return [];
    return commands
      .filter(
        item =>
          fuzzyMatch(slashQuery, item.cmd.slice(1)) ||
          (item.aliases?.some(alias => fuzzyMatch(slashQuery, alias.slice(1))) ?? false) ||
          fuzzyMatch(slashQuery, item.desc),
      );
  }, [slashQuery, commands]);

  // Reserve two border rows. Keep the caret visible across soft wraps and explicit newlines.
  const innerWidth = Math.max(1, width - 4);
  const promptLayout = useMemo(() => {
    const options = INPUT_WRAP_OPTIONS;
    const limit = Math.max(1, Math.min(5, maxRows - 2));
    if (!value) {
      const placeholderText = fitWidth(placeholder, Math.max(1, innerWidth - 3));
      return {
        lines: [renderInputDisplay('', 0, isActive, placeholderText)],
        caretLine: 0,
        caretColumn: stringWidth('❯ '),
      };
    }
    const wrapped = (text: string) =>
      wrapAnsi(renderInputDisplay(text, safeCursor, isActive, placeholder), innerWidth, options).split('\n');
    const lines = wrapped(value);
    const caret = measurePromptCaret(value, safeCursor, isActive, innerWidth);
    const start = Math.max(0, caret.line - limit + 1);
    return {
      lines: lines.slice(start, start + limit),
      caretLine: caret.line - start,
      caretColumn: caret.column,
    };
  }, [value, safeCursor, isActive, placeholder, innerWidth, maxRows]);
  const display = promptLayout.lines;
  const inputCursorRef = useInputCursor(
    isActive && (declareCursor ?? true),
    1 + promptLayout.caretLine,
    2 + promptLayout.caretColumn,
  );
  const popupRows = Math.min(9, maxRows - 4 - display.length);
  const showPopup = matchedCommands.length > 0 && popupRows > 0;
  const safeCmdIdx = clampIndex(cmdIdx, matchedCommands.length);

  const runSlashCommand = (item: SlashCommandItem, argsText?: string) => {
    onChange('');
    setCursor(0);
    setCmdIdx(0);
    item.run(argsText);
  };

  useInput(
    (input, key, event) => {
      // 1. Bracketed paste ALWAYS inserts text verbatim and never triggers submit/commands.
      if (event.isPasted || key.isPasted) {
        if (input) {
          if (onPaste && onPaste(input)) {
            return;
          }
          const normalized = input.replace(/\r\n?/g, '\n');
          onChange(prev => {
            const pos = Math.min(safeCursor, prev.length);
            return prev.slice(0, pos) + normalized + prev.slice(pos);
          });
          setCursor(safeCursor + normalized.length);
        }
        return;
      }

      // 2. Ctrl+C clears non-empty draft before propagating to App exit handler.
      if (key.ctrl && input === 'c') {
        if (value.length > 0) {
          onChange('');
          setCursor(0);
          setCmdIdx(0);
          onClearDraft?.();
          event.stopImmediatePropagation();
        }
        return;
      }

      // 3. Shift+Tab cycles reasoning effort (consume before popup Tab completion).
      if (key.shift && key.tab) {
        onShiftTab?.();
        return;
      }

      // 4. Parent-specific shortcuts (approvals, tools toggle, context toggle, etc.).
      if (onExtraKey && onExtraKey(input, key, event)) {
        return;
      }

      // 5. Real-time '/' slash command popup navigation
      if (showPopup) {
        if (key.upArrow) {
          setCmdIdx(prev => (prev - 1 + matchedCommands.length) % matchedCommands.length);
          return;
        }
        if (key.downArrow) {
          setCmdIdx(prev => (prev + 1) % matchedCommands.length);
          return;
        }
        if (key.tab) {
          const picked = matchedCommands[safeCmdIdx];
          if (picked) {
            onChange(picked.cmd);
            setCursor(picked.cmd.length);
            setCmdIdx(0);
          }
          return;
        }
        if (key.return && !key.shift && !key.meta) {
          const picked = matchedCommands[safeCmdIdx];
          if (picked) {
            runSlashCommand(picked);
            return;
          }
        }
        if (key.escape) {
          onChange('');
          setCursor(0);
          setCmdIdx(0);
          onClearDraft?.();
          return;
        }
      }

      if (key.escape) {
        if (value.length > 0) {
          onChange('');
          setCursor(0);
          onClearDraft?.();
          return;
        }
        onEscapeWhenEmpty?.();
        return;
      }

      // Newline shortcuts: Shift+Enter, Alt+Enter, Ctrl+J
      if (
        (key.shift && key.return) ||
        (key.meta && key.return) ||
        (key.ctrl && input === 'j')
      ) {
        onChange(prev => {
          const pos = Math.min(safeCursor, prev.length);
          return prev.slice(0, pos) + '\n' + prev.slice(pos);
        });
        setCursor(safeCursor + 1);
        return;
      }

      if (key.return) {
        const trimmed = value.trim();
        if (!trimmed) return;
        if (trimmed.startsWith('/')) {
          const spaceIdx = trimmed.search(/\s/);
          const cmdToken = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
          const argsText = spaceIdx >= 0 ? trimmed.slice(spaceIdx).trim() : '';
          const exact = commands.find(
            item =>
              item.cmd.toLowerCase() === cmdToken ||
              (item.aliases?.some(alias => alias.toLowerCase() === cmdToken) ?? false),
          );
          if (exact) {
            runSlashCommand(exact, argsText || undefined);
            return;
          }
        }
        onSubmit(trimmed);
        return;
      }

      if (key.backspace) {
        const next = deletePrevCodePoint(value, safeCursor);
        onChange(next.text);
        setCursor(next.cursor);
        setCmdIdx(0);
        return;
      }
      if (key.delete) {
        const next = deleteNextCodePoint(value, safeCursor);
        onChange(next.text);
        setCursor(next.cursor);
        setCmdIdx(0);
        return;
      }
      if (key.leftArrow) {
        setCursor(moveCursorHorizontal(value, safeCursor, -1));
        return;
      }
      if (key.rightArrow) {
        setCursor(moveCursorHorizontal(value, safeCursor, 1));
        return;
      }
      if (key.upArrow) {
        const { lines, lineIdx, col } = getLineCol(value, safeCursor);
        if (lineIdx > 0) {
          setCursor(cursorFromLineCol(lines, lineIdx - 1, col));
          return;
        }
        if (value.length === 0) {
          onUpAtTopEmpty?.();
        }
        return;
      }
      if (key.downArrow) {
        const { lines, lineIdx, col } = getLineCol(value, safeCursor);
        if (lineIdx < lines.length - 1) {
          setCursor(cursorFromLineCol(lines, lineIdx + 1, col));
          return;
        }
        if (value.length === 0) {
          onDownAtBottom?.();
        }
        return;
      }
      if (key.home || (key.ctrl && input === 'a')) {
        const { lines, lineIdx } = getLineCol(value, safeCursor);
        setCursor(cursorFromLineCol(lines, lineIdx, 0));
        return;
      }
      if (key.end || (key.ctrl && input === 'e')) {
        const { lines, lineIdx } = getLineCol(value, safeCursor);
        setCursor(cursorFromLineCol(lines, lineIdx, lines[lineIdx]?.length ?? 0));
        return;
      }
      if (key.ctrl && input === 'u') {
        onChange('');
        setCursor(0);
        setCmdIdx(0);
        return;
      }

      if (input && !isModifiedKey(key) && !key.escape) {
        onChange(prev => {
          const pos = Math.min(safeCursor, prev.length);
          return prev.slice(0, pos) + input + prev.slice(pos);
        });
        setCursor(safeCursor + input.length);
        setCmdIdx(0);
      }
    },
    { isActive },
  );

  const popupNode = showPopup ? (
    <Box
      borderStyle="round"
      borderColor={THEME.border}
      paddingX={1}
      flexDirection="column"
    >
      {visibleRows(matchedCommands, safeCmdIdx, popupRows).map(({ item, idx }) => {
        const selected = idx === safeCmdIdx;
        const aliasTag =
          item.aliases && item.aliases.length > 0 ? ` (${item.aliases.slice(0, 2).join(', ')})` : '';
        const popupInner = innerWidth;
        const cmdW = stringWidth(`${selected ? '▸ ' : '  '}${item.cmd}${aliasTag}`);
        const descMax = Math.max(8, popupInner - cmdW - 2);
        return (
          <Box
            key={item.cmd}
            flexDirection="row"
            justifyContent="space-between"
            gap={1}
            onClick={() => runSlashCommand(item)}
          >
            <Box flexDirection="row">
              <Text bold={selected} color={selected ? THEME.accent : THEME.cyan} wrap="truncate-end">
                {selected ? '▸ ' : '  '}
                {item.cmd}
              </Text>
              {aliasTag ? <Text dim={true} wrap="truncate-end">{aliasTag}</Text> : null}
            </Box>
            <Text dim={!selected} wrap="truncate-end">
              {fitWidth(item.desc, descMax)}
            </Text>
          </Box>
        );
      })}
    </Box>
  ) : null;

  return (
    <Box flexDirection="column" flexShrink={0} width={width}>
      {popupPosition === 'above' ? popupNode : null}
      <Box
        ref={inputCursorRef}
        borderStyle="round"
        borderColor={isActive ? borderColor : THEME.border}
        paddingX={1}
        flexDirection="column"
      >
        <Ansi>{display.join('\n')}</Ansi>
      </Box>
      {popupPosition === 'below' ? popupNode : null}
    </Box>
  );
}
