import { deepEqual, equal, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { redo, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import {
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
} from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import type { DocumentSnapshot, TextChange } from '../../shared/protocol';
import {
  createEditorHistory,
  createWebviewSync,
  isLocalChange,
  remoteTransaction,
} from '../../webview/document-sync';
import { previewMode, sourceMode } from '../../webview/editor';
import {
  readTaskCheckbox,
  toggleTaskCheckbox,
} from '../../webview/rendering/checkboxes';
import {
  previewDecorations,
  selectionIntersects,
} from '../../webview/rendering/decorations';
import { readHeading } from '../../webview/rendering/headings';
import {
  BLOCK_PROBE_MARKER,
  blockProbe,
  INLINE_PROBE_MARKER,
  inlineProbeDecorations,
} from '../../webview/rendering/prototype-decorations';
import {
  BlockProbeWidget,
  InlineProbeWidget,
} from '../../webview/rendering/prototype-widgets';

function markdownState(doc: string) {
  return EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [previewMode, EditorState.allowMultipleSelections.of(true)],
  });
}

function headingsIn(state: EditorState) {
  const headings: NonNullable<ReturnType<typeof readHeading>>[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      const heading = readHeading(state, node.node, span =>
        selectionIntersects(state, span)
      );
      if (heading) {
        headings.push(heading);
      }
    },
  });
  return headings;
}

function renderedRanges(
  state: EditorState,
  visible = [{ from: 0, to: state.doc.length }]
) {
  const ranges = [];
  for (
    const cursor = previewDecorations(state, visible).iter();
    cursor.value;
    cursor.next()
  ) {
    const { from, to, value } = cursor;
    ranges.push({
      from,
      to,
      text: state.sliceDoc(from, to),
      className: value.spec.class ?? value.spec.attributes?.class,
      style: value.spec.attributes?.style,
      language: value.spec.attributes?.['data-foam-code-language'],
    });
  }
  return ranges;
}

function hiddenMarkers(state: EditorState) {
  return renderedRanges(state)
    .filter(range => !range.className)
    .map(range => range.text);
}

function markedText(state: EditorState, className: string) {
  return renderedRanges(state)
    .filter(range => range.className === className)
    .map(range => range.text);
}

test('detects and styles ATX headings at all six levels', () => {
  const state = markdownState(
    '# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n\nBody'
  );
  const headings = headingsIn(state);
  deepEqual(
    headings.map(heading => heading.level),
    [1, 2, 3, 4, 5, 6]
  );
  deepEqual(
    headings.map(({ text }) => state.sliceDoc(text.from, text.to)),
    ['One', 'Two', 'Three', 'Four', 'Five', 'Six']
  );
  for (const { level, hiddenMarker } of headings) {
    ok(hiddenMarker);
    equal(
      state.sliceDoc(hiddenMarker.from, hiddenMarker.to),
      '#'.repeat(level) + ' '
    );
  }
});

test('styles Setext H1 and H2 text and leaves the underline visible', () => {
  const state = markdownState('Top\nSecond line\n===\n\nLower\n---');
  deepEqual(
    headingsIn(state).map(({ level, text, hiddenMarker }) => ({
      level,
      text: state.sliceDoc(text.from, text.to),
      hiddenMarker,
    })),
    [
      { level: 1, text: 'Top\nSecond line', hiddenMarker: undefined },
      { level: 2, text: 'Lower', hiddenMarker: undefined },
    ]
  );
});

test('leaves empty ATX headings visible, including headings with only closing markers', () => {
  const state = markdownState('#\n##    \n### ###\n####\t\n\nBody');
  deepEqual(headingsIn(state), []);
});

test('hides the opening marker and at most one separator without crossing a line boundary', () => {
  const state = markdownState('##   Spaced ##\n#\tTabbed\n\nBody');
  const [spaced, tabbed] = headingsIn(state);
  for (const [heading, expected] of [
    [spaced, '## '],
    [tabbed, '#\t'],
  ] as const) {
    const { hiddenMarker } = heading;
    ok(hiddenMarker);
    const line = state.doc.lineAt(hiddenMarker.from);
    ok(hiddenMarker.to <= line.to);
    equal(state.sliceDoc(hiddenMarker.from, hiddenMarker.to), expected);
  }
  equal(state.sliceDoc(spaced.text.from, spaced.text.to), '  Spaced ');
});

test('reveals the ATX marker at the start, middle and end of the entire heading line', () => {
  const state = markdownState('  ## Heading\n\nBody');
  const line = state.doc.line(1);
  for (const anchor of [line.from, line.from + 6, line.to]) {
    const current = state.update({ selection: { anchor } }).state;
    equal(headingsIn(current)[0].hiddenMarker, undefined);
  }
  const outside = state.update({ selection: { anchor: line.to + 1 } }).state;
  ok(headingsIn(outside)[0].hiddenMarker);
});

test('reveals each heading crossed by a multi-line selection, including its endpoints', () => {
  const state = markdownState('# First\n## Middle\n### Last\n#### Outside');
  const current = state.update({
    selection: { anchor: state.doc.line(3).from, head: state.doc.line(1).to },
  }).state;
  deepEqual(
    headingsIn(current).map(heading => !!heading.hiddenMarker),
    [false, false, false, true]
  );
});

