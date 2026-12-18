import { syntaxTree } from '@codemirror/language';
import { ViewPlugin } from '@codemirror/view';
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view';
import { CheckboxWidget } from './checkbox-widget';
import { previewDecorations } from './decorations';
import { imageWidgetType } from './image-widget';
import { imageSyntax } from './image-syntax';
import type { ImageLoader } from './image-widget';

export function createLivePreview(images?: ImageLoader) {
  const Image = images && imageWidgetType(images);
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = previewDecorations(
          view.state,
          view.visibleRanges,
          CheckboxWidget,
          Image
        );
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.startState.readOnly !== update.state.readOnly ||
          update.startState.field(imageSyntax, false) !==
            update.state.field(imageSyntax, false) ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = previewDecorations(
            update.state,
            update.view.visibleRanges,
            CheckboxWidget,
            Image
          );
        }
      }
    },
    { decorations: plugin => plugin.decorations }
  );
}

export const livePreview = createLivePreview();
export {
  blockTables,
  createBlockTables,
  parseGfmTable,
  scanTables,
  TableWidget,
} from './tables';
export type { ParsedTable, TableAlignment, TableCell } from './tables';
