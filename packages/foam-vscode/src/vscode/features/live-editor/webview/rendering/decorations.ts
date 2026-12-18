import { syntaxTree } from '@codemirror/language';
import type { EditorState, Line, Range } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import type { DecorationSet, WidgetType } from '@codemirror/view';
import { decorateBlock } from './blocks';
import { CalloutTitleWidget, readCallout } from './callouts';
import { readTaskCheckbox, selectsTaskMarker } from './checkboxes';
import { readHeading } from './headings';
import { decorateInline } from './inline';
import { isStandaloneImage, readInlineImage } from './images';
import { isImageSyntaxShown } from './image-syntax';
import { decorateLink } from './links';
import { decorateMath } from './math';
import { isInsideBlockMath } from './math-blocks';
import { decorateTag } from './tags';

export interface Span {
  from: number;
  to: number;
}

export type MarkdownNode = ReturnType<typeof syntaxTree>['topNode'];

export interface PreviewDecorations {
  state: EditorState;
  add(range: Range<Decoration>): void;
  hide(marker: Span, widget?: WidgetType): void;
  showDelimiter(marker: Span): void;
  selects(span: Span): boolean;
  visibleLines(span: Span): Iterable<Line>;
}

const hiddenMarker = Decoration.replace({});
const delimiter = Decoration.mark({ class: 'foam-delimiter' });
const completedTask = Decoration.mark({ class: 'foam-task-completed' });
const calloutTitleText = Decoration.mark({ class: 'foam-callout-title-text' });
const headingStart = Decoration.line({
  attributes: { class: 'foam-heading-start' },
});
const headingEnd = Decoration.line({
  attributes: { class: 'foam-heading-end' },
});

export function selectionIntersects(state: EditorState, { from, to }: Span) {
  return state.selection.ranges.some(
    range => range.from <= to && range.to >= from
  );
}