test('checks both the main and secondary selection ranges', () => {
  const state = markdownState('# First\n## Middle\n### Last');
  const current = state.update({
    selection: EditorSelection.create(
      [EditorSelection.cursor(0), EditorSelection.cursor(state.doc.length)],
      1
    ),
  }).state;
  deepEqual(
    headingsIn(current).map(heading => !!heading.hiddenMarker),
    [false, true, false]
  );
});

test('ignores heading-like Markdown in fenced code and inline code', () => {
  const state = markdownState(
    '```md\n# Fenced\n```\n\n`# Inline`\n\n# Heading'
  );
  deepEqual(
    headingsIn(state).map(({ text }) => state.sliceDoc(text.from, text.to)),
    ['Heading']
  );
});

test('ignores escaped headings and invalid ATX syntax', () => {
  const state = markdownState('\\# Escaped\n#MissingSpace\n####### Too many');
  deepEqual(headingsIn(state), []);
});

test('preserves Unicode and Vietnamese Markdown when calculating decorations', () => {
  const doc = '# Tiếng Việt 🌿\n\nCây xanh\n===\n\nNội dung';
  const state = markdownState(doc);
  deepEqual(
    headingsIn(state).map(({ text }) => state.sliceDoc(text.from, text.to)),
    ['Tiếng Việt 🌿', 'Cây xanh']
  );
  previewDecorations(state, [{ from: 0, to: doc.length }]);
  equal(state.doc.toString(), doc);
  equal(state.selection.main.head, doc.length);
});

test('only decorates visible headings and sorts and deduplicates overlapping ranges', () => {
  const state = markdownState(
    '# Offscreen\n## Visible\n### Also visible\n#### Offscreen\n\nBody'
  );
  const first = state.doc.line(2);
  const second = state.doc.line(3);
  const ranges = renderedRanges(state, [
    { from: second.from, to: second.to },
    { from: first.from, to: second.to },
    { from: first.from + 1, to: first.to },
  ]);
  deepEqual(
    ranges
      .filter(({ from, to }) => from < to)
      .map(({ text, className }) => [text, className]),
    [
      ['## ', undefined],
      ['Visible', 'foam-heading-2'],
      ['### ', undefined],
      ['Also visible', 'foam-heading-3'],
    ]
  );
  for (const className of ['foam-heading-start', 'foam-heading-end']) {
    deepEqual(
      ranges
        .filter(range => range.className === className)
        .map(range => range.from),
      [first.from, second.from]
    );
  }
});

test('formats both emphasis delimiter styles, strikethrough and inline code', () => {
  const state = markdownState(
    '**strong** __bold__ *em* _italic_ ~~gone~~ `` a ` b ``\n\nBody'
  );
  deepEqual(markedText(state, 'foam-strong'), ['strong', 'bold']);
  deepEqual(markedText(state, 'foam-emphasis'), ['em', 'italic']);
  deepEqual(markedText(state, 'foam-strikethrough'), ['gone']);
  deepEqual(markedText(state, 'foam-inline-code'), [' a ` b ']);
  deepEqual(hiddenMarkers(state), [
    '**',
    '**',
    '__',
    '__',
    '*',
    '*',
    '_',
    '_',
    '~~',
    '~~',
    '``',
    '``',
  ]);
});

test('formats nested emphasis and heading content on the same line', () => {
  const state = markdownState(
    '# ***both*** **outer _inner_** _separate_\n\nBody'
  );
  deepEqual(markedText(state, 'foam-heading-1'), [
    '***both*** **outer _inner_** _separate_',
  ]);
  deepEqual(markedText(state, 'foam-strong'), ['both', 'outer _inner_']);
  deepEqual(markedText(state, 'foam-emphasis'), [
    '**both**',
    'inner',
    'separate',
  ]);
  deepEqual(hiddenMarkers(state), [
    '# ',
    '*',
    '**',
    '**',
    '*',
    '**',
    '_',
    '_',
    '**',
    '_',
    '_',
  ]);
});

test('reveals the active inline construct and keeps other constructs on the same line formatted', () => {
  const doc = '**bold** _italic_ ~~strike~~ `code`\n\nBody';
  const state = markdownState(doc);
  for (const anchor of [0, doc.indexOf('bold') + 2, '**bold**'.length]) {
    const current = state.update({ selection: { anchor } }).state;
    deepEqual(hiddenMarkers(current), ['_', '_', '~~', '~~', '`', '`']);
  }
  const current = state.update({
    selection: {
      anchor: doc.indexOf('strike') + 3,
      head: doc.indexOf('italic'),
    },
  }).state;
  deepEqual(hiddenMarkers(current), ['**', '**', '`', '`']);
});

test('reveals delimiters for nested constructs and secondary selections', () => {
  const doc = '***both*** _italic_ ~~strike~~\n\nBody';
  const state = markdownState(doc).update({
    selection: EditorSelection.create(
      [
        EditorSelection.cursor(doc.indexOf('both') + 1),
        EditorSelection.range(doc.indexOf('strike'), doc.indexOf('strike') + 2),
      ],
      1
    ),
  }).state;
  deepEqual(hiddenMarkers(state), ['_', '_']);
  deepEqual(markedText(state, 'foam-strong'), ['both']);
});

