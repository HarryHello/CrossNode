/**
 * Vendored Ink sets `key.meta = true` whenever `keypress.name === 'escape'`.
 * Always use this helper instead of checking `key.meta` directly so bare Esc is never swallowed.
 */
export function isModifiedKey(key: {
  ctrl?: boolean;
  meta?: boolean;
  escape?: boolean;
}): boolean {
  return Boolean(key.ctrl || (key.meta && !key.escape));
}
