import chalk from 'chalk';
import React, { useMemo } from 'react';
import { Ansi, Box, Text } from '../ui-engine.js';
import { THEME } from './theme.js';

const MASCOT_PIXELS = [
  '....oo....oo....',
  '...oCCo..oCCo...',
  '...oPPooooPPo...',
  '..oPPPPPPPPPPo..',
  '.oPPCCCCCCCCPPo.',
  '.oPPCWWCCWWCPPo.',
  '.oPPCWWCCWWCPPo.',
  '.oPPCCCCCCCCPPo.',
  '.oPPPPPPPPPPPPo.',
  '..oPPDDDDDDPPo..',
  '...ooDDDDDDoo...',
  '.....oooooo.....',
];

const MASCOT_PALETTE: Record<string, string> = {
  o: '#9E3D19',
  D: '#C64F22',
  P: '#E86A33',
  C: '#F08A5D',
  W: '#FFF2E8',
};

const BLOCK_GLYPHS: Record<string, [string, string, string, string]> = {
  C: ['▄███▀', '█▌   ', '█▌   ', '▀███▄'],
  R: ['████▄', '█▌ ▐█', '████▀', '█▌ ▀█'],
  O: ['▄███▄', '█▌ ▐█', '█▌ ▐█', '▀███▀'],
  S: ['▄███▀', '▀███▄', '   ▐█', '▀███▀'],
  N: ['█▄ ▐█', '██▄▐█', '█▌▀██', '█▌ ▀█'],
  D: ['████▄', '█▌ ▐█', '█▌ ▐█', '████▀'],
  E: ['█████', '████ ', '█▌   ', '█████'],
};

const WORDMARK_ROW_COLORS = ['#F2986F', '#E86A33', '#D45728', '#AD421B'] as const;

function renderPixelGrid(grid: string[], palette: Record<string, string>): string {
  const lines: string[] = [];
  for (let y = 0; y < grid.length; y += 2) {
    const topRow = grid[y] ?? '';
    const botRow = grid[y + 1] ?? '';
    const width = Math.max(topRow.length, botRow.length);
    let line = '';
    for (let x = 0; x < width; x++) {
      const topKey = topRow[x] ?? '.';
      const botKey = botRow[x] ?? '.';
      const topColor = topKey !== '.' ? palette[topKey] : undefined;
      const botColor = botKey !== '.' ? palette[botKey] : undefined;
      if (!topColor && !botColor) {
        line += ' ';
      } else if (topColor && botColor) {
        line +=
          topColor === botColor
            ? chalk.hex(topColor)('█')
            : chalk.hex(topColor).bgHex(botColor)('▀');
      } else if (topColor) {
        line += chalk.hex(topColor)('▀');
      } else if (botColor) {
        line += chalk.hex(botColor)('▄');
      }
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function renderWordmark(word: string, compact: boolean): string {
  const letters = Array.from(word);
  if (compact) {
    const top = letters.map(ch => (BLOCK_GLYPHS[ch]?.[0] ?? '     ')).join(' ');
    const mid = letters.map(ch => (BLOCK_GLYPHS[ch]?.[1] ?? '     ')).join(' ');
    const bot = letters.map(ch => (BLOCK_GLYPHS[ch]?.[3] ?? '     ')).join(' ');
    return [
      chalk.hex(WORDMARK_ROW_COLORS[0])(top),
      chalk.hex(WORDMARK_ROW_COLORS[1])(mid),
      chalk.hex(WORDMARK_ROW_COLORS[3])(bot),
    ].join('\n');
  }
  const rows: string[] = [];
  for (let r = 0; r < 4; r++) {
    const rowStr = letters.map(ch => BLOCK_GLYPHS[ch]?.[r] ?? '     ').join(' ');
    rows.push(chalk.hex(WORDMARK_ROW_COLORS[r] ?? THEME.accent)(rowStr));
  }
  return rows.join('\n');
}

export interface BrandArtProps {
  variant: 'hero' | 'chat-logo' | 'chat-wordmark' | 'compact';
  columns?: number;
}

export function BrandArt({ variant, columns = 100 }: BrandArtProps): React.JSX.Element {
  const mascotAnsi = useMemo(() => renderPixelGrid(MASCOT_PIXELS, MASCOT_PALETTE), []);
  const wordmarkFullAnsi = useMemo(() => renderWordmark('CROSSNODE', false), []);
  const wordmarkCompactAnsi = useMemo(() => renderWordmark('CROSSNODE', true), []);

  if (variant === 'compact' || (variant === 'hero' && columns < 60)) {
    return (
      <Box flexDirection="column" alignItems="center">
        <Text bold={true} color={THEME.accent}>
          ◆ CROSSNODE
        </Text>
      </Box>
    );
  }

  if (variant === 'chat-logo') {
    return <Ansi>{mascotAnsi}</Ansi>;
  }

  if (variant === 'chat-wordmark') {
    if (columns < 76) {
      return (
        <Text bold={true} color={THEME.accent}>
          CROSSNODE
        </Text>
      );
    }
    return <Ansi>{wordmarkCompactAnsi}</Ansi>;
  }

  return (
    <Box flexDirection="column" alignItems="center" gap={1}>
      <Ansi>{mascotAnsi}</Ansi>
      <Ansi>{wordmarkFullAnsi}</Ansi>
    </Box>
  );
}