test('keeps escaped and incomplete inline syntax literal and hides valid backslashes', () => {
  const state = markdownState(
    '\\*escaped\\* \\_literal\\_\n\n**open\n\n~~open\n\n`open\n\n`**raw** _raw_ ~~raw~~`\n\nBody'
  );
  deepEqual(markedText(state, 'foam-inline-code'), ['**raw** _raw_ ~~raw~~']);
  deepEqual(markedText(state, 'foam-strong'), []);
  deepEqual(markedText(state, 'foam-emphasis'), []);
  deepEqual(markedText(state, 'foam-strikethrough'), []);
  deepEqual(hiddenMarkers(state), ['\\', '\\', '\\', '\\', '`', '`']);
});

test('styles fenced lines and shows the language badge on the opening fence', () => {
  const doc = '```ts\n  **raw**\n\n\t> literal\n```` \n\nBody';
  const state = markdownState(doc);
  const ranges = renderedRanges(state);
  deepEqual(
    ranges
      .filter(range => range.className === 'foam-code-line')
      .map(range => range.from),
    [1, 2, 3, 4, 5].map(number => state.doc.line(number).from)
  );
  deepEqual(
    ranges
      .filter(range => range.language)
      .map(({ from, language }) => [from, language]),
    [[0, 'ts']]
  );
  deepEqual(markedText(state, 'foam-strong'), []);
  deepEqual(hiddenMarkers(state), ['```', 'ts', '````']);
  equal(
    state.sliceDoc(state.doc.line(2).from, state.doc.line(4).to),
    '  **raw**\n\n\t> literal'
  );
});

test('reveals both code fences when any selection touches the block', () => {
  const doc = '~~~js\ncode\n~~~\n\n*outside*\n\nBody';
  const state = markdownState(doc);
  const selection = EditorSelection.create(
    [
      EditorSelection.cursor(doc.indexOf('code')),
      EditorSelection.cursor(doc.length),
    ],
    1
  );
  const editing = state.update({ selection }).state;
  deepEqual(hiddenMarkers(editing), ['*', '*']);
  deepEqual(markedText(editing, 'foam-delimiter'), ['~~~', 'js', '~~~']);
  equal(
    renderedRanges(editing).some(range => range.language),
    false
  );
  deepEqual(
    hiddenMarkers(
      state.update({
        selection: {
          anchor: doc.indexOf('code'),
          head: doc.indexOf('outside') + 1,
        },
      }).state
    ),
    []
  );
});

test('styles indented code without hiding indentation or parsing code as Markdown', () => {
  const state = markdownState('    **raw**\n    \n\t# literal\n\nBody');
  const codeLines = renderedRanges(state).filter(
    range => range.className === 'foam-code-line'
  );
  deepEqual(
    codeLines.map(({ from }) => state.doc.lineAt(from).text),
    ['    **raw**', '    ', '\t# literal']
  );
  deepEqual(markedText(state, 'foam-strong'), []);
  deepEqual(markedText(state, 'foam-heading-1'), []);
  deepEqual(hiddenMarkers(state), []);
});

test('decorates visible code rows without styling the rest of a long block', () => {
  const state = markdownState(
    '~~~text\n' + 'code\n'.repeat(500) + '~~~\n\nBody'
  );
  const line = state.doc.line(300);
  const ranges = renderedRanges(state, [line]);
  deepEqual(
    ranges.map(({ from, className }) => [from, className]),
    [[line.from, 'foam-code-line']]
  );
});

test('styles nested and continued blockquote lines and reveals markers only on selected lines', () => {
  const doc = '> outer\n> > inner\n> continued\nlazy\n\nBody';
  const state = markdownState(doc);
  const quoteLines = renderedRanges(state).filter(
    range => range.className === 'foam-quote-line'
  );
  deepEqual(
    quoteLines.map(({ from, style }) => [state.doc.lineAt(from).number, style]),
    [
      [1, '--foam-quote-depth: 1'],
      [2, '--foam-quote-depth: 2'],
      [3, '--foam-quote-depth: 2'],
      [4, '--foam-quote-depth: 2'],
    ]
  );
  deepEqual(hiddenMarkers(state), ['>', '>', '>', '>']);
  const line = state.doc.line(2);
  const editing = state.update({
    selection: { anchor: line.to, head: line.from },
  }).state;
  deepEqual(
    renderedRanges(editing)
      .filter(range => !range.className)
      .map(({ from }) => state.doc.lineAt(from).number),
    [1, 3]
  );
});

test('decorates nested list markers and uses a checkbox in place of a task bullet', () => {
  const state = markdownState(
    '- Dash\n  + Plus\n    * Star\n\n7. Seven\n\n   4) Nested\n\n10. Ten\n\n- [x] task\n\nBody'
  );
  deepEqual(markedText(state, 'foam-list-bullet'), ['-', '+', '*']);
  deepEqual(markedText(state, 'foam-list-number'), ['7.', '4)', '10.']);
  const bulletLines = renderedRanges(state).filter(
    range => range.className === 'foam-list-bullet'
  );
  deepEqual(
    bulletLines.map(({ from }) => from - state.doc.lineAt(from).from),
    [0, 2, 4]
  );
  deepEqual(hiddenMarkers(state), ['- [x]']);
});

test('uses source list markers on every line touched by the selection', () => {
  const state = markdownState(
    '- outer\n  + nested\n  * sibling\n\n7. Seven\n8. Eight\n\nBody'
  );
  const editing = state.update({
    selection: { anchor: state.doc.line(2).to, head: state.doc.line(5).from },
  }).state;
  deepEqual(markedText(editing, 'foam-list-bullet'), ['-']);
  deepEqual(markedText(editing, 'foam-list-number'), ['8.']);
});

