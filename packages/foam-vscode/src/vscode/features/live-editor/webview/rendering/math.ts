import type { markdown } from '@codemirror/lang-markdown';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import katex from 'katex';
import type { MarkdownNode, PreviewDecorations } from './decorations';
import { CODE_ICON_PATH, createSvgIcon } from './icons';

type MarkdownConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>['extensions']
>;

export const MAX_MATH_EXPRESSION_LENGTH = 4096;

interface MathSourceRange {
  from: number;
  to: number;
}

export const showMathSource = StateEffect.define<MathSourceRange>();
export const hideMathSource = StateEffect.define<void>();

export const mathSourceState = StateField.define<readonly MathSourceRange[]>({
  create: () => [],
  update(value, transaction) {
    let ranges = transaction.docChanged
      ? value.map(range => ({
          from: transaction.changes.mapPos(range.from, 1),
          to: transaction.changes.mapPos(range.to, -1),
        }))
      : [...value];

    let explicitEffect = false;
    for (const effect of transaction.effects) {
      if (effect.is(showMathSource)) {
        explicitEffect = true;
        ranges = [effect.value];
      } else if (effect.is(hideMathSource)) {
        explicitEffect = true;
        ranges = [];
      }
    }

    if (!explicitEffect && transaction.selection) {
      ranges = ranges.filter(range =>
        transaction.newSelection.ranges.some(selection =>
          selection.empty
            ? selection.from > range.from && selection.from < range.to
            : selection.from < range.to && selection.to > range.from
        )
      );
    }
    return ranges;
  },
});

export function isMathSourceShown(
  state: EditorState,
  from: number,
  to: number
): boolean {
  return (
    state
      .field(mathSourceState, false)
      ?.some(range => range.from === from && range.to === to) ?? false
  );
}

