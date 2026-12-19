import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { isDragSelecting } from './drag-selection';
import { readMediaEmbed, readMediaLink } from './media';
import { readMarkdownImage } from './images';

export const showImageSyntax = StateEffect.define<{
  from: number;
  to: number;
}>();
export const hideImageSyntax = StateEffect.define<null>();

function syntaxAt(
  state: EditorState,
  node: ReturnType<typeof syntaxTree>['topNode'],
  includeLinks: boolean
): { from: number; to: number } | undefined {
  return node.name === 'Image'
    ? readMarkdownImage(state, node)
    : node.name === 'MediaEmbed'
    ? readMediaEmbed(state, node)
    : includeLinks && node.name === 'Link'
    ? readMediaLink(state, node)
    : undefined;
}

function selectedSyntax(
  state: EditorState,
  selection: EditorState['selection']
): ReadonlyMap<number, number> {
  const selected = new Map<number, number>();
  const tree = syntaxTree(state);
  for (const range of selection.ranges) {
    if (range.empty) {
      const pos = Math.min(range.from, state.doc.length);
      for (let node = tree.resolveInner(pos); node; node = node.parent!) {
        const syntax = syntaxAt(state, node, false);
        if (syntax && pos > syntax.from && pos < syntax.to) {
          selected.set(syntax.from, syntax.to);
          break;
        }
      }
      continue;
    }
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        const syntax = syntaxAt(state, ref.node, true);
        if (syntax && range.from < syntax.to && range.to > syntax.from) {
          selected.set(syntax.from, syntax.to);
        }
      },
    });
  }
  return selected;
}

export const imageSyntax = StateField.define<ReadonlyMap<number, number>>({
  create: () => new Map(),
  update(value, tr) {
    const selectionChanged = !tr.startState.selection.eq(tr.newSelection);
    const dragChanged =
      isDragSelecting(tr.startState) !== isDragSelecting(tr.state);
    const hasExplicitEffect = tr.effects.some(
      effect => effect.is(showImageSyntax) || effect.is(hideImageSyntax)
    );
    if (
      !tr.docChanged &&
      !selectionChanged &&
      !dragChanged &&
      !hasExplicitEffect
    ) {
      return value;
    }
    if (!tr.docChanged && !hasExplicitEffect && isDragSelecting(tr.state)) {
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
    if (
      (selectionChanged || dragChanged) &&
      !tr.docChanged &&
      !hasExplicitEffect &&
      !isDragSelecting(tr.state)
    ) {
      next.clear();
      for (const [from, to] of selectedSyntax(tr.startState, tr.newSelection)) {
        next.set(from, to);
      }
    }
    if (
      next.size === value.size &&
      [...next].every(([from, to]) => value.get(from) === to)
    ) {
      return value;
    }
    return next;
  },
});

function dismissOutsideSource(view: EditorView): void {
  // Dispatch after CodeMirror applies the native selection or composition.
  queueMicrotask(() => {
    const active = view.state.field(imageSyntax, false);
    if (
      !active?.size ||
      isDragSelecting(view.state) ||
      view.compositionStarted ||
      !view.dom.isConnected
    )
      return;
    const inSource = [...active].some(([from, to]) =>
      view.state.selection.ranges.some(range =>
        range.empty
          ? range.from > from && range.from < to
          : range.from < to && range.to > from
      )
    );
    const selectionIsNonEmpty = view.state.selection.ranges.some(
      range => !range.empty
    );
    if (
      !inSource ||
      (!selectionIsNonEmpty &&
        !view.dom.contains(view.dom.ownerDocument.activeElement))
    ) {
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
