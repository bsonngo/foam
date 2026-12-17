import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet, WidgetType } from '@codemirror/view';
import { imageWidgetType } from './image-widget';
import type { ImageLoader } from './image-widget';
import { isStandaloneImage, readInlineImage } from './images';
import { imageSyntax, isImageSyntaxShown } from './image-syntax';

interface BlockImages {
  candidates: DecorationSet;
  visible: DecorationSet;
}

function scan(
  state: EditorState,
  from: number,
  to: number,
  Image: new (
    destination: string,
    alt: string,
    from?: number,
    to?: number,
    syntaxShown?: boolean
  ) => WidgetType
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      if (ref.name !== 'Image') return;
      const image = readInlineImage(state, ref.node);
      if (!image || !isStandaloneImage(state, image)) return;
      const line = state.doc.lineAt(image.from);
      const shown = isImageSyntaxShown(state, image.from, image.to);
      const widget = new Image(
        image.destination,
        image.alt,
        image.from,
        image.to,
        shown
      );
      ranges.push(
        shown
          ? Decoration.widget({ widget, block: true, side: 1 }).range(line.to)
          : Decoration.replace({ widget, block: true }).range(
              line.from,
              line.to
            )
      );
    },
  });
  return Decoration.set(ranges, true);
}

export function blockImages(images: ImageLoader) {
  const Image = imageWidgetType(images, true);
  return StateField.define<BlockImages>({
    create(state) {
      const candidates = scan(state, 0, state.doc.length, Image);
      return { candidates, visible: candidates };
    },
    update(value, tr) {
      const oldSource = tr.startState.field(imageSyntax, false);
      const newSource = tr.state.field(imageSyntax, false);
      if (!tr.docChanged && oldSource === newSource) {
        return value;
      }
      let candidates = value.candidates.map(tr.changes);
      const refresh = (from: number, to: number) => {
        const first = tr.state.doc.lineAt(Math.max(0, from - 1));
        const last = tr.state.doc.lineAt(Math.min(tr.state.doc.length, to + 1));
        const additions = scan(tr.state, first.from, last.to, Image);
        const add: Range<Decoration>[] = [];
        for (const cursor = additions.iter(); cursor.value; cursor.next()) {
          add.push(cursor.value.range(cursor.from, cursor.to));
        }
        candidates = candidates.update({
          filterFrom: first.from,
          filterTo: last.to,
          filter: (from, to) => from < first.from || to > last.to,
          add,
          sort: true,
        });
      };
      tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
        refresh(fromB, toB);
      });
      if (oldSource !== newSource) {
        for (const [from, to] of oldSource ?? []) {
          refresh(tr.changes.mapPos(from), tr.changes.mapPos(to));
        }
        for (const [from, to] of newSource ?? []) refresh(from, to);
      }
      return { candidates, visible: candidates };
    },
    provide: field =>
      EditorView.decorations.from(field, value => value.visible),
  });
}
