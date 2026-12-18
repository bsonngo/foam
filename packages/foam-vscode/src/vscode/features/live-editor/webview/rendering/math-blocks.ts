import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { isDragSelecting } from './drag-selection';
import {
  isMathSourceShown,
  MathWidget,
  mathSelectionIntersects,
  mathSourceState,
} from './math';

export interface MathBlockSpan {
  from: number;
  to: number;
  latex: string;
}

interface BlockMathState {
  blocks: MathBlockSpan[];
  decorations: DecorationSet;
}

const fenceLine = /^\s{0,3}\$\$\s*$/;

function sourceWidgetPosition(state: EditorState, to: number): number {
  const line = state.doc.lineAt(to);
  return line.to === to && to < state.doc.length ? to + 1 : to;
}

function isInsideCodeBlock(state: EditorState, pos: number): boolean {
  for (
    let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(
      state
    ).resolveInner(pos, 1);
    node;
    node = node.parent
  ) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
      return true;
    }
  }
  return false;
}

export function scanBlockMath(state: EditorState): MathBlockSpan[] {
  const blocks: MathBlockSpan[] = [];
  const doc = state.doc;
  for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber++) {
    const openLine = doc.line(lineNumber);
    if (!fenceLine.test(openLine.text)) {
      continue;
    }
    if (isInsideCodeBlock(state, openLine.from)) {
      continue;
    }
    let closeLineNumber = -1;
    for (let next = lineNumber + 1; next <= doc.lines; next++) {
      const candidate = doc.line(next);
      if (
        fenceLine.test(candidate.text) &&
        !isInsideCodeBlock(state, candidate.from)
      ) {
        closeLineNumber = next;
        break;
      }
    }
    if (closeLineNumber < 0) {
      // Unclosed $$ block remains raw Markdown.
      continue;
    }
    const closeLine = doc.line(closeLineNumber);
    const contentFrom = openLine.to + 1;
    const contentTo = closeLine.from;
    const latex =
      contentFrom < contentTo
        ? doc.sliceString(contentFrom, contentTo).trim()
        : '';
    if (latex) {
      blocks.push({ from: openLine.from, to: closeLine.to, latex });
    }
    lineNumber = closeLineNumber;
  }
  return blocks;
}

function buildDecorations(
  state: EditorState,
  blocks: readonly MathBlockSpan[]
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const source of state.field(mathSourceState, false) ?? []) {
    if (
      blocks.some(block => block.from === source.from && block.to === source.to)
    )
      continue;
    const node = syntaxTree(state).resolveInner(source.from, 1);
    if (
      node.name !== 'DisplayMath' ||
      node.from !== source.from ||
      node.to !== source.to
    )
      continue;
    ranges.push(
      Decoration.widget({
        widget: new MathWidget(
          state.sliceDoc(source.from + 2, source.to - 2),
          true,
          source.from,
          source.to
        ),
        block: true,
        side: 1,
      }).range(sourceWidgetPosition(state, source.to))
    );
  }
  for (const block of blocks) {
    if (isMathSourceShown(state, block.from, block.to)) {
      ranges.push(
        Decoration.widget({
          widget: new MathWidget(block.latex, true, block.from, block.to),
          block: true,
          side: 1,
        }).range(sourceWidgetPosition(state, block.to))
      );
      continue;
    }
    if (!isDragSelecting(state) && mathSelectionIntersects(state, block)) {
      continue;
    }
    ranges.push(
      Decoration.replace({
        widget: new MathWidget(block.latex, true, block.from, block.to),
        block: true,
      }).range(block.from, block.to)
    );
  }
  return Decoration.set(ranges, true);
}

export const blockMath = StateField.define<BlockMathState>({
  create(state) {
    const blocks = scanBlockMath(state);
    return { blocks, decorations: buildDecorations(state, blocks) };
  },
  update(value, tr) {
    const selectionChanged = !tr.startState.selection.eq(tr.newSelection);
    const sourceStateChanged =
      tr.startState.field(mathSourceState, false) !==
      tr.state.field(mathSourceState, false);
    const dragChanged =
      isDragSelecting(tr.startState) !== isDragSelecting(tr.state);
    if (
      !tr.docChanged &&
      !selectionChanged &&
      !sourceStateChanged &&
      !dragChanged
    ) {
      return value;
    }
    if (!tr.docChanged && !sourceStateChanged && isDragSelecting(tr.state)) {
      return value;
    }
    const blocks = tr.docChanged ? scanBlockMath(tr.state) : value.blocks;
    return {
      blocks,
      decorations: buildDecorations(tr.state, blocks),
    };
  },
  provide: field =>
    EditorView.decorations.from(field, value => value.decorations),
});

export function isInsideBlockMath(state: EditorState, pos: number): boolean {
  const blocks = state.field(blockMath, false)?.blocks;
  return blocks?.some(block => pos >= block.from && pos <= block.to) ?? false;
}