test('keeps bullets in list text and reveals only the selected marker prefixes', () => {
  const doc = '- outer\n  + \tinner text\n\n* star\n\n9. ordinal\n\nBody';
  const state = markdownState(doc);
  const marker = doc.indexOf('+');
  for (const anchor of [
    marker - 1,
    doc.indexOf('inner'),
    doc.indexOf('text'),
  ]) {
    const editing = state.update({ selection: { anchor } }).state;
    deepEqual(markedText(editing, 'foam-list-bullet'), ['-', '+', '*']);
  }
  for (const anchor of [marker, marker + 1, marker + 2]) {
    const editing = state.update({ selection: { anchor } }).state;
    deepEqual(markedText(editing, 'foam-list-bullet'), ['-', '*']);
    deepEqual(markedText(editing, 'foam-delimiter'), ['+']);
  }
  const star = doc.indexOf('star');
  const editing = state.update({
    selection: EditorSelection.create([
      EditorSelection.cursor(marker + 1),
      EditorSelection.range(star, star + 2),
    ]),
  });
  deepEqual(markedText(editing.state, 'foam-list-bullet'), ['-']);
  deepEqual(markedText(editing.state, 'foam-list-number'), ['9.']);
  equal(editing.docChanged, false);
  equal(editing.newDoc.toString(), doc);
});

test('hides only valid Markdown escape backslashes and reveals an active escape', () => {
  const doc = [String.raw`\* \! \\ \q`, '\\', '', 'Body'].join('\n');
  const state = markdownState(doc);
  const escape = doc.indexOf('!') - 1;
  deepEqual(
    renderedRanges(state)
      .filter(range => !range.className)
      .map(({ from, to }) => [from, to]),
    [
      [0, 1],
      [escape, escape + 1],
      [6, 7],
    ]
  );
  const editing = state.update({
    selection: EditorSelection.create(
      [
        EditorSelection.range(1, 2),
        EditorSelection.cursor(escape + 1),
        EditorSelection.cursor(doc.length),
      ],
      2
    ),
  });
  deepEqual(hiddenMarkers(editing.state), ['\\']);
  equal(editing.docChanged, false);
  equal(editing.newDoc.toString(), doc);
});

test('does not replace backslashes in inline code, fenced code, autolinks or link destinations', () => {
  const doc = [
    '`\\*` <https://example.com/\\*> https://example.com/\\*',
    '[label](https://example.com/\\*)',
    '',
    '~~~text',
    '\\*',
    '~~~',
    '',
    'Body',
  ].join('\n');
  const state = markdownState(doc);
  deepEqual(hiddenMarkers(state), [
    '`',
    '`',
    '[',
    '](https://example.com/\\*)',
    '~~~',
    'text',
    '~~~',
  ]);
  const destination = doc.lastIndexOf('https://');
  const editing = state.update({ selection: { anchor: destination } }).state;
  ok(!hiddenMarkers(editing).some(text => text.includes('\\')));
  equal(editing.doc.toString(), doc);
});

test('sorts and deduplicates decorations for overlapping visible ranges without hiding line breaks', () => {
  const doc =
    '> # ***both***\n>\n> `first\n> second`\n\n> ~~~md\n> **raw**\n> ~~~\n\nBody';
  const state = markdownState(doc);
  const ranges = renderedRanges(state, [
    { from: state.doc.line(2).from, to: doc.length },
    { from: 0, to: doc.length },
    { from: 0, to: state.doc.line(7).to },
  ]);
  deepEqual(ranges, renderedRanges(state));
  const replacements = ranges.filter(range => !range.className);
  ok(replacements.length > 0);
  let previousEnd = 0;
  for (const { from, to } of replacements) {
    ok(from >= previousEnd);
    ok(to <= state.doc.lineAt(from).to);
    previousEnd = to;
  }
  deepEqual(markedText(state, 'foam-inline-code'), ['first\n> second']);
  deepEqual(markedText(state, 'foam-heading-1'), ['***both***']);
  equal(state.doc.toString(), doc);
  equal(state.selection.main.anchor, doc.length);
});

test('renders unchecked, checked and uppercase markers with nested indentation', () => {
  const doc = '- [ ] parent\n  - [x] child\n    1. [X] nested\n\nBody';
  const state = markdownState(doc).update({
    selection: { anchor: doc.indexOf('child') },
  }).state;
  const checked: boolean[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      const checkbox = readTaskCheckbox(state, node.node);
      if (checkbox) {
        checked.push(checkbox.checked);
      }
    },
  });
  deepEqual(checked, [false, true, true]);
  const replacements = renderedRanges(state).filter(range => !range.className);
  deepEqual(
    replacements.map(({ from, text }) => [
      from - state.doc.lineAt(from).from,
      text,
    ]),
    [
      [0, '- [ ]'],
      [2, '- [x]'],
      [4, '1. [X]'],
    ]
  );
  deepEqual(markedText(state, 'foam-list-bullet'), []);
  deepEqual(markedText(state, 'foam-list-number'), []);
});

