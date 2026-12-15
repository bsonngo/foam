import { Decoration } from '@codemirror/view';
import type { MarkdownNode, PreviewDecorations } from './decorations';

const inlineStyles = {
  StrongEmphasis: {
    marker: 'EmphasisMark',
    style: Decoration.mark({ class: 'foam-strong' }),
  },
  Emphasis: {
    marker: 'EmphasisMark',
    style: Decoration.mark({ class: 'foam-emphasis' }),
  },
  Strikethrough: {
    marker: 'StrikethroughMark',
    style: Decoration.mark({ class: 'foam-strikethrough' }),
  },
  InlineCode: {
    marker: 'CodeMark',
    style: Decoration.mark({ class: 'foam-inline-code' }),
  },
};

export function decorateInline(
  node: MarkdownNode,
  decorations: PreviewDecorations
): void {
  switch (node.name) {
    case 'Escape':
      if (!decorations.selects(node)) {
        decorations.hide({ from: node.from, to: node.from + 1 });
      }
      break;
    case 'StrongEmphasis':
    case 'Emphasis':
    case 'Strikethrough':
    case 'InlineCode': {
      const { marker, style } = inlineStyles[node.name];
      const opening = node.firstChild;
      const closing = node.lastChild;
      if (
        opening?.name !== marker ||
        closing?.name !== marker ||
        opening.to >= closing.from
      ) {
        return;
      }
      decorations.add(style.range(opening.to, closing.from));
      if (!decorations.selects(node)) {
        decorations.hide(opening);
        decorations.hide(closing);
      } else {
        decorations.showDelimiter(opening);
        decorations.showDelimiter(closing);
      }
    }
  }
}
