import { autocompletion, pickedCompletion } from '@codemirror/autocomplete';
import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from '@codemirror/autocomplete';
import type { Extension, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type {
  CompletionItemWire,
  CompletionProvideResult,
  TextPosition,
} from '../shared/protocol';

export type CompletionRequester = (
  position: TextPosition,
  doc: Text,
  signal: AbortSignal
) => Promise<CompletionProvideResult | null>;

function offsetToPosition(doc: Text, offset: number): TextPosition {
  const clamped = Math.max(0, Math.min(offset, doc.length));
  const line = doc.lineAt(clamped);
  return {
    line: line.number - 1,
    character: clamped - line.from,
  };
}

function positionToOffset(doc: Text, position: TextPosition): number {
  const lineNo = Math.max(1, Math.min(position.line + 1, doc.lines));
  const line = doc.line(lineNo);
  return Math.max(line.from, Math.min(line.from + position.character, line.to));
}

function toCompletionType(kind: CompletionItemWire['kind']): string {
  switch (kind) {
    case 'alias':
      return 'variable';
    case 'placeholder':
      return 'interface';
    default:
      return 'text';
  }
}

function toCompletionOption(item: CompletionItemWire): Completion {
  return {
    label: item.filterText ?? item.label,
    displayLabel: item.label,
    detail: item.detail,
    type: toCompletionType(item.kind),
    apply: (
      view: EditorView,
      completion: Completion,
      from: number,
      to: number
    ) => {
      const hasClosingBrackets = view.state.sliceDoc(to, to + 2) === ']]';
      const insert = hasClosingBrackets
        ? item.insertText
        : `${item.insertText}]]`;
      const anchor = from + item.insertText.length + 2;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor },
        userEvent: 'input.complete',
        annotations: pickedCompletion.of(completion),
      });
    },
  };
}

export function foamCompletion(request: CompletionRequester): Extension {
  const source = async (
    context: CompletionContext
  ): Promise<CompletionResult | null> => {
    const match = context.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!match) {
      return null;
    }

    const controller = new AbortController();
    context.addEventListener('abort', () => controller.abort(), {
      onDocChange: true,
    });

    const doc = context.state.doc;
    const position = offsetToPosition(doc, context.pos);
    let result: CompletionProvideResult | null;
    try {
      result = await request(position, doc, controller.signal);
    } catch {
      return null;
    }
    if (
      controller.signal.aborted ||
      context.aborted ||
      !result ||
      result.status !== 'ok'
    ) {
      return null;
    }

    return {
      from: positionToOffset(doc, result.from),
      to: positionToOffset(doc, result.to),
      options: result.items.map(toCompletionOption),
      validFor: result.truncated ? undefined : /^[^\]\n|#]*$/,
    };
  };

  return autocompletion({
    override: [source],
    activateOnTyping: true,
  });
}
