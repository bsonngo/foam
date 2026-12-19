import { syntaxTree } from '@codemirror/language';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { MarkdownNode, Span } from './decorations';

interface TaskCheckbox extends Span {
  marker: Span;
  checked: boolean;
}

export function selectsTaskMarker(
  state: EditorState,
  { from, to }: Span
): boolean {
  const line = state.doc.lineAt(from);
  return state.selection.ranges.some(range =>
    range.empty
      ? range.from >= from && range.from < to
      : range.from <= line.to && range.to > line.from
  );
}

export function readTaskCheckbox(
  state: EditorState,
  task: MarkdownNode
): TaskCheckbox | undefined {
  if (task.name !== 'Task') {
    return;
  }
  const bullet = task.prevSibling;
  const marker = task.getChild('TaskMarker');
  if (
    bullet?.name !== 'ListMark' ||
    !marker ||
    state.doc.lineAt(bullet.from).to < marker.to
  ) {
    return;
  }
  const text = state.sliceDoc(marker.from, marker.to);
  if (text === '[ ]' || text === '[x]' || text === '[X]') {
    return {
      from: bullet.from,
      to: marker.to,
      marker,
      checked: text !== '[ ]',
    };
  }
}

export function toggleTaskCheckbox(
  state: EditorState,
  position: number
): TransactionSpec | undefined {
  if (state.readOnly || position < 0 || position >= state.doc.length) {
    return;
  }
  const bullet = syntaxTree(state).resolveInner(position, 1);
  if (bullet.name !== 'ListMark' || bullet.from !== position) {
    return;
  }
  const task = bullet.nextSibling;
  const checkbox = task && readTaskCheckbox(state, task);
  if (checkbox) {
    const { marker, checked } = checkbox;
    return {
      changes: {
        from: marker.from + 1,
        to: marker.to - 1,
        insert: checked ? ' ' : 'x',
      },
      userEvent: 'input.checkbox',
    };
  }
}