export function previewDecorations(
  state: EditorState,
  visibleRanges: readonly Span[],
  Checkbox?: new (checked: boolean, disabled: boolean) => WidgetType,
  Image?: new (
    destination: string,
    alt: string,
    from?: number,
    to?: number,
    syntaxShown?: boolean
  ) => WidgetType
): DecorationSet {
  const rangesByStart = new Map<number, Range<Decoration>[]>();
  const add = (range: Range<Decoration>) => {
    const existing = rangesByStart.get(range.from);
    if (!existing) {
      rangesByStart.set(range.from, [range]);
    } else if (
      !existing.some(
        other => other.to === range.to && other.value.eq(range.value)
      )
    ) {
      existing.push(range);
    }
  };
  const selects = (span: Span) => selectionIntersects(state, span);
  const quoteDepths = new Map<number, number>();
  const calloutLines = new Set<number>();
  const tree = syntaxTree(state);

  for (const { from, to } of visibleRanges) {
    const decorations: PreviewDecorations = {
      state,
      add,
      selects,
      hide(marker, widget) {
        if (
          marker.from < marker.to &&
          marker.from < to &&
          marker.to > from &&
          marker.to <= state.doc.lineAt(marker.from).to
        ) {
          const replacement = widget
            ? Decoration.replace({ widget })
            : hiddenMarker;
          add(replacement.range(marker.from, marker.to));
        }
      },
      showDelimiter(marker) {
        add(delimiter.range(marker.from, marker.to));
      },
      *visibleLines(span) {
        const start = Math.max(from, span.from);
        const end = Math.min(to, span.to);
        for (let pos = start; pos <= end; ) {
          const line = state.doc.lineAt(pos);
          yield line;
          pos = line.to + 1;
        }
      },
    };
    let quoteDepth = 0;
    tree.iterate({
      from,
      to,
      enter(ref) {
        // Keep decoration traversal in the outer Markdown tree.
        if (ref.type.isTop && ref.type !== tree.type) {
          return false;
        }
        const node = ref.node;
        if (node.name === 'Image') {
          const image = Image && readInlineImage(state, node);
          if (image && !isStandaloneImage(state, image)) {
            const shown = isImageSyntaxShown(state, image.from, image.to);
            const widget = new Image(
              image.destination,
              image.alt,
              image.from,
              image.to,
              shown
            );
            if (shown) {
              decorations.add(
                Decoration.widget({ widget, side: 1 }).range(image.to)
              );
            } else {
              decorations.hide(image, widget);
            }
          }
          return false;
        }
        if (decorateLink(node, decorations) === false) {
          return false;
        }
        if (
          !isInsideBlockMath(state, node.from) &&
          decorateMath(node, decorations) === false
        ) {
          return false;
        }
        if (node.name === 'Task') {
          const checkbox = readTaskCheckbox(state, node);
          if (checkbox) {
            if (!selectsTaskMarker(state, checkbox)) {
              decorations.hide(
                checkbox,
                Checkbox && new Checkbox(checkbox.checked, state.readOnly)
              );
            }
            if (checkbox.checked) {
              const line = state.doc.lineAt(checkbox.to);
              const text = line.text.slice(checkbox.to - line.from);
              const contentOffset = text.search(/[^ \t]/);
              const contentFrom =
                contentOffset < 0 ? line.to : checkbox.to + contentOffset;
              if (contentFrom < node.to) {
                add(completedTask.range(contentFrom, node.to));
              }
            }
          }
        }
        if (node.name === 'Blockquote') {
          quoteDepth++;
          const callout = readCallout(state, node);
          if (callout) {
            for (const line of decorations.visibleLines(node)) {
              calloutLines.add(line.from);
            }
            const headerSpan = {
              from: callout.headerLineFrom,
              to: callout.headerLineTo,
            };
            if (!selects(headerSpan)) {
              decorations.hide(
                { from: callout.headerLineFrom, to: callout.prefixTo },
                new CalloutTitleWidget(
                  callout.tone,
                  callout.icon,
                  callout.defaultTitle,
                  callout.hasCustomTitle
                )
              );
              if (
                callout.hasCustomTitle &&
                callout.titleFrom < callout.titleTo &&
                callout.titleFrom < to &&
                callout.titleTo > from
              ) {
                add(calloutTitleText.range(callout.titleFrom, callout.titleTo));
              }
            }
          } else {
            for (const line of decorations.visibleLines(node)) {
              quoteDepths.set(
                line.from,
                Math.max(quoteDepths.get(line.from) ?? 0, quoteDepth)
              );
            }
          }
        }
        const heading = readHeading(state, node, selects);
        if (heading) {
          if (heading.hiddenMarker) {
            decorations.hide(heading.hiddenMarker);
          } else {
            const marker = node.getChild('HeaderMark');
            if (marker) {
              decorations.showDelimiter(marker);
            }
          }
          const { level, text } = heading;
          if (text.to >= from && text.from <= to) {
            add(
              Decoration.mark({ class: `foam-heading-${level}` }).range(
                text.from,
                text.to
              )
            );
          }
          const firstLine = state.doc.lineAt(text.from);
          if (firstLine.to >= from && firstLine.from <= to) {
            add(headingStart.range(firstLine.from));
          }
          const lastLine = state.doc.lineAt(text.to);
          if (lastLine.to >= from && lastLine.from <= to) {
            add(headingEnd.range(lastLine.from));
          }
        }
        decorateInline(node, decorations);
        decorateTag(node, decorations);
        decorateBlock(node, decorations);
      },
      leave(node) {
        if (node.name === 'Blockquote') {
          quoteDepth--;
        }
      },
    });
  }

  for (const [from, depth] of quoteDepths) {
    if (calloutLines.has(from)) {
      continue;
    }
    add(
      Decoration.line({
        attributes: {
          class: 'foam-quote-line',
          style: `--foam-quote-depth: ${depth}`,
        },
      }).range(from)
    );
  }
  return Decoration.set(Array.from(rangesByStart.values()).flat(), true);
}
