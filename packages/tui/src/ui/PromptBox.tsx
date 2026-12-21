import { clipboard, preview } from '../core/clipboard.ts';
import { AttachmentDraft } from './AttachmentDraft.ts';
import { normalKey, type VimMode } from './vim.ts';
import instances from '../ink/instances.js';
import { setClipboard } from '../ink/termio/osc.js';
import { externalEdit } from '../core/editor.ts';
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
import { INPUT_WRAP_OPTIONS, useInputCursor, type CaretOffset } from './input-cursor.ts';

export interface SlashCommandItem {
  cmd: string;
  aliases?: readonly string[];
  desc: string;
  required?: boolean;
  noArgs?: boolean;
  run: (argsText?: string) => void | Promise<boolean>;
}

export interface PromptBoxProps {
  value: string;
  onChange: (next: string | ((prev: string) => string)) => void;
  history?: string[];
  listFiles?: (path: string) => Promise<string[]>;
  canQueue?: boolean;
  vim?: boolean;
  allowFiles?: boolean;
  expanded?: boolean;
  onExpand?: (expanded: boolean) => void;
  onSubmit: (trimmedText: string, mode?: 'auto' | 'queue') => void;
  onCommandError?: (message: string) => void;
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

function getLineCol(
  text: string,
  cursor: number,
): { lines: string[]; lineIdx: number; col: number } {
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
  const column = Math.min(targetCol, lineLen);
  const unit = lines[clampedLine]?.charCodeAt(column) ?? 0;
  return offset + (unit >= 0xdc00 && unit <= 0xdfff ? column - 1 : column);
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
  anchor?: number | null,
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
  if (anchor != null && anchor !== cursor) {
    const start = Math.min(anchor, cursor),
      end = Math.max(anchor, cursor);
    return (
      value.slice(0, start) +
      chalk.bgHex(THEME.cyan).black(value.slice(start, end)) +
      value.slice(end)
    )
      .split('\n')
      .map((line, i) => (i === 0 ? promptPrefix : '  ') + line)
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

// Use the same physical wrapping as the painted prompt. Never split a wide grapheme.
function pointerOffset(value: string, width: number, row: number, column: number) {
  let base = 0;
  const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const line of value.split('\n')) {
    const wrapped = wrapAnsi('  ' + line, width, INPUT_WRAP_OPTIONS).split('\n');
    if (row < wrapped.length) {
      const index = Math.max(0, row);
      let offset = wrapped.slice(0, index).join('').length;
      let cells = 0;
      for (const { segment } of segments.segment(wrapped[index] ?? '')) {
        cells += stringWidth(segment);
        if (cells > column) break;
        offset += segment.length;
      }
      return base + Math.max(0, offset - 2);
    }
    row -= wrapped.length;
    base += line.length + 1;
  }
  return value.length;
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
  history,
  listFiles,
  canQueue,
  vim,
  allowFiles,
  expanded = false,
  onExpand,
  onCommandError,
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
  const [mode, setMode] = useState<VimMode>('insert');
  React.useEffect(() => setMode('insert'), [vim]);
  const [folded, setFolded] = useState<string | null>(null);
  const collapsed = folded === value && !expanded;
  const attachments = React.useContext(AttachmentDraft);
  const files = allowFiles ? attachments.files : [];
  const fileRows = (files.length || vim) && maxRows >= 4 ? 1 : 0;
  const [cursor, setCursor] = useState(() => value.length);
  const [cmdIdx, setCmdIdx] = useState(0);
  const [pickedFor, setPickedFor] = useState<string | null>(null);
  React.useEffect(() => {
    setPickedFor(null);
    setCmdIdx(0);
  }, [value]);
  const safeCursor = Math.min(cursor, value.length);

  const undo = React.useRef<
    ({ text: string; cursor: number } | { added: File[] } | { removed: File[] })[]
  >([]);
  const readingClipboard = React.useRef(0);
  const browsing = React.useRef<{
    items: string[];
    index: number;
    draft: string;
    cursor: number;
  } | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [search, setSearch] = useState<{ query: string; index: number } | null>(null);
  const matches = search
    ? (history?.filter((text) => text.toLowerCase().includes(search.query.toLowerCase())) ?? [])
    : [];
  const hit = matches[search?.index ?? 0];
  const [dismissed, setDismissed] = useState<string | null>(null);
  const localValue = React.useRef<string | null>(value);
  React.useLayoutEffect(() => {
    if (localValue.current !== value) {
      undo.current = [];
      browsing.current = null;
      setCursor(value.length);
      setAnchor(null);
    }
    localValue.current = null;
    setDismissed(null);
  }, [value]);
  const start = Math.min(anchor ?? safeCursor, safeCursor);
  const end = Math.max(anchor ?? safeCursor, safeCursor);
  const move = (pos: number, shift: boolean) => {
    setAnchor(shift ? (anchor ?? safeCursor) : null);
    setCursor(pos);
  };
  const edit = (insert: string, from = start, to = end) => {
    if (!insert && from === to) return;
    undo.current.push({ text: value, cursor: safeCursor });
    browsing.current = null;
    const next = value.slice(0, from) + insert + value.slice(to);
    localValue.current = next;
    // Terminals can deliver multiple printable keys before React paints.
    if (from === value.length && to === from) onChange((prev) => prev + insert);
    else onChange(next);
    move(from + insert.length, false);
  };
  const undoEdit = () => {
    const last = undo.current.pop();
    if (last && 'added' in last) {
      attachments.remove(last.added);
      return;
    }
    if (last && 'removed' in last) {
      attachments.add(last.removed);
      return;
    }
    if (last) {
      localValue.current = last.text;
      onChange(last.text);
      move(last.cursor, false);
    }
  };
  const insertPaste = (text: string) => {
    const normalized = text.replace(/\r\n?/g, '\n');
    if (!expanded && (normalized.length > 1000 || normalized.split('\n').length > 5))
      setFolded(value.slice(0, start) + normalized + value.slice(end));
    edit(normalized);
  };
  const pasteAtCursor = React.useRef<typeof edit | null>(null);
  React.useLayoutEffect(() => {
    pasteAtCursor.current = isActive ? insertPaste : null;
    return () => {
      pasteAtCursor.current = null;
    };
  });
  const recall = (text: string, pos = text.length) => {
    undo.current = [];
    localValue.current = text;
    onChange(text);
    move(pos, false);
  };
  const navigate = (delta: number) => {
    if (!history?.length || (!browsing.current && delta < 0)) return;
    const b = browsing.current ?? { items: history, index: -1, draft: value, cursor: safeCursor };
    b.index = Math.min(b.items.length - 1, b.index + delta);
    browsing.current = b.index < 0 ? null : b;
    if (b.index < 0) recall(b.draft, b.cursor);
    else recall(b.items[b.index]!);
  };

  const rawToken =
    listFiles && !search && !value.startsWith('/') && dismissed !== value && anchor === null
      ? value.slice(0, safeCursor).match(/(?:^|\s)@("[^"\n]*|[^\s@"]*)$/)?.[1]
      : undefined;
  const token = rawToken?.replace(/^"/, '');
  const directory = token === undefined ? undefined : token.slice(0, token.lastIndexOf('/') + 1);
  const [listing, setListing] = useState<{ dir: string; paths: string[] }>();
  React.useEffect(() => {
    if (directory === undefined || !listFiles) return;
    let stale = false;
    void listFiles(directory || '.')
      .then((paths) => {
        if (!stale) setListing({ dir: directory, paths });
      })
      .catch((error) => {
        if (!stale) onCommandError?.(String(error));
      });
    return () => {
      stale = true;
    };
  }, [directory, listFiles, onCommandError]);
  const slashQuery = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n')) return null;
    const afterSlash = value.slice(1);
    if (afterSlash.includes(' ')) return null;
    return afterSlash;
  }, [value]);

  const slashMatches = useMemo(() => {
    if (slashQuery === null) return [];
    const exact = commands.find((item) =>
      [item.cmd, ...(item.aliases ?? [])].includes(value.toLowerCase()),
    );
    const matches = commands.filter(
      (item) =>
        fuzzyMatch(slashQuery, item.cmd.slice(1)) ||
        (item.aliases?.some((alias) => fuzzyMatch(slashQuery, alias.slice(1))) ?? false) ||
        fuzzyMatch(slashQuery, item.desc),
    );
    return exact ? [exact, ...matches.filter((m) => m !== exact)] : matches;
  }, [slashQuery, commands, value]);

  const matchedCommands: readonly SlashCommandItem[] =
    token !== undefined && listing && listing.dir === directory
      ? listing.paths
          .filter((path) => path.toLowerCase().startsWith(token.toLowerCase()))
          .map((path) => ({
            cmd: path,
            desc: 'Tab 补全',
            run: () =>
              edit(
                path.endsWith('/')
                  ? path.includes(' ')
                    ? '"' + path
                    : path
                  : (path.includes(' ') ? JSON.stringify(path) : path) + ' ',
                safeCursor - (rawToken?.length ?? 0),
                safeCursor,
              ),
          }))
      : slashMatches;

  // Reserve two border rows. Keep the caret visible across soft wraps and explicit newlines.
  const inlineFiles = !fileRows && files.length ? '📎' + files.length + ' ' : '';
  const innerWidth = Math.max(1, width - 4 - stringWidth(inlineFiles));
  const promptLayout = useMemo(() => {
    const options = INPUT_WRAP_OPTIONS;
    const limit = expanded
      ? Math.max(1, maxRows - 3 - fileRows)
      : Math.max(1, Math.min(5, maxRows - 2 - fileRows));
    if (collapsed)
      return {
        lines: [
          fitWidth(
            '❯ 草稿已折叠 · ' +
              value.split('\n').length +
              ' 行 · ' +
              value.length +
              ' 字符 · Esc 展开',
            innerWidth,
          ),
        ],
        caretLine: 0,
        caretColumn: 0,
        offset: 0,
      };
    if (!value) {
      const placeholderText = fitWidth(placeholder, Math.max(1, innerWidth - 3));
      return {
        lines: [renderInputDisplay('', 0, isActive, placeholderText)],
        offset: 0,
        caretLine: 0,
        caretColumn: stringWidth('❯ '),
      };
    }
    const wrapped = (text: string) =>
      wrapAnsi(
        renderInputDisplay(text, safeCursor, isActive, placeholder, anchor),
        innerWidth,
        options,
      ).split('\n');
    const lines = wrapped(value);
    const caret = measurePromptCaret(value, safeCursor, isActive, innerWidth);
    const start = Math.max(0, caret.line - limit + 1);
    return {
      offset: start,
      lines: lines.slice(start, start + limit),
      caretLine: caret.line - start,
      caretColumn: caret.column,
    };
  }, [
    value,
    safeCursor,
    isActive,
    placeholder,
    innerWidth,
    maxRows,
    anchor,
    fileRows,
    expanded,
    collapsed,
  ]);
  const display = search
    ? [
        fitWidth(
          '历史 ' + search.query + ' ❯ ' + (hit?.replaceAll('\n', ' ') ?? '无匹配'),
          innerWidth,
        ),
      ]
    : promptLayout.lines;
  const inputCursorRef = useInputCursor(
    isActive && !search && !collapsed && (declareCursor ?? true),
    1 + promptLayout.caretLine,
    2 + stringWidth(inlineFiles) + promptLayout.caretColumn,
  );
  const popupRows = Math.min(9, maxRows - 4 - display.length - fileRows);
  const showPopup =
    !expanded && !collapsed && !search && matchedCommands.length > 0 && popupRows > 0;
  const safeCmdIdx = clampIndex(cmdIdx, matchedCommands.length);

  const runSlashCommand = (item: SlashCommandItem, argsText?: string) => {
    if (item.required && !argsText) {
      onChange(item.cmd + ' ');
      setCursor(item.cmd.length + 1);
      return;
    }
    if (item.noArgs && argsText) {
      onCommandError?.(item.cmd + ' 不接受参数');
      return;
    }
    const result = item.run(argsText);
    const clear = () => {
      onChange((prev) => (prev === value ? '' : prev));
      setCmdIdx(0);
    };
    if (result)
      void result
        .then((ok) => {
          if (ok) clear();
        })
        .catch((error) => onCommandError?.(String(error)));
    else clear();
  };

  useInput(
    (input, key, event) => {
      if (search) {
        if (key.escape || (key.ctrl && input === 'c')) {
          event.stopImmediatePropagation();
          setSearch(null);
        } else if (key.return) {
          if (hit !== undefined) {
            browsing.current = null;
            recall(hit);
          }
          setSearch(null);
        } else if (key.downArrow || (key.ctrl && input === 'r')) {
          setSearch({ ...search, index: (search.index + 1) % Math.max(1, matches.length) });
        } else if (key.upArrow) setSearch({ ...search, index: Math.max(0, search.index - 1) });
        else if (key.backspace)
          setSearch({ query: Array.from(search.query).slice(0, -1).join(''), index: 0 });
        else if (input && !isModifiedKey(key))
          setSearch({ query: search.query + input.replace(/[\r\n]/g, ' '), index: 0 });
        return;
      }
      // 1. Bracketed paste ALWAYS inserts text verbatim and never triggers submit/commands.
      if (event.isPasted || key.isPasted) {
        if (input) {
          if (onPaste && onPaste(input)) {
            return;
          }
          insertPaste(input);
        }
        return;
      }

      if (collapsed) {
        setFolded(null);
        if (key.escape) return;
      }
      if (key.meta && input === 'e') {
        try {
          const next = externalEdit(value, instances.get(process.stdout));
          if (next !== value) edit(next, 0, value.length);
        } catch (error) {
          onCommandError?.(String(error));
        }
        return;
      }
      if (
        onExpand &&
        ((key.ctrl && key.shift && input.toLowerCase() === 'e') || (key.meta && input === 'f'))
      ) {
        onExpand(!expanded);
        return;
      }
      if (expanded && key.escape && anchor === null) {
        onExpand?.(false);
        return;
      }
      if (expanded && key.return && !key.ctrl) {
        edit('\n');
        return;
      }
      if (key.meta && input === 'k') {
        const newline = value.indexOf('\n', safeCursor);
        edit('', start, start !== end ? end : newline < 0 ? value.length : newline);
        return;
      }
      if ((key.ctrl || key.meta) && input === 'v') {
        readingClipboard.current++;
        void clipboard()
          .then((data) => {
            if (!pasteAtCursor.current) return;
            if (typeof data === 'string') {
              if (data && !onPaste?.(data)) pasteAtCursor.current(data.replace(/\r\n?/g, '\n'));
            } else if (allowFiles) {
              undo.current.push({ added: data });
              attachments.add(data);
            } else onCommandError?.('当前输入仅支持文本');
          })
          .catch((error) => onCommandError?.(String(error)))
          .finally(() => {
            readingClipboard.current--;
          });
        return;
      }
      if (readingClipboard.current && (key.return || key.tab)) {
        onCommandError?.('正在读取剪贴板，内容出现后再发送');
        return;
      }
      if (key.backspace && !value && files.length) {
        const removed = files.slice(-1);
        undo.current.push({ removed });
        attachments.remove(removed);
        return;
      }
      // 2. Ctrl+C clears non-empty draft before propagating to App exit handler.
      if (key.ctrl && input === 'c') {
        if (start !== end) {
          event.stopImmediatePropagation();
          void setClipboard(value.slice(start, end))
            .then((raw) => {
              if (raw) process.stdout.write(raw);
            })
            .catch((error) => onCommandError?.(String(error)));
          return;
        }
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

      if (key.ctrl && input === 'r' && history) {
        setSearch({ query: '', index: 0 });
        return;
      }
      if (key.ctrl && input === 'z') {
        undoEdit();
        return;
      }
      if (key.escape && anchor !== null) {
        setAnchor(null);
        return;
      }
      if (vim && key.escape) {
        setMode('normal');
        return;
      }
      if (vim && mode !== 'insert' && input && !isModifiedKey(key) && !key.return && !key.tab) {
        setMode(
          normalKey(input, mode, value, safeCursor, (pos) => move(pos, false), edit, undoEdit),
        );
        return;
      }
      if (key.meta && key.upArrow && onUpAtTopEmpty && !value) {
        onUpAtTopEmpty();
        return;
      }
      if (token !== undefined && key.escape) {
        setDismissed(value);
        return;
      }
      // 5. Real-time '/' slash command popup navigation
      if (showPopup) {
        if (key.upArrow || key.downArrow) setPickedFor(value);
        if (key.upArrow) {
          setCmdIdx((prev) => (prev - 1 + matchedCommands.length) % matchedCommands.length);
          return;
        }
        if (key.downArrow) {
          setCmdIdx((prev) => (prev + 1) % matchedCommands.length);
          return;
        }
        if (key.tab) {
          const picked = matchedCommands[safeCmdIdx];
          if (picked && token !== undefined) {
            picked.run();
            return;
          }
          if (picked) {
            onChange(picked.cmd);
            setCursor(picked.cmd.length);
            setCmdIdx(0);
          }
          return;
        }
        if (key.return && !key.shift && !key.meta) {
          const picked =
            pickedFor === value || value === '/' ? matchedCommands[safeCmdIdx] : undefined;
          if (picked) {
            if (token !== undefined) picked.run();
            else runSlashCommand(picked);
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
      if ((key.shift && key.return) || (key.meta && key.return) || (key.ctrl && input === 'j')) {
        edit('\n');
        return;
      }

      if (key.tab) {
        if (
          canQueue &&
          token === undefined &&
          !value.startsWith('/') &&
          (value.trim() || files.length)
        )
          onSubmit(value.trim(), 'queue');
        return;
      }
      if (key.return) {
        const trimmed = value.trim();
        if (!trimmed && !files.length) return;
        if (trimmed.startsWith('/')) {
          const spaceIdx = trimmed.search(/\s/);
          const cmdToken = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
          const argsText = spaceIdx >= 0 ? trimmed.slice(spaceIdx).trim() : '';
          const exact = commands.find(
            (item) =>
              item.cmd.toLowerCase() === cmdToken ||
              (item.aliases?.some((alias) => alias.toLowerCase() === cmdToken) ?? false),
          );
          if (exact) {
            runSlashCommand(exact, argsText || undefined);
            return;
          }
          if (/^\/[\w-]+$/.test(cmdToken) && !value.startsWith(' ')) {
            onCommandError?.(
              '未知或当前不可用的命令 ' + cmdToken + '，按 Tab 补全，或在开头加空格发送原文',
            );
            return;
          }
        }
        if (expanded) onExpand?.(false);
        onSubmit(trimmed);
        return;
      }

      const wordLeft = () => value.slice(0, safeCursor).trimEnd().replace(/\S+$/u, '').length;
      const horizontal = (dir: -1 | 1) => moveCursorHorizontal(value, safeCursor, dir);
      const { lines, lineIdx, col } = getLineCol(value, safeCursor);
      if (key.backspace || key.delete || (key.ctrl && input === 'w')) {
        if (start !== end) edit('');
        else if (key.delete) edit('', safeCursor, horizontal(1));
        else edit('', key.meta || key.ctrl ? wordLeft() : horizontal(-1), safeCursor);
      } else if (key.leftArrow || key.rightArrow) {
        const left = key.leftArrow;
        const wordRight = () =>
          safeCursor + (value.slice(safeCursor).match(/^\s*\S+|^\s+$/u)?.[0].length ?? 0);
        move(
          !key.shift && start !== end
            ? left
              ? start
              : end
            : key.ctrl || key.meta
              ? left
                ? wordLeft()
                : wordRight()
              : horizontal(left ? -1 : 1),
          key.shift,
        );
      } else if (key.upArrow || key.downArrow) {
        const next = lineIdx + (key.upArrow ? -1 : 1);
        if (next >= 0 && next < lines.length) move(cursorFromLineCol(lines, next, col), key.shift);
        else if (!key.shift && !expanded) {
          if (key.upArrow && !value && onUpAtTopEmpty) onUpAtTopEmpty();
          else if (key.downArrow && !value && onDownAtBottom) onDownAtBottom();
          else navigate(key.upArrow ? 1 : -1);
        }
      } else if (key.home || (key.ctrl && input === 'a')) move(safeCursor - col, key.shift);
      else if (key.end || (key.ctrl && input === 'e'))
        move(safeCursor - col + lines[lineIdx]!.length, key.shift);
      else if (key.ctrl && input === 'u') edit('', start === end ? safeCursor - col : start, end);
      else if (input && !isModifiedKey(key) && !key.escape) edit(input);
    },
    { isActive },
  );

  const lastClick = React.useRef({ at: 0, pos: -1 });
  const point = (x: number, y: number) =>
    pointerOffset(value, innerWidth, promptLayout.offset + y - 1, x - 2 - stringWidth(inlineFiles));
  const popupNode = showPopup ? (
    <Box borderStyle="round" borderColor={THEME.border} paddingX={1} flexDirection="column">
      {visibleRows(matchedCommands, safeCmdIdx, popupRows).map(({ item, idx }) => {
        const selected = idx === safeCmdIdx;
        const aliasTag =
          item.aliases && item.aliases.length > 0
            ? ` (${item.aliases.slice(0, 2).join(', ')})`
            : '';
        const popupInner = innerWidth;
        const cmdW = stringWidth(`${selected ? '▸ ' : '  '}${item.cmd}${aliasTag}`);
        const descMax = Math.max(8, popupInner - cmdW - 2);
        return (
          <Box
            key={item.cmd}
            flexDirection="row"
            justifyContent="space-between"
            gap={1}
            onClick={() => (token !== undefined ? item.run() : runSlashCommand(item))}
          >
            <Box flexDirection="row">
              <Text
                bold={selected}
                color={selected ? THEME.accent : THEME.cyan}
                wrap="truncate-end"
              >
                {selected ? '▸ ' : '  '}
                {item.cmd}
              </Text>
              {aliasTag ? (
                <Text dim={true} wrap="truncate-end">
                  {aliasTag}
                </Text>
              ) : null}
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
      {fileRows ? (
        <Box
          height={1}
          paddingX={1}
          onClick={() => {
            const file = files.at(-1);
            if (file) void preview(file).catch((error) => onCommandError?.(String(error)));
          }}
        >
          {vim && (
            <Text bold color={THEME.accent}>
              {mode.toUpperCase() + ' '}
            </Text>
          )}
          {!!files.length && (
            <Text color={THEME.cyan} wrap="truncate-end">
              {fitWidth(
                '附件 ' +
                  files.length +
                  ' · ' +
                  files
                    .map((file, i) => i + 1 + ' ' + file.name.replace(/[\x00-\x1f]/g, ' '))
                    .join(' · '),
                innerWidth,
              )}
            </Text>
          )}
        </Box>
      ) : null}
      <Box
        height={expanded ? Math.max(3, maxRows - fileRows - 1) : undefined}
        ref={inputCursorRef}
        onClick={(e) => {
          if (!isActive || search) return;
          if (collapsed) {
            setFolded(null);
            return;
          }
          const pos = point(e.localCol, e.localRow);
          const now = Date.now();
          if (lastClick.current.pos === pos && now - lastClick.current.at < 400) {
            const word = new Intl.Segmenter(undefined, { granularity: 'word' })
              .segment(value)
              .containing(pos);
            if (word) {
              setAnchor(word.index);
              setCursor(word.index + word.segment.length);
            }
          } else move(pos, e.shift);
          lastClick.current = { at: now, pos };
        }}
        onDragStart={
          isActive && !search && !collapsed
            ? (e) => {
                setAnchor(point(e.localCol + e.startCol - e.col, e.localRow + e.startRow - e.row));
                setCursor(point(e.localCol, e.localRow));
              }
            : undefined
        }
        onDragMove={(e) => setCursor(point(e.localCol, e.localRow))}
        borderStyle="round"
        borderColor={isActive ? borderColor : THEME.border}
        paddingX={1}
        flexDirection="column"
      >
        <Ansi>{inlineFiles + display.join('\n')}</Ansi>
      </Box>
      {expanded ? (
        <Box height={1} onClick={() => onExpand?.(false)}>
          <Text color={THEME.cyan} wrap="truncate-end">
            {fitWidth(
              '第 ' +
                value.slice(0, safeCursor).split('\n').length +
                ' / ' +
                value.split('\n').length +
                ' 行 · ' +
                Array.from(value).length +
                ' 字符 · Esc 收起 · Ctrl+Enter 发送',
              innerWidth,
            )}
          </Text>
        </Box>
      ) : null}
      {popupPosition === 'below' ? popupNode : null}
    </Box>
  );
}
