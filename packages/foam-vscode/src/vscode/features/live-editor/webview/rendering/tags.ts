import type { markdown } from '@codemirror/lang-markdown';
import { Decoration } from '@codemirror/view';
import type { MarkdownNode, PreviewDecorations } from './decorations';

type MarkdownConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>['extensions']
>;

const TAG_BOUNDARY_RE = /^[\s({,;:]/;
const TAG_BODY_RE = /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*/u;
const PURE_DIGITS_RE = /^\d+$/;
const PURE_HEX_RE = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HAS_LETTER_RE = /\p{L}/u;
const EXCLUDED_PARENTS =
  /^(?:ATXHeading[1-6]|SetextHeading[12]|Link|Wikilink|Autolink|URL|InlineCode|FencedCode|CodeBlock|InlineMath|DisplayMath)$/;

const tagStyle = Decoration.mark({ class: 'foam-tag' });

export const tagSyntax = {
  defineNodes: ['FoamTag'],
  parseInline: [
    {
      name: 'FoamTag',
      after: 'Wikilink',
      parse(context, next, from) {
        if (next !== 35 || context.hasOpenLink) {
          return -1;
        }
        const start = from - context.offset;
        if (start > 0) {
          const prev = context.text[start - 1];
          if (!TAG_BOUNDARY_RE.test(prev)) {
            return -1;
          }
        }
        const match = TAG_BODY_RE.exec(context.text.slice(start + 1));
        if (!match) {
          return -1;
        }
        const body = match[0];
        if (
          PURE_DIGITS_RE.test(body) ||
          PURE_HEX_RE.test(body) ||
          !HAS_LETTER_RE.test(body)
        ) {
          return -1;
        }
        return context.addElement(
          context.elt('FoamTag', from, from + 1 + body.length)
        );
      },
    },
  ],
} satisfies MarkdownConfig;

export function decorateTag(
  node: MarkdownNode,
  decorations: PreviewDecorations
): void {
  if (node.name !== 'FoamTag') {
    return;
  }
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (EXCLUDED_PARENTS.test(parent.name)) {
      return;
    }
  }
  decorations.add(tagStyle.range(node.from, node.to));
}
