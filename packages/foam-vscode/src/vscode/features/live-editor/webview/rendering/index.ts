import { syntaxTree } from '@codemirror/language';
import { ViewPlugin } from '@codemirror/view';
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view';
import { CheckboxWidget } from './checkbox-widget';
import { previewDecorations } from './decorations';

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = previewDecorations(
        view.state,
        view.visibleRanges,
        CheckboxWidget
      );
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.startState.readOnly !== update.state.readOnly ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = previewDecorations(
          update.state,
          update.view.visibleRanges,
          CheckboxWidget
        );
      }
    }
  },
  { decorations: plugin => plugin.decorations }
);