export function mathSelectionIntersects(
  state: EditorState,
  { from, to }: { from: number; to: number }
): boolean {
  return state.selection.ranges.some(range =>
    range.empty
      ? range.from > from && range.from < to
      : range.from < to && range.to > from
  );
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isAsciiDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function findInlineMathEnd(text: string, openIndex: number): number {
  const afterOpen = text[openIndex + 1];
  if (!afterOpen || afterOpen === '$' || isWhitespace(afterOpen)) {
    return -1;
  }
  for (let i = openIndex + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '$') {
      if (text[i + 1] === '$') {
        return -1;
      }
      if (
        i === openIndex + 1 ||
        isWhitespace(text[i - 1]) ||
        isAsciiDigit(text[i + 1])
      ) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

function findSingleLineDisplayMathEnd(text: string, openIndex: number): number {
  for (let i = openIndex + 2; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '$' && text[i + 1] === '$') {
      const content = text.slice(openIndex + 2, i);
      if (!content.trim()) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

export const mathSyntax = {
  defineNodes: ['InlineMath', 'DisplayMath'],
  parseInline: [
    {
      name: 'Math',
      parse(context, next, from) {
        if (next !== 36) {
          return -1;
        }
        const start = from - context.offset;
        if (isEscaped(context.text, start)) {
          return -1;
        }
        if (context.text[start + 1] === '$') {
          const closeIndex = findSingleLineDisplayMathEnd(context.text, start);
          if (closeIndex < 0) {
            return -1;
          }
          const to = from + (closeIndex - start) + 2;
          return context.addElement(context.elt('DisplayMath', from, to));
        }
        const closeIndex = findInlineMathEnd(context.text, start);
        if (closeIndex < 0) {
          return -1;
        }
        const to = from + (closeIndex - start) + 1;
        return context.addElement(context.elt('InlineMath', from, to));
      },
    },
  ],
} satisfies MarkdownConfig;

export function renderKatexInto(
  container: HTMLElement,
  latex: string,
  displayMode: boolean
): void {
  if (latex.length > MAX_MATH_EXPRESSION_LENGTH) {
    container.classList.add('foam-math-error');
    container.textContent = latex;
    container.title = `Math expression exceeds ${MAX_MATH_EXPRESSION_LENGTH} characters`;
    return;
  }
  try {
    katex.render(latex, container, {
      displayMode,
      output: 'htmlAndMathml',
      trust: false,
      throwOnError: false,
      maxSize: 10,
      maxExpand: 100,
    });
  } catch (error) {
    container.classList.add('foam-math-error');
    container.textContent = latex;
    container.title =
      error instanceof Error ? error.message : 'Failed to render math';
  }
}

export class MathWidget extends WidgetType {
  constructor(
    readonly latex: string,
    readonly displayMode: boolean,
    readonly sourceFrom?: number,
    readonly sourceTo?: number
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      this.latex === other.latex &&
      this.displayMode === other.displayMode &&
      this.sourceFrom === other.sourceFrom &&
      this.sourceTo === other.sourceTo
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const container = view.dom.ownerDocument.createElement(
      this.displayMode ? 'div' : 'span'
    );
    container.className = this.displayMode
      ? 'foam-math foam-math-display'
      : 'foam-math foam-math-inline';
    container.contentEditable = 'false';
    renderKatexInto(container, this.latex, this.displayMode);

    if (
      this.displayMode &&
      this.sourceFrom !== undefined &&
      this.sourceTo !== undefined
    ) {
      const sourceButton = view.dom.ownerDocument.createElement('button');
      sourceButton.type = 'button';
      sourceButton.className = 'foam-math-source-button';
      sourceButton.append(
        createSvgIcon(view.dom.ownerDocument, CODE_ICON_PATH)
      );
      sourceButton.title = 'Show Syntax';
      sourceButton.setAttribute('aria-label', 'Show Syntax');
      sourceButton.addEventListener('mousedown', event => {
        event.stopPropagation();
      });
      sourceButton.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const anchor = Math.min(
          this.sourceFrom! + 2,
          Math.max(this.sourceFrom! + 1, view.state.doc.length)
        );
        view.dispatch({
          effects: showMathSource.of({
            from: this.sourceFrom!,
            to: this.sourceTo!,
          }),
          selection: { anchor },
        });
        view.focus();
      });
      container.append(sourceButton);
    }

    container.addEventListener('mousedown', event => {
      if (
        !(event instanceof MouseEvent) ||
        event.button !== 0 ||
        !view.contentDOM.contains(container)
      ) {
        return;
      }
      if (
        this.displayMode &&
        event.target instanceof Element &&
        event.target.closest('.foam-math-source-button')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (this.displayMode) {
        return;
      }
      const pos = view.posAtDOM(container);
      const delimiterLength = this.displayMode ? 2 : 1;
      const anchor = Math.min(pos + delimiterLength, view.state.doc.length);
      view.dispatch({ selection: { anchor } });
      view.focus();
    });

    return container;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click';
  }
}

export function decorateMath(
  node: MarkdownNode,
  decorations: PreviewDecorations
): false | void {
  if (node.name !== 'InlineMath' && node.name !== 'DisplayMath') {
    return;
  }
  const displayMode = node.name === 'DisplayMath';
  const delimiterLength = displayMode ? 2 : 1;
  if (node.to - node.from <= delimiterLength * 2) {
    return false;
  }
  const sourceShown = isMathSourceShown(decorations.state, node.from, node.to);
  if (sourceShown) {
    // Display previews are block decorations owned by blockMath's StateField.
    if (displayMode) return false;
    decorations.showDelimiter({
      from: node.from,
      to: node.from + delimiterLength,
    });
    decorations.showDelimiter({
      from: node.to - delimiterLength,
      to: node.to,
    });
    const latex = decorations.state.sliceDoc(
      node.from + delimiterLength,
      node.to - delimiterLength
    );
    decorations.add(
      Decoration.widget({
        widget: new MathWidget(latex, displayMode, node.from, node.to),
        block: displayMode,
        side: 1,
      }).range(node.to)
    );
    return false;
  }
  if (mathSelectionIntersects(decorations.state, node)) {
    decorations.showDelimiter({
      from: node.from,
      to: node.from + delimiterLength,
    });
    decorations.showDelimiter({
      from: node.to - delimiterLength,
      to: node.to,
    });
    return false;
  }
  const latex = decorations.state.sliceDoc(
    node.from + delimiterLength,
    node.to - delimiterLength
  );
  decorations.hide(
    node,
    new MathWidget(latex, displayMode, node.from, node.to)
  );
  return false;
}
