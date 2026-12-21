import chalk from 'chalk';
import { marked, type Token, type Tokens } from 'marked';
import { stringWidth, truncateToWidth, wrapAnsi } from '../ui-engine.js';
import { THEME } from './theme.js';

const accent = chalk.hex(THEME.accent);
const cyan = chalk.hex(THEME.cyan);
const emerald = chalk.hex(THEME.emerald);
const coral = chalk.hex(THEME.coral);
const amber = chalk.hex(THEME.amber);
const muted = chalk.hex(THEME.muted);

function renderInlineTokens(tokens: Token[] | undefined): string {
  if (!tokens || tokens.length === 0) return '';
  let out = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text;
        out += t.tokens ? renderInlineTokens(t.tokens) : t.text;
        break;
      }
      case 'strong': {
        const s = token as Tokens.Strong;
        out += chalk.bold(renderInlineTokens(s.tokens));
        break;
      }
      case 'em': {
        const e = token as Tokens.Em;
        out += chalk.italic(renderInlineTokens(e.tokens));
        break;
      }
      case 'del': {
        const d = token as Tokens.Del;
        out += chalk.strikethrough(muted(renderInlineTokens(d.tokens)));
        break;
      }
      case 'codespan': {
        const c = token as Tokens.Codespan;
        out += cyan(`\`${c.text}\``);
        break;
      }
      case 'link': {
        const l = token as Tokens.Link;
        const label = renderInlineTokens(l.tokens) || l.text;
        out += l.href && l.href !== label ? `${cyan.underline(label)} ${muted(`(${l.href})`)}` : cyan.underline(label);
        break;
      }
      case 'image': {
        const img = token as Tokens.Image;
        out += muted(`[image: ${img.text || img.href}]`);
        break;
      }
      case 'br':
        out += '\n';
        break;
      case 'escape':
        out += (token as Tokens.Escape).text;
        break;
      default:
        out += 'text' in token && typeof token.text === 'string' ? token.text : token.raw;
        break;
    }
  }
  return out;
}

function wrapLines(text: string, width: number): string[] {
  const safeWidth = Math.max(12, Math.floor(width));
  return wrapAnsi(text, safeWidth, { hard: true, trim: false }).split('\n');
}

function renderCodeBlock(code: string, lang: string | undefined, width: number): string {
  const safeWidth = Math.max(16, Math.floor(width));
  const innerWidth = Math.max(8, safeWidth - 4);
  const label = lang ? ` ${lang} ` : ' code ';
  const topDash = Math.max(2, safeWidth - stringWidth(label) - 3);
  const topLine = muted('╭─') + accent(label) + muted('─'.repeat(topDash));
  const bottomLine = muted('╰' + '─'.repeat(Math.max(4, safeWidth - 2)));
  const rawLines = code.replace(/\r?\n$/, '').split('\n');
  const bodyLines: string[] = [];
  for (const rawLine of rawLines) {
    for (const wrapped of wrapLines(rawLine, innerWidth)) {
      bodyLines.push(muted('│ ') + wrapped);
    }
  }
  return [topLine, ...bodyLines, bottomLine].join('\n');
}

function renderTable(table: Tokens.Table, width: number): string {
  const colCount = Math.max(1, table.header.length);
  const headers = table.header.map(cell => renderInlineTokens(cell.tokens) || cell.text);
  const rows = table.rows.map(row => row.map(cell => renderInlineTokens(cell.tokens) || cell.text));
  const rawWidths = new Array<number>(colCount).fill(3);
  for (let c = 0; c < colCount; c++) {
    rawWidths[c] = Math.max(rawWidths[c]!, stringWidth(headers[c] ?? ''));
    for (const row of rows) {
      rawWidths[c] = Math.max(rawWidths[c]!, stringWidth(row[c] ?? ''));
    }
  }
  const budget = Math.max(colCount * 4, Math.floor(width) - (colCount + 1) * 3);
  const total = rawWidths.reduce((a, b) => a + b, 0);
  const colWidths = rawWidths.map(w =>
    total <= budget ? w : Math.max(3, Math.floor((w / total) * budget)),
  );
  const formatRow = (cells: string[], boldRow: boolean): string => {
    const formatted = colWidths.map((cw, idx) => {
      const cell = truncateToWidth(cells[idx] ?? '', cw);
      const pad = Math.max(0, cw - stringWidth(cell));
      const text = boldRow ? chalk.bold(cell) : cell;
      return text + ' '.repeat(pad);
    });
    return muted('│ ') + formatted.join(muted(' │ ')) + muted(' │');
  };
  const sep = muted('├─') + colWidths.map(cw => muted('─'.repeat(cw))).join(muted('─┼─')) + muted('─┤');
  return [
    formatRow(headers, true),
    sep,
    ...rows.map(row => formatRow(row, false)),
  ].join('\n');
}