test('toggles exactly the middle character of each supported task marker', () => {
  for (const [before, after] of [
    [' ', 'x'],
    ['x', ' '],
    ['X', ' '],
  ]) {
    const state = markdownState('  + [' + before + '] Keep **this**\n\nBody');
    const spec = toggleTaskCheckbox(state, 2);
    ok(spec);
    const transaction = state.update(spec);
    const changes: unknown[] = [];
    transaction.changes.iterChanges((from, to, _start, _end, inserted) => {
      changes.push([from, to, inserted.toString()]);
    });
    deepEqual(changes, [[5, 6, after]]);
    equal(
      transaction.newDoc.toString(),
      '  + [' + after + '] Keep **this**\n\nBody'
    );
    equal(isLocalChange(transaction), true);
  }
});

test('requires the current task position and rejects stale, invalid and read-only markers', () => {
  const mode = new Compartment();
  let state = EditorState.create({
    doc: '- [ ] task',
    extensions: [previewMode, mode.of(EditorState.readOnly.of(false))],
  });
  state = state.update({ changes: { from: 0, insert: 'Prefix\n\n' } }).state;
  equal(toggleTaskCheckbox(state, 0), undefined);
  equal(toggleTaskCheckbox(state, 9), undefined);
  ok(toggleTaskCheckbox(state, 8));
  const readOnly = state.update({
    effects: mode.reconfigure(EditorState.readOnly.of(true)),
  }).state;
  equal(toggleTaskCheckbox(readOnly, 8), undefined);
  const invalid = state.update({
    changes: { from: 11, to: 12, insert: '?' },
  }).state;
  equal(toggleTaskCheckbox(invalid, 8), undefined);
});

test('leaves task syntax inside code, escaped text and malformed lists alone', () => {
  const state = markdownState(
    '~~~md\n- [ ] fenced\n~~~\n\n`- [x] code`\n\n- \\[ ] escaped\n- [?] malformed\n- [x]joined\n\nBody'
  );
  deepEqual(hiddenMarkers(state), ['~~~', 'md', '~~~', '`', '`', '\\']);
  for (const line of [2, 7, 8, 9]) {
    equal(toggleTaskCheckbox(state, state.doc.line(line).from), undefined);
  }
});

test('updates checkbox state through Undo, Redo and a remote edit', () => {
  let state = EditorState.create({
    doc: '- [ ] task',
    selection: { anchor: 8 },
    extensions: [previewMode, createEditorHistory().extension],
  });
  const dispatch = (spec: TransactionSpec) => {
    state = state.update(spec).state;
  };
  const commands = {
    get state() {
      return state;
    },
    dispatch,
  };
  const toggle = toggleTaskCheckbox(state, 0);
  ok(toggle);
  dispatch(toggle);
  deepEqual(hiddenMarkers(state), ['- [x]']);
  equal(state.selection.main.head, 8);
  equal(undo(commands), true);
  deepEqual(hiddenMarkers(state), ['- [ ]']);
  equal(redo(commands), true);
  deepEqual(hiddenMarkers(state), ['- [x]']);
  const remote = state.update(
    remoteTransaction(
      ChangeSet.of({ from: 3, to: 4, insert: 'X' }, state.doc.length)
    )
  );
  equal(isLocalChange(remote), false);
  state = remote.state;
  deepEqual(hiddenMarkers(state), ['- [X]']);
  const untoggle = toggleTaskCheckbox(state, 0);
  ok(untoggle);
  dispatch(untoggle);
  deepEqual(hiddenMarkers(state), ['- [ ]']);
});

test('strikes only completed task content, including a continuation and excluding nested tasks', () => {
  const state = markdownState(
    '- [X] Parent **text**\n  continuation\n  - [ ] child\n  - [x] finished child\n\n  Separate paragraph\n\nBody'
  );
  deepEqual(markedText(state, 'foam-task-completed'), [
    'Parent **text**\n  continuation',
    'finished child',
  ]);
});

test('shows source task markers on every task line crossed by a nonempty selection', () => {
  const doc = '- [ ] first\n- [x] second\n- [X] third\n\nBody';
  const initial = markdownState(doc);
  const first = doc.indexOf('first');
  const second = doc.indexOf('second');
  const third = doc.indexOf('third');
  const singleLine = initial.update({
    selection: { anchor: first, head: first + 2 },
  }).state;
  deepEqual(hiddenMarkers(singleLine), ['- [x]', '- [X]']);
  const multipleLines = initial.update({
    selection: EditorSelection.create(
      [
        EditorSelection.range(first, second + 2),
        EditorSelection.range(third, third + 2),
      ],
      1
    ),
  }).state;
  deepEqual(hiddenMarkers(multipleLines), []);
  deepEqual(markedText(multipleLines, 'foam-list-bullet'), []);
  equal(multipleLines.doc.toString(), doc);
});

test('reveals list and task marker syntax at any cursor inside the prefix and keeps widgets in text', () => {
  const state = markdownState('10. [x] first\n- [ ] second\n\nBody');
  for (const anchor of [0, 1, 2, 4, 5, 6]) {
    const editing = state.update({ selection: { anchor } }).state;
    deepEqual(hiddenMarkers(editing), ['- [ ]']);
    deepEqual(markedText(editing, 'foam-list-number'), []);
  }
  const editingText = state.update({
    selection: { anchor: state.doc.toString().indexOf('first') + 1 },
  }).state;
  deepEqual(hiddenMarkers(editingText), ['10. [x]', '- [ ]']);
});

