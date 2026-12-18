import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { MarkdownNode } from './decorations';
import { mediaWidgetType } from './media-widget';
import type { MediaLoader } from './media-widget';
import { readMarkdownImage } from './images';
import { imageSyntax, isImageSyntaxShown } from './image-syntax';
import type { markdown } from '@codemirror/lang-markdown';

type MarkdownConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>['extensions']
>;
const mediaEmbed = /!\[\[([^\[\]|\\`\r\n]+)\]\]/y;

export const mediaEmbedSyntax = {
  defineNodes: ['MediaEmbed'],
  parseInline: [
    {
      name: 'MediaEmbed',
      before: 'Image',
      parse(context, next, from) {
        if (next !== 33) return -1;
        mediaEmbed.lastIndex = from - context.offset;
        const match = mediaEmbed.exec(context.text);
        if (!match || !mediaKind(match[1])) return -1;
        return context.addElement(
          context.elt('MediaEmbed', from, from + match[0].length)
        );
      },
    },
  ],
} satisfies MarkdownConfig;

export interface MediaLink {
  from: number;
  to: number;
  destination: string;
  label: string;
  kind: 'audio' | 'video';
}

export function mediaKind(destination: string): 'audio' | 'video' | undefined {
  let path: string;
  try {
    path = decodeURIComponent(destination.split('#', 1)[0]);
  } catch {
    return;
  }
  if (
    /^[a-z][a-z\d+.-]*:/i.test(path) ||
    path.startsWith('//') ||
    path.includes('?')
  )
    return;
  const extension = /\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase();
  return extension === 'mp4'
    ? 'video'
    : extension === 'mp3' || extension === 'wav' || extension === 'ogg'
    ? 'audio'
    : undefined;
}

export function readMediaLink(
  state: EditorState,
  node: MarkdownNode
): MediaLink | undefined {
  if (node.name !== 'Link') return;
  const line = state.doc.lineAt(node.from);
  if (node.to > line.to) return;
  const marks = node.getChildren('LinkMark');
  const url = node.getChild('URL');
  if (
    marks.length !== 4 ||
    !url ||
    marks[0].from !== node.from ||
    marks[1].to !== marks[2].from ||
    marks[2].to !== url.from ||
    url.to !== marks[3].from ||
    marks[3].to !== node.to
  )
    return;
  const destination = state.doc.sliceString(url.from, url.to);
  const kind = mediaKind(destination);
  if (!kind) return;
  return {
    from: node.from,
    to: node.to,
    destination,
    label: state.doc.sliceString(marks[0].to, marks[1].from),
    kind,
  };
}

export function readMediaEmbed(
  state: EditorState,
  node: MarkdownNode
): MediaLink | undefined {
  const line = state.doc.lineAt(node.from);
  if (
    node.to > line.to ||
    state.doc.sliceString(line.from, node.from).trim() ||
    state.doc.sliceString(node.to, line.to).trim()
  )
    return;
  if (node.name === 'Image') {
    const image = readMarkdownImage(state, node);
    const kind = image && mediaKind(image.destination);
    return image && kind ? { ...image, label: image.alt, kind } : undefined;
  }
  if (node.name !== 'MediaEmbed') return;
  const source = state.doc.sliceString(node.from, node.to);
  const destination = source.slice(3, -2);
  const kind = mediaKind(destination);
  return kind
    ? { from: node.from, to: node.to, destination, label: destination, kind }
    : undefined;
}

function scan(
  state: EditorState,
  from: number,
  to: number,
  Media: ReturnType<typeof mediaWidgetType>
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      if (ref.name !== 'Image' && ref.name !== 'MediaEmbed') return;
      const media = readMediaEmbed(state, ref.node);
      if (!media) return;
      const line = state.doc.lineAt(media.from);
      const widget = new Media(
        media.destination,
        media.label,
        media.kind,
        state.doc.sliceString(line.from, line.to)
      );
      ranges.push(
        isImageSyntaxShown(state, media.from, media.to)
          ? Decoration.widget({ widget, block: true, side: 1 }).range(line.to)
          : Decoration.replace({ widget, block: true }).range(
              line.from,
              line.to
            )
      );
      return false;
    },
  });
  return Decoration.set(ranges, true);
}

export function blockMedia(loader: MediaLoader) {
  const Media = mediaWidgetType(loader);
  return StateField.define<DecorationSet>({
    create(state) {
      return scan(state, 0, state.doc.length, Media);
    },
    update(value, tr) {
      // Reconfiguration can initialize this field before the preview parser
      // replaces the Source Mode syntax tree.
      if (
        !tr.docChanged &&
        syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ) {
        return scan(tr.state, 0, tr.state.doc.length, Media);
      }
      const oldSource = tr.startState.field(imageSyntax, false);
      const newSource = tr.state.field(imageSyntax, false);
      if (!tr.docChanged && oldSource === newSource) return value;
      let result = value.map(tr.changes);
      const refresh = (fromB: number, toB: number) => {
        const first = tr.state.doc.lineAt(Math.max(0, fromB - 1));
        const last = tr.state.doc.lineAt(
          Math.min(tr.state.doc.length, toB + 1)
        );
        const additions = scan(tr.state, first.from, last.to, Media);
        const add: Range<Decoration>[] = [];
        for (const cursor = additions.iter(); cursor.value; cursor.next())
          add.push(cursor.value.range(cursor.from, cursor.to));
        result = result.update({
          filterFrom: first.from,
          filterTo: last.to,
          filter: (from, to) => from < first.from || to > last.to,
          add,
          sort: true,
        });
      };
      tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) =>
        refresh(fromB, toB)
      );
      if (oldSource !== newSource) {
        for (const [from, to] of oldSource ?? [])
          refresh(tr.changes.mapPos(from), tr.changes.mapPos(to));
        for (const [from, to] of newSource ?? []) refresh(from, to);
      }
      return result;
    },
    provide: field => EditorView.decorations.from(field),
  });
}