function renderList(list: Tokens.List, width: number, depth: number): string {
  const lines: string[] = [];
  const startNum = typeof list.start === 'number' ? list.start : 1;
  list.items.forEach((item, idx) => {
    const marker = item.task
      ? item.checked
        ? emerald('[✓] ')
        : muted('[ ] ')
      : list.ordered
        ? amber(`${startNum + idx}. `)
        : accent('• ');
    const indent = '  '.repeat(depth);
    const markerWidth = stringWidth(marker) + indent.length;
    const itemWidth = Math.max(12, width - markerWidth);
    const bodyParts: string[] = [];
    const nestedLists: Tokens.List[] = [];
    for (const child of item.tokens) {
      if (child.type === 'list') {
        nestedLists.push(child as Tokens.List);
      } else if (child.type === 'text' || child.type === 'paragraph') {
        const inline = 'tokens' in child && child.tokens ? renderInlineTokens(child.tokens) : child.raw;
        if (inline) bodyParts.push(inline);
      } else {
        const rendered = renderBlockToken(child, itemWidth, depth + 1);
        if (rendered) bodyParts.push(rendered);
      }
    }
    const text = bodyParts.join('\n').trimEnd();
    const wrapped = wrapLines(text, itemWidth);
    wrapped.forEach((line, lineIdx) => {
      if (lineIdx === 0) {
        lines.push(`${indent}${marker}${line}`);
      } else {
        lines.push(`${indent}${' '.repeat(stringWidth(marker))}${line}`);
      }
    });
    for (const nested of nestedLists) {
      lines.push(renderList(nested, width, depth + 1));
    }
  });
  return lines.join('\n');
}

function renderBlockToken(token: Token, width: number, depth = 0): string {
  switch (token.type) {
    case 'space':
      return '';
    case 'hr':
      return muted('─'.repeat(Math.max(8, Math.min(width, 64))));
    case 'heading': {
      const h = token as Tokens.Heading;
      const content = renderInlineTokens(h.tokens) || h.text;
      const styled =
        h.depth === 1
          ? chalk.bold(accent(content))
          : h.depth === 2
            ? chalk.bold(cyan(content))
            : chalk.bold(content);
      return wrapLines(styled, width).join('\n');
    }
    case 'paragraph': {
      const p = token as Tokens.Paragraph;
      const content = renderInlineTokens(p.tokens) || p.text;
      return wrapLines(content, width).join('\n');
    }
    case 'text': {
      const t = token as Tokens.Text;
      const content = t.tokens ? renderInlineTokens(t.tokens) : t.text;
      return wrapLines(content, width).join('\n');
    }
    case 'code': {
      const c = token as Tokens.Code;
      return renderCodeBlock(c.text, c.lang, width);
    }
    case 'blockquote': {
      const bq = token as Tokens.Blockquote;
      const innerWidth = Math.max(12, width - 3);
      const inner = bq.tokens
        .map(child => renderBlockToken(child, innerWidth, depth))
        .filter(Boolean)
        .join('\n');
      return inner
        .split('\n')
        .map(line => accent('▎ ') + muted(line))
        .join('\n');
    }
    case 'list':
      return renderList(token as Tokens.List, width, depth);
    case 'table':
      return renderTable(token as Tokens.Table, width);
    case 'html':
      return wrapLines(muted((token as Tokens.HTML).text.trimEnd()), width).join('\n');
    default:
      return 'raw' in token ? wrapLines(token.raw.trimEnd(), width).join('\n') : '';
  }
}

export function renderMarkdownAnsi(source: string, width: number): string {
  const trimmed = source ?? '';
  if (!trimmed) return '';
  const safeWidth = Math.max(16, Math.floor(width));
  const tokens = marked.lexer(trimmed, { gfm: true, breaks: false });
  const blocks = tokens
    .map(token => renderBlockToken(token, safeWidth))
    .filter(block => block.length > 0);
  if (blocks.length === 0) {
    return wrapLines(trimmed, safeWidth).join('\n');
  }
  return blocks.join('\n\n');
}

export function renderDiffAnsi(diffText: string, width: number): string {
  const safeWidth = Math.max(16, Math.floor(width));
  const lines = diffText.split('\n');
  const rendered: string[] = [];
  for (const line of lines) {
    let styled: string;
    if (line.startsWith('diff --git') || line.startsWith('index ')) {
      styled = chalk.bold(muted(line));
    } else if (line.startsWith('+++') || line.startsWith('---')) {
      styled = chalk.bold(line);
    } else if (line.startsWith('@@')) {
      styled = cyan(line);
    } else if (line.startsWith('+')) {
      styled = emerald(line);
    } else if (line.startsWith('-')) {
      styled = coral(line);
    } else {
      styled = muted(line);
    }
    for (const wrapped of wrapLines(styled, safeWidth)) {
      rendered.push(wrapped);
    }
  }
  return rendered.join('\n');
}