test('sends a checkbox edit through document sync as one local mutation', async () => {
  const snapshot: DocumentSnapshot = {
    text: '- [ ] task',
    uri: 'file:///task.md',
    revision: { documentId: 'task', version: 1 },
    status: { dirty: false, eol: 'LF' },
  };
  let state = markdownState(snapshot.text);
  const next = { ...snapshot.revision, version: 2 };
  const requests: { id: string; changes: TextChange[] }[] = [];
  const sync = createWebviewSync({
    sessionId: 'editor',
    createRequestId: () => 'toggle',
    async apply(id, params) {
      requests.push({ id, changes: params.changes });
      return { revision: next, changed: true };
    },
    async snapshot() {
      throw new Error('Unexpected snapshot');
    },
    async save() {
      throw new Error('Unexpected save');
    },
    getDoc: () => state.doc,
    dispatchRemote: changes => dispatch(remoteTransaction(changes)),
    resetHistory() {},
    setStatus() {},
    saveDraft() {},
  });
  function dispatch(spec: TransactionSpec): void {
    const transaction = state.update(spec);
    state = transaction.state;
    if (isLocalChange(transaction)) {
      sync.localChange(transaction.changes, transaction.newDoc);
    }
  }
  try {
    sync.initialize(snapshot, undefined);
    const toggle = toggleTaskCheckbox(state, 0);
    ok(toggle);
    dispatch(toggle);
    deepEqual(requests, [
      {
        id: 'toggle',
        changes: [
          {
            range: {
              start: { line: 0, character: 3 },
              end: { line: 0, character: 4 },
            },
            text: 'x',
          },
        ],
      },
    ]);
    sync.receivePatch({
      base: snapshot.revision,
      next,
      changes: requests[0].changes,
      origin: { kind: 'editor', sessionId: 'editor', requestId: 'toggle' },
      status: { ...snapshot.status, dirty: true },
    });
    await Promise.resolve();
    equal(state.doc.toString(), '- [x] task');
    equal(requests.length, 1);
  } finally {
    sync.dispose();
  }
});

test('renders Markdown link labels and preserves nested formatting, URLs and autolinks', () => {
  const state = markdownState(
    '[label](https://example.com) [**bold** and `code`](url "title")\n' +
      '<https://example.com/a> https://example.com/b\n\nBody'
  );
  deepEqual(markedText(state, 'foam-link'), [
    'label',
    '**bold** and `code`',
    '<https://example.com/a>',
    'https://example.com/b',
  ]);
  deepEqual(markedText(state, 'foam-strong'), ['bold']);
  deepEqual(markedText(state, 'foam-inline-code'), ['code']);
  deepEqual(hiddenMarkers(state), [
    '[',
    '](https://example.com)',
    '[',
    '**',
    '**',
    '`',
    '`',
    '](url "title")',
  ]);
});

test('renders wikilink targets, heading references and aliases', () => {
  const state = markdownState(
    '[[note]][[note#heading]] [[note|alias]] [[note#heading|other alias]]\n\nBody'
  );
  deepEqual(markedText(state, 'foam-wikilink'), [
    'note',
    'note#heading',
    'alias',
    'other alias',
  ]);
  deepEqual(hiddenMarkers(state), [
    '[[',
    ']]',
    '[[',
    ']]',
    '[[note|',
    ']]',
    '[[note#heading|',
    ']]',
  ]);
});

test('reveals the entire link when a primary or secondary selection hits its syntax', () => {
  const doc = '[**label**](url "title") [[note|alias]] [outside](url)\n\nBody';
  const state = markdownState(doc).update({
    selection: EditorSelection.create(
      [
        EditorSelection.cursor(doc.indexOf('title')),
        EditorSelection.range(doc.indexOf('note'), doc.indexOf('alias') + 1),
      ],
      1
    ),
  }).state;
  deepEqual(hiddenMarkers(state), ['[', '](url)']);
  deepEqual(markedText(state, 'foam-link'), ['outside']);
  deepEqual(markedText(state, 'foam-wikilink'), []);
});

test('keeps escaped, malformed, image, embed, reference and multiline links literal', () => {
  const state = markdownState(
    [
      '\\[label](path) \\[[escaped]] ![[embed]] ![**image**](path)',
      '[**ref**][ref] [**broken**](url "title" [[bad|]] [[[nested]]] [[multi',
      'line]] [spans',
      'lines](path) [label](path',
      ' "title")',
      '',
      '[ref]: path',
      '',
      'Body',
    ].join('\n')
  );
  deepEqual(markedText(state, 'foam-link'), []);
  deepEqual(markedText(state, 'foam-wikilink'), []);
  deepEqual(hiddenMarkers(state), ['\\', '\\']);
});

test('keeps wikilink syntax literal within code and other Markdown link constructs', () => {
  const state = markdownState(
    '[label](<[[target]]>) ![label](<[[image]]>) `[[inline]]`\n\n~~~\n[[fenced]]\n~~~\n\nBody'
  );
  deepEqual(markedText(state, 'foam-wikilink'), []);
  deepEqual(markedText(state, 'foam-link'), ['label']);
  deepEqual(markedText(state, 'foam-inline-code'), ['[[inline]]']);
});

