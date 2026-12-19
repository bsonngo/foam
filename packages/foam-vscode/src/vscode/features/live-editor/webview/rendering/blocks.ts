import { Decoration } from '@codemirror/view';
import { findEnclosingCallout, readCallout } from './callouts';
import { readTaskCheckbox } from './checkboxes';
import type { MarkdownNode, PreviewDecorations } from './decorations';
import { codeLanguageLabel } from './languages';

const codeLine = Decoration.line({ attributes: { class: 'foam-code-line' } });
const codeStart = Decoration.line({ attributes: { class: 'foam-code-start' } });
const codeEnd = Decoration.line({ attributes: { class: 'foam-code-end' } });
const bullet = Decoration.mark({ class: 'foam-list-bullet' });
const ordinal = Decoration.mark({ class: 'foam-list-number' });

export function decorateBlock(
  node: MarkdownNode,
  decorations: PreviewDecorations
): void {
  const { doc } = decorations.state;
  switch (node.name) {
    case 'FencedCode':
    case 'CodeBlock':
      for (const line of decorations.visibleLines(node)) {
        decorations.add(codeLine.range(line.from));
        if (line.from <= node.from) {
          decorations.add(codeStart.range(line.from));
        }
        if (line.to >= node.to) {
          decorations.add(codeEnd.range(line.from));
        }
      }
      break;
    case 'CodeMark': {
      const block = node.parent;
      if (block?.name === 'FencedCode' && !decorations.selects(block)) {
        decorations.hide(node);
      } else if (block?.name === 'FencedCode') {
        decorations.showDelimiter(node);
      }
      break;
    }
    case 'CodeInfo': {
      const block = node.parent;
      if (block?.name !== 'FencedCode') {
        break;
      }
      if (decorations.selects(block)) {
        decorations.showDelimiter(node);
      } else {
        const language = decorations.state
          .sliceDoc(node.from, node.to)
          .match(/^\S+/)?.[0];
        if (language) {
          decorations.add(
            Decoration.line({
              attributes: {
                class: 'foam-code-badge',
                'data-foam-code-language': codeLanguageLabel(language),
              },
            }).range(doc.lineAt(node.from).from)
          );
          decorations.hide(node);
        }
      }
      break;
    }
    case 'Blockquote': {
      const callout = readCallout(decorations.state, node);
      if (callout) {
        for (const line of decorations.visibleLines(node)) {
          const classes = [
            'foam-callout-line',
            `foam-callout-tone-${callout.tone}`,
          ];
          if (line.from === callout.headerLineFrom) {
            classes.push('foam-callout-header', 'foam-callout-first');
          }
          if (line.from === callout.lastLineFrom) {
            classes.push('foam-callout-last');
          }
          decorations.add(
            Decoration.line({ attributes: { class: classes.join(' ') } }).range(
              line.from
            )
          );
        }
      }
      break;
    }
    case 'QuoteMark': {
      const line = doc.lineAt(node.from);
      const callout = findEnclosingCallout(decorations.state, node);
      if (decorations.selects(line)) {
        decorations.showDelimiter(node);
      } else if (callout && line.from === callout.headerLineFrom) {
        // Header prefix is replaced as a single range in decorations.ts.
      } else if (callout) {
        const nextCh = decorations.state.sliceDoc(node.to, node.to + 1);
        const hideTo =
          nextCh === ' ' || nextCh === '\t' ? node.to + 1 : node.to;
        decorations.hide({ from: node.from, to: hideTo });
      } else {
        decorations.hide(node);
      }
      break;
    }
    case 'ListMark': {
      const { state } = decorations;
      const task = node.nextSibling;
      if (task && readTaskCheckbox(state, task)) {
        break;
      }
      const line = doc.lineAt(node.from);
      if (node.parent?.parent?.name === 'OrderedList') {
        if (decorations.selects(line)) {
          decorations.showDelimiter(node);
        } else {
          decorations.add(ordinal.range(node.from, node.to));
        }
        break;
      }
      let prefixEnd = node.to - line.from;
      while (line.text[prefixEnd] === ' ' || line.text[prefixEnd] === '\t') {
        prefixEnd++;
      }
      const contentFrom = line.from + prefixEnd;
      const reveal = state.selection.ranges.some(range =>
        range.empty
          ? range.from >= node.from &&
            (range.from < contentFrom ||
              (range.from === contentFrom && contentFrom === line.to))
          : range.from <= line.to && range.to > line.from
      );
      if (reveal) {
        decorations.showDelimiter(node);
      } else {
        decorations.add(bullet.range(node.from, node.to));
      }
      break;
    }
  }
}
