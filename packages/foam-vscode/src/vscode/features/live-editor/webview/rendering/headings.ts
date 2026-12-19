import type { EditorState } from '@codemirror/state';
import type { MarkdownNode, Span } from './decorations';

interface Heading {
  level: number;
  text: Span;
  hiddenMarker?: Span;
}

export function readHeading(
  state: EditorState,
  node: MarkdownNode,
  selects: (span: Span) => boolean
): Heading | undefined {
  const match = /^(?:ATXHeading([1-6])|SetextHeading([12]))$/.exec(node.name);
  if (!match) {
    return;
  }
  const marker = node.getChild('HeaderMark');
  if (!marker) {
    return;
  }

  const [, atx, setext] = match;
  const level = Number(atx ?? setext);
  const line = state.doc.lineAt(marker.from);
  if (setext) {
    return {
      level,
      text: { from: node.from, to: state.doc.line(line.number - 1).to },
    };
  }

  const separator =
    marker.to < line.to ? state.sliceDoc(marker.to, marker.to + 1) : '';
  const textFrom =
    separator === ' ' || separator === '\t' ? marker.to + 1 : marker.to;
  const closing = node.lastChild;
  const textTo =
    closing?.name === 'HeaderMark' && closing.from > marker.from
      ? closing.from
      : node.to;
  if (state.sliceDoc(textFrom, textTo).trim()) {
    return {
      level,
      text: { from: textFrom, to: textTo },
      hiddenMarker: selects(line)
        ? undefined
        : { from: marker.from, to: textFrom },
    };
  }
}
