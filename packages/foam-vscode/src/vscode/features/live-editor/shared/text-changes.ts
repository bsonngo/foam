import type { DocumentRevision, TextChange, TextPosition } from './protocol';

export interface OffsetChange {
  from: number;
  to: number;
  insert: string;
}

export function normalizeLf(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function sameRevision(
  left: DocumentRevision,
  right: DocumentRevision
): boolean {
  return left.documentId === right.documentId && left.version === right.version;
}

function lineBounds(text: string): { from: number; to: number }[] {
  const lines = [];
  let from = 0;
  for (const eol of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ from, to: eol.index });
    from = eol.index + eol[0].length;
  }
  lines.push({ from, to: text.length });
  return lines;
}

export function toOffsetChanges(
  text: string,
  changes: readonly TextChange[]
): OffsetChange[] | undefined {
  const lines = lineBounds(text);
  const offsetAt = ({ line, character }: TextPosition): number | undefined => {
    const bounds = lines[line];
    if (
      bounds &&
      Number.isSafeInteger(character) &&
      character >= 0 &&
      character <= bounds.to - bounds.from
    ) {
      return bounds.from + character;
    }
  };

  const offsets: OffsetChange[] = [];
  let previous: OffsetChange | undefined;
  for (const { range, text: insert } of changes) {
    const from = offsetAt(range.start);
    const to = offsetAt(range.end);
    if (
      from === undefined ||
      to === undefined ||
      from > to ||
      (previous && (previous.from >= from || previous.to > from))
    ) {
      return;
    }
    previous = { from, to, insert };
    offsets.push(previous);
  }
  return offsets;
}

/** Converts offsets on a common LF base into protocol positions. */
export function toTextChanges(
  text: string,
  changes: readonly OffsetChange[]
): TextChange[] {
  const lines = lineBounds(text);
  let line = 0;
  const positionAt = (offset: number): TextPosition => {
    while (lines[line].to < offset) {
      line++;
    }
    return { line, character: offset - lines[line].from };
  };

  return changes.map(({ from, to, insert }) => ({
    range: { start: positionAt(from), end: positionAt(to) },
    text: insert,
  }));
}

export function applyOffsetChanges(
  text: string,
  changes: readonly OffsetChange[]
): string {
  const parts = [];
  let offset = 0;
  for (const { from, to, insert } of changes) {
    parts.push(text.slice(offset, from), insert);
    offset = to;
  }
  parts.push(text.slice(offset));
  return parts.join('');
}

export function contiguousChange(
  before: string,
  after: string
): OffsetChange[] {
  if (before === after) {
    return [];
  }
  let from = 0;
  while (from < before.length && before[from] === after[from]) {
    from++;
  }
  let to = before.length;
  let end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  return [{ from, to, insert: after.slice(from, end) }];
}
