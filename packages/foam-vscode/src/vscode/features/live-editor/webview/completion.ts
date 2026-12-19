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
    case 'section':
    case 'block':
      return 'property';
    case 'tag':
      return 'keyword';
    default:
      return 'text';
  }
}

function toCompletionOption(item: CompletionItemWire): Completion {
  const isTag = item.kind === 'tag';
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
      const suffix = view.state.sliceDoc(to, view.state.doc.lineAt(to).to);
      const isFragment = item.kind === 'section' || item.kind === 'block';
      const preservedTail = isTag
        ? undefined
        : (isFragment
            ? /^(?:\\?\|)(?:(?!\[\[|\]\]).)*\]\]/
            : /^(?:\\?\||#)(?:(?!\[\[|\]\]).)*\]\]/
          ).exec(suffix)?.[0];
      const closingLength = isTag
        ? 0
        : preservedTail?.length ?? (suffix.startsWith(']]') ? 2 : 0);
      const insertText =
        preservedTail && !isFragment
          ? item.insertText.split('|', 1)[0]
          : item.insertText;
      const insert = isTag || closingLength ? insertText : `${insertText}]]`;
      const anchor = from + insert.length + closingLength;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor },
        userEvent: 'input.complete',
        annotations: pickedCompletion.of(completion),
      });
    },
  };
}

function yamlTagContext(context: CompletionContext): boolean | undefined {
  const doc = context.state.doc;
  const curLine = doc.lineAt(context.pos);
  // Match the Host's frontmatter boundary and top-level key rules. The Host
  // still validates the actual completion context and computes its range.
  let open = 1;
  while (
    open <= curLine.number &&
    !/[^ \t]/.test(
      open === 1
        ? doc.line(open).text.replace(/^\uFEFF/, '')
        : doc.line(open).text
    )
  ) {
    open++;
  }
  if (
    open >= curLine.number ||
    (open === 1
      ? doc.line(open).text.replace(/^\uFEFF/, '')
      : doc.line(open).text) !== '---'
  ) {
    return undefined;
  }
  const current = curLine.text.slice(0, context.pos - curLine.from);
  let key: string | undefined;
  for (let n = open + 1; n <= curLine.number; n++) {
    const line = n === curLine.number ? current : doc.line(n).text;
    if (line.startsWith('---')) {
      return undefined;
    }
    const keyMatch = /^([^-\s#][^:]*?):/.exec(line);
    if (keyMatch) {
      key = keyMatch[1].replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  return (
    key === 'tags' &&
    (/^[^-\s#][^:]*?:/.test(current) || /^(\s|-\s)/.test(current)) &&
    !/^\s*-$/.test(current)
  );
}

function shouldRequestCompletion(context: CompletionContext): boolean {
  if (context.explicit) {
    return true;
  }
  const yaml = yamlTagContext(context);
  if (yaml !== undefined) {
    return yaml;
  }
  if (context.matchBefore(/\[\[[^\]\n|]*$/)) {
    return true;
  }
  if (context.matchBefore(/(?:^|\s)#[^\s#]*$/)) {
    return true;
  }
  return false;
}

function validForResult(
  result: Extract<CompletionProvideResult, { status: 'ok' }>
): RegExp | undefined {
  if (result.truncated || result.items.length === 0) {
    return undefined;
  }
  switch (result.items[0].kind) {
    case 'section':
      return /^(?!\^)[^\]\n|]*$/;
    case 'block':
      return /^\^[^\]\n|]*$/;
    case 'tag':
      return /^[^\s,[\]"'#]*$/;
    default:
      return /^[^\]\n|#]*$/;
  }
}

export function foamCompletion(request: CompletionRequester): Extension {
  const source = async (
    context: CompletionContext
  ): Promise<CompletionResult | null> => {
    if (!shouldRequestCompletion(context)) {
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

    const fromOffset = positionToOffset(doc, result.from);
    const toOffset = positionToOffset(doc, result.to);
    const replacesLeadingYamlHash =
      result.items[0]?.kind === 'tag' &&
      doc.sliceString(fromOffset, fromOffset + 1) === '#';
    // Host filtered the prefix up to the cursor. CodeMirror would otherwise
    // filter against the complete replacement range, including the suffix.
    const replacesSuffix = toOffset > context.pos;

    return {
      from: fromOffset,
      to: toOffset,
      options: result.items.map(toCompletionOption),
      ...(replacesLeadingYamlHash || replacesSuffix
        ? { filter: false }
        : { validFor: validForResult(result) }),
    };
  };

  return autocompletion({
    override: [source],
    activateOnTyping: true,
  });
}
