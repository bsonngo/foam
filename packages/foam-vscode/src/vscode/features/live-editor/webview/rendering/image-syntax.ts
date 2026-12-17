import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export const showImageSyntax = StateEffect.define<{
  from: number;
  to: number;
}>();
export const hideImageSyntax = StateEffect.define<null>();

export const imageSyntax = StateField.define<ReadonlyMap<number, number>>({
  create: () => new Map(),
  update(value, tr) {
    if (
      !tr.docChanged &&
      !tr.effects.some(
        effect => effect.is(showImageSyntax) || effect.is(hideImageSyntax)
      )
    ) {
      return value;
    }
    const next = new Map<number, number>();
    for (const [from, to] of value) {
      const start = tr.changes.mapPos(from, 1);
      const end = tr.changes.mapPos(to, -1);
      if (end > start) next.set(start, end);
    }
    for (const effect of tr.effects) {
      if (effect.is(hideImageSyntax)) next.clear();
      if (effect.is(showImageSyntax)) {
        next.clear();
        next.set(effect.value.from, effect.value.to);
      }
    }
    return next;
  },
});

function dismissOutsideSource(view: EditorView): void {
  // Dispatch after CodeMirror applies the native selection or composition.
  queueMicrotask(() => {
    const active = view.state.field(imageSyntax, false);
    if (!active?.size || view.compositionStarted || !view.dom.isConnected)
      return;
    const withinEditor = view.dom.contains(
      view.dom.ownerDocument.activeElement
    );
    const inSource = [...active].some(([from, to]) =>
      view.state.selection.ranges.some(
        range => range.from <= to && range.to >= from
      )
    );
    if (!withinEditor || !inSource) {
      view.dispatch({ effects: hideImageSyntax.of(null) });
    }
  });
}

export const imageSyntaxInteraction = [
  EditorView.updateListener.of(update => {
    if (update.selectionSet && update.state.field(imageSyntax, false)?.size) {
      dismissOutsideSource(update.view);
    }
  }),
  EditorView.domEventObservers({
    focusout(event, view) {
      if (!view.dom.contains(event.relatedTarget as Node | null))
        dismissOutsideSource(view);
    },
    compositionend(_event, view) {
      dismissOutsideSource(view);
    },
  }),
];

export function isImageSyntaxShown(
  state: EditorState,
  from: number,
  to: number
): boolean {
  return state.field(imageSyntax, false)?.get(from) === to;
}
