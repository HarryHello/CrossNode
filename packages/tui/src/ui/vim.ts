export type VimMode = 'insert' | 'normal' | 'delete';

export function normalKey(
  key: string,
  mode: VimMode,
  value: string,
  cursor: number,
  move: (pos: number) => void,
  edit: (insert: string, from: number, to: number) => void,
  undo: () => void,
): VimMode {
  const start = value.slice(0, cursor).lastIndexOf('\n') + 1;
  const end = value.indexOf('\n', cursor) < 0 ? value.length : value.indexOf('\n', cursor);
  const first = start + (value.slice(start, end).match(/^\s*/)?.[0].length ?? 0);
  const previous = cursor - (Array.from(value.slice(0, cursor)).pop()?.length ?? 0);
  const next = cursor + (Array.from(value.slice(cursor))[0]?.length ?? 0);
  const word = cursor + (value.slice(cursor).match(/^\S*\s*/)?.[0].length ?? 0);
  const back = value.slice(0, cursor).trimEnd().replace(/\S+$/u, '').length;
  const target: Record<string, number> = {
    h: previous,
    l: next,
    '0': start,
    '^': first,
    $: end,
    w: word,
    b: back,
  };
  if (mode === 'delete') {
    if (key === 'd')
      edit(
        '',
        end === value.length ? Math.max(0, start - 1) : start,
        Math.min(value.length, end + 1),
      );
    else if (Object.hasOwn(target, key))
      edit('', Math.min(cursor, target[key]!), Math.max(cursor, target[key]!));
    return 'normal';
  }
  if (Object.hasOwn(target, key)) move(target[key]!);
  else if (key === 'd') return 'delete';
  else if (key === 'u') undo();
  else if (key === 'x' || key === 'X') {
    if (key === 'X' || cursor === end) edit('', previous, cursor);
    else edit('', cursor, next);
  } else if (key === 'j' || key === 'k') {
    const lines = value.split('\n');
    const index = value.slice(0, cursor).split('\n').length - 1 + (key === 'j' ? 1 : -1);
    const line = lines[index];
    if (line !== undefined) {
      const offset = lines.slice(0, index).reduce((sum, l) => sum + l.length + 1, 0);
      move(
        offset +
          Array.from(line)
            .slice(0, Array.from(value.slice(start, cursor)).length)
            .join('').length,
      );
    }
  } else if (key === 'o' || key === 'O') {
    const pos = key === 'o' ? end : start;
    edit('\n', pos, pos);
    if (key === 'O') move(pos);
    return 'insert';
  } else if (key === '/') {
    edit('/', cursor, cursor);
    return 'insert';
  } else if (['i', 'I', 'a', 'A'].includes(key)) {
    move(key === 'i' ? cursor : key === 'I' ? first : key === 'A' ? end : Math.min(next, end));
    return 'insert';
  }
  return 'normal';
}
