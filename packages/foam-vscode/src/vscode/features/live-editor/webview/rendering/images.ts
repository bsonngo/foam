import type { EditorState } from '@codemirror/state';
import type { MarkdownNode, Span } from './decorations';
import { mediaKind } from './media';

export interface InlineImage extends Span {
  destination: string;
  alt: string;
}

export function isStandaloneImage(
  state: EditorState,
  image: InlineImage
): boolean {
  const line = state.doc.lineAt(image.from);
  return (
    image.to <= line.to &&
    state.doc.sliceString(line.from, image.from).trim() === '' &&
    state.doc.sliceString(image.to, line.to).trim() === ''
  );
}

export function readInlineImage(
  state: EditorState,
  node: MarkdownNode
): InlineImage | undefined {
  const image = readMarkdownImage(state, node);
  return image && !mediaKind(image.destination) ? image : undefined;
}

export function readMarkdownImage(
  state: EditorState,
  node: MarkdownNode
): InlineImage | undefined {
  if (node.name !== 'Image' || node.to > state.doc.lineAt(node.from).to) {
    return undefined;
  }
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
  ) {
    return undefined;
  }
  const destination = state.doc.sliceString(url.from, url.to);
  return {
    from: node.from,
    to: node.to,
    alt: state.doc.sliceString(marks[0].to, marks[1].from),
    destination,
  };
}