test('deduplicates visible link and task replacements without overlapping or spanning lines', () => {
  const doc =
    '# [**link**](url) [[note|alias]]\n\n  - [x] _done_ [[offscreen]]\n  - [ ] offscreen\n\nBody';
  const state = markdownState(doc);
  const heading = state.doc.line(1);
  const task = state.doc.line(3);
  const visible = [
    { from: heading.from, to: task.from + 14 },
    heading,
    { from: task.from, to: task.from + 14 },
  ];
  const ranges = renderedRanges(state, visible);
  const replacements = ranges.filter(range => !range.className);
  deepEqual(
    replacements.map(range => range.text),
    ['# ', '[', '**', '**', '](url)', '[[note|', ']]', '- [x]', '_', '_']
  );
  let previousEnd = 0;
  for (const { from, to } of replacements) {
    ok(from >= previousEnd);
    ok(to <= state.doc.lineAt(from).to);
    previousEnd = to;
  }
  deepEqual(
    ranges
      .filter(range => range.className === 'foam-wikilink')
      .map(range => range.text),
    ['alias']
  );
  equal(state.doc.toString(), doc);
});

test('renders the language identifier alone and leaves the fence info editable', () => {
  const state = markdownState('~~~typescript metadata\n  code\n~~~\n\nBody');
  deepEqual(
    renderedRanges(state)
      .filter(range => range.language)
      .map(range => range.language),
    ['typescript']
  );
  deepEqual(hiddenMarkers(state), ['~~~', 'typescript metadata', '~~~']);
  equal(
    hiddenMarkers(state.update({ selection: { anchor: 8 } }).state).length,
    0
  );
});

test('mounts the matching parser for all supported fence aliases and ignores case', () => {
  for (const [aliases, start, body, nodeName] of [
    [['javascript', 'JS'], 'const ', 'value = 42;', 'VariableDefinition'],
    [['typescript', 'TS'], 'let value: ', 'string;', 'TypeName'],
    [['JSX'], 'const el = <', 'strong />;', 'JSXIdentifier'],
    [['TSX'], 'const el: ', 'Element = <strong />;', 'TypeName'],
    [['python', 'Py'], 'def ', 'example(): return True', 'VariableName'],
    [['JSON'], '{', '"value": true}', 'PropertyName'],
    [['HTML'], '<', 'strong>text</strong>', 'TagName'],
    [['CSS'], 'a { ', 'color: red; }', 'PropertyName'],
  ] as const) {
    for (const alias of aliases) {
      const opening = `~~~${alias} metadata\n`;
      const state = markdownState(`${opening}${start}${body}\n~~~\n\nBody`);
      equal(
        syntaxTree(state).resolveInner(opening.length + start.length, 1).name,
        nodeName,
        alias
      );
    }
  }
});

test('keeps unknown and unlabeled fences as plain code', () => {
  for (const language of ['unknown', 'constructor', '']) {
    const doc = `~~~${language}\n# raw **text**\n~~~\n\nBody`;
    const state = markdownState(doc);
    equal(
      syntaxTree(state).resolveInner(doc.indexOf('raw'), 1).name,
      'CodeText'
    );
    deepEqual(markedText(state, 'foam-heading-1'), []);
    deepEqual(markedText(state, 'foam-strong'), []);
  }
});

test('decorates Markdown around mixed HTML and JavaScript fences without formatting their contents', () => {
  const code = '<script>const value = "[[note]] **raw** \\*";</script>';
  const doc = `~~~html\n${code}\n~~~\n\n# Heading\n\n**outside**\n\nBody`;
  const state = markdownState(doc);
  equal(
    syntaxTree(state).resolveInner(doc.indexOf('value'), 1).name,
    'VariableDefinition'
  );
  deepEqual(markedText(state, 'foam-heading-1'), ['Heading']);
  deepEqual(markedText(state, 'foam-strong'), ['outside']);
  deepEqual(markedText(state, 'foam-wikilink'), []);
  deepEqual(hiddenMarkers(state), ['~~~', 'html', '~~~', '# ', '**', '**']);
  equal(state.doc.toString(), doc);
});

test('switching Markdown modes and moving the selection never changes the source', () => {
  const mode = new Compartment();
  const doc =
    '- [X] [**label**](url) [[note#heading|alias]]\n\n~~~JS\nconst value = 1;\n~~~\n\nBody';
  const state = EditorState.create({
    doc,
    extensions: mode.of(previewMode),
  });
  const source = state.update({ effects: mode.reconfigure(sourceMode) });
  const preview = source.state.update({
    selection: { anchor: doc.length },
    effects: mode.reconfigure(previewMode),
  });
  deepEqual(markedText(source.state, 'foam-wikilink'), []);
  deepEqual(markedText(preview.state, 'foam-wikilink'), ['alias']);
  for (const transaction of [source, preview]) {
    equal(transaction.docChanged, false);
    equal(isLocalChange(transaction), false);
    equal(transaction.newDoc.toString(), doc);
    equal(
      syntaxTree(transaction.state).resolveInner(doc.indexOf('value'), 1).name,
      'VariableDefinition'
    );
  }
});

