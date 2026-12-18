import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { isDragSelecting } from './drag-selection';
import {
  isMermaidSourceShown,
  mermaidSelectionIntersects,
  mermaidSourceState,
  MermaidWidget,
  readMermaidBlock,
} from './mermaid';
import type { MermaidBlockSpan, MermaidRenderer } from './mermaid';

interface BlockMermaidState {
  blocks: MermaidBlockSpan[];
  decorations: DecorationSet;
}

let nextMermaidBlockIdentity = 0;

export function scanMermaidBlocks(state: EditorState): MermaidBlockSpan[] {
  const blocks: MermaidBlockSpan[] = [];
  const tree = syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.type.isTop && ref.type !== tree.type) {
        return false;
      }
      if (ref.name === 'FencedCode') {
        const block = readMermaidBlock(state, ref.node);
        if (block) {
          blocks.push(block);
        }
        return false;
      }
    },
  });
  return blocks;
}

function buildDecorations(
  state: EditorState,
  blocks: readonly MermaidBlockSpan[],
  renderer?: MermaidRenderer,
  debounceChangedSource = false,
  previousBlocks: readonly MermaidBlockSpan[] = [],
  mapPreviousFrom?: (from: number) => number
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const block of blocks) {
    const previous = previousBlocks.find(candidate =>
      mapPreviousFrom
        ? mapPreviousFrom(candidate.from) === block.from
        : candidate.from === block.from
    );
    const delayRender =
      debounceChangedSource &&
      previous !== undefined &&
      previous.code !== block.code;
    if (isMermaidSourceShown(state, block.from, block.to)) {
      ranges.push(
        Decoration.widget({
          widget: new MermaidWidget(
            block.code,
            block.from,
            block.to,
            renderer,
            delayRender,
            block.identity
          ),
          block: true,
          side: 1,
        }).range(block.to)
      );
      continue;
    }
    if (!isDragSelecting(state) && mermaidSelectionIntersects(state, block)) {
      continue;
    }
    ranges.push(
      Decoration.replace({
        widget: new MermaidWidget(
          block.code,
          block.from,
          block.to,
          renderer,
          delayRender,
          block.identity
        ),
        block: true,
      }).range(block.from, block.to)
    );
  }
  return Decoration.set(ranges, true);
}

export function createBlockMermaid(renderer?: MermaidRenderer) {
  const identifyBlocks = (
    blocks: readonly MermaidBlockSpan[],
    previousBlocks: readonly MermaidBlockSpan[] = [],
    mapPreviousFrom?: (from: number) => number
  ): MermaidBlockSpan[] =>
    blocks.map(block => {
      const previous = previousBlocks.find(candidate =>
        mapPreviousFrom
          ? mapPreviousFrom(candidate.from) === block.from
          : candidate.from === block.from
      );
      return {
        ...block,
        identity: previous?.identity ?? ++nextMermaidBlockIdentity,
      };
    });

  return StateField.define<BlockMermaidState>({
    create(state) {
      const blocks = identifyBlocks(scanMermaidBlocks(state));
      return { blocks, decorations: buildDecorations(state, blocks, renderer) };
    },
    update(value, tr) {
      const selectionChanged = !tr.startState.selection.eq(tr.newSelection);
      const sourceStateChanged =
        tr.startState.field(mermaidSourceState, false) !==
        tr.state.field(mermaidSourceState, false);
      const dragChanged =
        isDragSelecting(tr.startState) !== isDragSelecting(tr.state);
      const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
      if (
        !tr.docChanged &&
        !selectionChanged &&
        !sourceStateChanged &&
        !dragChanged &&
        !treeChanged
      ) {
        return value;
      }
      if (
        !tr.docChanged &&
        !sourceStateChanged &&
        !treeChanged &&
        isDragSelecting(tr.state)
      ) {
        return value;
      }
      const blocks =
        tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state)
          ? identifyBlocks(
              scanMermaidBlocks(tr.state),
              value.blocks,
              tr.docChanged ? from => tr.changes.mapPos(from, 1) : undefined
            )
          : value.blocks;
      return {
        blocks,
        decorations: buildDecorations(
          tr.state,
          blocks,
          renderer,
          tr.docChanged,
          value.blocks,
          tr.docChanged ? from => tr.changes.mapPos(from, 1) : undefined
        ),
      };
    },
    provide: field =>
      EditorView.decorations.from(field, value => value.decorations),
  });
}

export const blockMermaid = createBlockMermaid();
