/** Small immutable list edits for the editor. */

export function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
  return items.map((x, i) => (i === index ? item : x));
}

export function removeAt<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, i) => i !== index);
}

/**
 * React keys for rows that have no id (a read only view): each row's content, with `#2`, `#3` on exact
 * repeats. A key moves with its row, never with its place.
 */
export function keysByContent<T>(items: readonly T[], content: (item: T) => string): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const text = content(item);
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return count === 1 ? text : `${text}#${count}`;
  });
}

export function moveBy<T>(items: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  const item = items[index];
  if (item === undefined || to < 0 || to >= items.length) return [...items];
  const out = removeAt(items, index);
  out.splice(to, 0, item);
  return out;
}