test('keeps multiselection and undo history across preview and source reconfiguration', () => {
  const mode = new Compartment();
  const doc = '# Heading\n\n- item';
  let state = EditorState.create({
    doc,
    extensions: [
      mode.of(previewMode),
      createEditorHistory().extension,
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  const selection = EditorSelection.create(
    [EditorSelection.cursor(4), EditorSelection.range(13, 17)],
    1
  );
  const commands = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  commands.dispatch({ changes: { from: doc.length, insert: '!' }, selection });
  for (const extension of [sourceMode, previewMode]) {
    commands.dispatch({ effects: mode.reconfigure(extension) });
    ok(state.selection.eq(selection));
    equal(state.doc.toString(), `${doc}!`);
  }
  ok(undo(commands));
  equal(state.doc.toString(), doc);
  ok(redo(commands));
  equal(state.doc.toString(), `${doc}!`);
});

function probePositions(state: EditorState) {
  const positions: number[] = [];
  const cursor = state.field(blockProbe).iter();
  for (; cursor.value; cursor.next()) {
    equal(cursor.value.spec.block, true);
    positions.push(cursor.from);
  }
  return positions;
}

test('places inline probes adjacent to visible fixture markers without replacing source', () => {
  const doc = `before ${INLINE_PROBE_MARKER} middle ${INLINE_PROBE_MARKER} after`;
  const state = markdownState(doc);
  const decorations = inlineProbeDecorations(state.doc, [
    { from: 0, to: doc.length },
  ]);
  const positions: number[] = [];
  for (const cursor = decorations.iter(); cursor.value; cursor.next()) {
    equal(cursor.from, cursor.to);
    ok(cursor.value.spec.widget instanceof InlineProbeWidget);
    positions.push(cursor.from);
  }
  deepEqual(positions, [
    doc.indexOf(INLINE_PROBE_MARKER) + INLINE_PROBE_MARKER.length,
    doc.lastIndexOf(INLINE_PROBE_MARKER) + INLINE_PROBE_MARKER.length,
  ]);
  equal(state.doc.toString(), doc);
  equal(inlineProbeDecorations(state.doc, [{ from: 0, to: 5 }]).size, 0);
});

test('finds inline probes in separate visible ranges on the same line', () => {
  const doc = `${INLINE_PROBE_MARKER} middle ${INLINE_PROBE_MARKER}`;
  const state = markdownState(doc);
  const positions = [INLINE_PROBE_MARKER.length, doc.length];
  const decorations = inlineProbeDecorations(state.doc, [
    { from: 0, to: positions[0] },
    { from: positions[1] - 1, to: positions[1] },
  ]);
  const actual: number[] = [];
  for (const cursor = decorations.iter(); cursor.value; cursor.next()) {
    actual.push(cursor.from);
  }
  deepEqual(actual, positions);
});

test('places block probes before standalone marker lines and keeps source intact', () => {
  const doc = `Before\n${BLOCK_PROBE_MARKER}\nAfter ${BLOCK_PROBE_MARKER}`;
  const state = markdownState(doc);
  deepEqual(probePositions(state), [state.doc.line(2).from]);
  equal(state.doc.toString(), doc);
});

test('keeps the exact block DecorationSet on selection-only transactions', () => {
  const state = markdownState(`before\n${BLOCK_PROBE_MARKER}\nafter`);
  const decorations = state.field(blockProbe);
  const selected = state.update({ selection: { anchor: 1, head: 4 } });
  strictEqual(selected.state.field(blockProbe), decorations);
  const selectedAgain = selected.state.update({ selection: { anchor: 2 } });
  strictEqual(selectedAgain.state.field(blockProbe), decorations);
});

test('maps block probes through edits and rescans only changed lines', () => {
  let state = markdownState(`Before\n${BLOCK_PROBE_MARKER}\nAfter`);
  state = state.update({ changes: { from: 0, insert: 'Prefix\n' } }).state;
  deepEqual(probePositions(state), [state.doc.line(3).from]);
  const marker = state.doc.line(3);
  state = state.update({
    changes: { from: marker.from, to: marker.to, insert: 'ordinary text' },
  }).state;
  deepEqual(probePositions(state), []);
  state = state.update({
    changes: {
      from: marker.from,
      to: marker.from + 'ordinary text'.length,
      insert: BLOCK_PROBE_MARKER,
    },
  }).state;
  deepEqual(probePositions(state), [state.doc.line(3).from]);
});

test('removes prototype state in Source and restores it in Live without changing history', () => {
  const mode = new Compartment();
  const doc = `${INLINE_PROBE_MARKER}\n${BLOCK_PROBE_MARKER}`;
  let state = EditorState.create({
    doc,
    extensions: [mode.of(previewMode), createEditorHistory().extension],
  });
  ok(state.field(blockProbe, false));
  state = state.update({
    changes: { from: 0, insert: 'x' },
    selection: { anchor: 1 },
  }).state;
  const selection = state.selection;
  state = state.update({ effects: mode.reconfigure(sourceMode) }).state;
  equal(state.field(blockProbe, false), undefined);
  equal(state.doc.toString(), `x${doc}`);
  ok(state.selection.eq(selection));
  state = state.update({ effects: mode.reconfigure(previewMode) }).state;
  deepEqual(probePositions(state), [state.doc.line(2).from]);
  ok(state.selection.eq(selection));
  const commands = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  ok(undo(commands));
  equal(state.doc.toString(), doc);
  ok(redo(commands));
  equal(state.doc.toString(), `x${doc}`);
});

test('equivalent probe widgets can reuse DOM', () => {
  ok(new InlineProbeWidget().eq(new InlineProbeWidget()));
  ok(new BlockProbeWidget().eq(new BlockProbeWidget()));
  equal(new BlockProbeWidget().estimatedHeight, 40);
});
