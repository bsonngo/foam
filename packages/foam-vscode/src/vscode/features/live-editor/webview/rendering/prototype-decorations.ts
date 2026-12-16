import { StateField } from '@codemirror/state';
import type { Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { BlockProbeWidget, InlineProbeWidget } from './prototype-widgets';

// Temporary fixture markers. Remove these with the prototype.
export const INLINE_PROBE_MARKER = '<!-- foam-widget-inline-probe -->';
export const BLOCK_PROBE_MARKER = '<!-- foam-widget-block-probe -->';

export function inlineProbeDecorations(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[]
): DecorationSet {
  const ranges = [];
  const seen = new Set<number>();
  for (const visible of visibleRanges) {
    const first = doc.lineAt(visible.from).number;
    const last = doc.lineAt(visible.to).number;
    for (let number = first; number <= last; number++) {
      const line = doc.line(number);
      let offset = line.text.indexOf(INLINE_PROBE_MARKER);
      while (offset >= 0) {
        const position = line.from + offset + INLINE_PROBE_MARKER.length;
        if (
          position >= visible.from &&
          position <= visible.to &&
          !seen.has(position)
        ) {
          seen.add(position);
          ranges.push(
            Decoration.widget({
              widget: new InlineProbeWidget(),
              side: 1,
            }).range(position)
          );
        }
        offset = line.text.indexOf(
          INLINE_PROBE_MARKER,
          offset + INLINE_PROBE_MARKER.length
        );
      }
    }
  }
  return Decoration.set(ranges, true);
}

export const inlineProbe = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = inlineProbeDecorations(
        view.state.doc,
        view.visibleRanges
      );
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = inlineProbeDecorations(
          update.state.doc,
          update.view.visibleRanges
        );
      }
    }
  },
  { decorations: plugin => plugin.decorations }
);

function blockProbeDecorations(
  doc: Text,
  first: number,
  last: number
): DecorationSet {
  const ranges = [];
  for (let number = first; number <= last; number++) {
    const line = doc.line(number);
    if (line.text === BLOCK_PROBE_MARKER) {
      ranges.push(
        Decoration.widget({
          widget: new BlockProbeWidget(),
          block: true,
          side: -1,
        }).range(line.from)
      );
    }
  }
  return Decoration.set(ranges, true);
}

export const blockProbe = StateField.define<DecorationSet>({
  create(state) {
    if (!state.doc.toString().includes(BLOCK_PROBE_MARKER)) {
      return Decoration.none;
    }
    return blockProbeDecorations(state.doc, 1, state.doc.lines);
  },
  update(value, tr) {
    if (!tr.docChanged) return value;

    let decorations = value.map(tr.changes);
    tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      const first = tr.newDoc.lineAt(Math.max(0, fromB - 1)).number;
      const last = tr.newDoc.lineAt(Math.min(tr.newDoc.length, toB + 1)).number;
      const start = tr.newDoc.line(first).from;
      const end = tr.newDoc.line(last).to;
      const additions = blockProbeDecorations(tr.newDoc, first, last);
      const add = [];
      for (const cursor = additions.iter(); cursor.value; cursor.next()) {
        add.push(cursor.value.range(cursor.from));
      }
      decorations = decorations.update({
        filterFrom: start,
        filterTo: end + 1,
        filter: from => from < start || from > end,
        add,
        sort: true,
      });
    });
    return decorations;
  },
  provide: field => EditorView.decorations.from(field),
});
