import type { markdown } from '@codemirror/lang-markdown';
import { Decoration } from '@codemirror/view';
import type { MarkdownNode, PreviewDecorations } from './decorations';
import { readMediaLink } from './media';
import { isImageSyntaxShown } from './image-syntax';

type MarkdownConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>['extensions']
>;

const wikilink = /\[\[([^\[\]|\\`\r\n]+)(?:\|([^\[\]|\\`\r\n]+))?\]\]/y;

export const wikilinkSyntax = {
  defineNodes: ['Wikilink', 'WikilinkLabel'],
  parseInline: [
    {
      name: 'Wikilink',
      before: 'Link',
      parse(context, next, from) {
        const start = from - context.offset;
        if (
          next !== 91 || // [
          context.text[start + 1] !== '[' ||
          context.text[start - 1] === '[' ||
          context.text[start - 1] === '!' ||
          context.hasOpenLink
        ) {
          return -1;
        }
        wikilink.lastIndex = start;
        const match = wikilink.exec(context.text);
        if (!match) {
          return -1;
        }
        const [source, target, alias] = match;
        const end = start + source.length;
        const nextCharacter = context.text[end];
        // Leave adjacent Markdown link destinations and reference labels to Lezer.
        if (
          !target.trim() ||
          (alias !== undefined && !alias.trim()) ||
          nextCharacter === ']' ||
          nextCharacter === '(' ||
          (nextCharacter === '[' && context.text[end + 1] !== '[')
        ) {
          return -1;
        }
        const labelFrom =
          from + 2 + (alias === undefined ? 0 : target.length + 1);
        const labelTo = from + source.length - 2;
        return context.addElement(
          context.elt('Wikilink', from, labelTo + 2, [
            context.elt('WikilinkLabel', labelFrom, labelTo),
          ])
        );
      },
    },
  ],
} satisfies MarkdownConfig;

const linkStyle = Decoration.mark({ class: 'foam-link' });
const wikilinkStyle = Decoration.mark({ class: 'foam-wikilink' });

// Return false for constructs whose children should stay in source form.
export function decorateLink(
  node: MarkdownNode,
  decorations: PreviewDecorations
): false | void {
  switch (node.name) {
    case 'Link': {
      const [open, close, destinationOpen, destinationClose] =
        node.getChildren('LinkMark');
      const media = readMediaLink(decorations.state, node);
      if (
        !destinationClose ||
        open.to >= close.from ||
        destinationOpen.from !== close.to ||
        node.to > decorations.state.doc.lineAt(node.from).to ||
        (decorations.selects(node) &&
          (!media || isImageSyntaxShown(decorations.state, node.from, node.to)))
      ) {
        return false;
      }
      decorations.add(
        media
          ? Decoration.mark({
              class: 'foam-link foam-media-link',
              attributes: {
                'data-media-from': String(node.from),
                role: 'link',
                tabindex: '0',
                'aria-label': `Open ${media.label || media.kind}`,
              },
            }).range(open.to, close.from)
          : linkStyle.range(open.to, close.from)
      );
      decorations.hide(open);
      decorations.hide({ from: close.from, to: node.to });
      break;
    }
    case 'Wikilink': {
      const label = node.firstChild;
      if (label && !decorations.selects(node)) {
        decorations.add(wikilinkStyle.range(label.from, label.to));
        decorations.hide({ from: node.from, to: label.from });
        decorations.hide({ from: label.to, to: node.to });
      }
      break;
    }
    case 'Image':
    case 'LinkReference':
      return false;
    case 'Autolink':
      decorations.add(linkStyle.range(node.from, node.to));
      return false;
    case 'URL':
      if (node.parent?.name !== 'Link') {
        decorations.add(linkStyle.range(node.from, node.to));
      }
      return false;
  }
}
