import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import katex from 'katex';
import { expect, test, vi } from 'vitest';
import { sourceMode } from '../editor';
import { previewDecorations } from './decorations';
import {
  MAX_MATH_EXPRESSION_LENGTH,
  MathWidget,
  mathSyntax,
  mathSourceState,
  renderKatexInto,
  showMathSource,
} from './math';
import { blockMath } from './math-blocks';

function parseMathNodes(doc: string): Array<{ name: string; text: string }> {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: [mathSyntax] })],
  });
  const nodes: Array<{ name: string; text: string }> = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'InlineMath' || ref.name === 'DisplayMath') {
        nodes.push({
          name: ref.name,
          text: state.sliceDoc(ref.from, ref.to),
        });
      }
    },
  });
  return nodes;
}

function getInlineWidgets(
  doc: string,
  selection?: { anchor: number; head?: number }
): Array<{ from: number; to: number; widget: MathWidget }> {
  const state = EditorState.create({
    doc,
    selection,
    extensions: [markdown({ extensions: [mathSyntax] }), blockMath],
  });
  const decos = previewDecorations(state, [{ from: 0, to: state.doc.length }]);
  const result: Array<{ from: number; to: number; widget: MathWidget }> = [];
  decos.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.widget instanceof MathWidget) {
      result.push({ from, to, widget: value.spec.widget });
    }
  });
  return result;
}

function getBlockWidgets(
  doc: string,
  selection?: { anchor: number; head?: number }
): Array<{ from: number; to: number; widget: MathWidget }> {
  const state = EditorState.create({
    doc,
    selection,
    extensions: [markdown({ extensions: [mathSyntax] }), blockMath],
  });
  const result: Array<{ from: number; to: number; widget: MathWidget }> = [];
  state
    .field(blockMath)
    .decorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.widget instanceof MathWidget) {
        result.push({ from, to, widget: value.spec.widget });
      }
    });
  return result;
}

test('parses inline math and single-line display math', () => {
  expect(parseMathNodes('Value $x^2$ and $$y = mx + b$$.')).toEqual([
    { name: 'InlineMath', text: '$x^2$' },
    { name: 'DisplayMath', text: '$$y = mx + b$$' },
  ]);
});

test('handles escaped dollar signs and unclosed delimiters', () => {
  expect(
    parseMathNodes(String.raw`Price \$5 and $x + \$1$ and $unclosed`)
  ).toEqual([{ name: 'InlineMath', text: String.raw`$x + \$1$` }]);
  expect(parseMathNodes('$$\nunclosed block\n')).toEqual([]);
  expect(getBlockWidgets('$$\nunclosed block\n')).toEqual([]);
});

test('does not parse currency-like text or whitespace boundary cases as math', () => {
  expect(parseMathNodes('$5 and $10')).toEqual([]);
  expect(parseMathNodes('$5,$10')).toEqual([]);
  expect(parseMathNodes('$ x$ and $x $ and $$   $$')).toEqual([]);
});

test('isolates math inside InlineCode and FencedCode', () => {
  const doc = 'Inline `$x^2$`\n\n```md\n$y^2$\n$$\nz^2\n$$\n```\n\nReal $a$';
  expect(parseMathNodes(doc)).toEqual([{ name: 'InlineMath', text: '$a$' }]);
  expect(getBlockWidgets(doc)).toEqual([]);
});

test('renders multiline display math blocks and reveals on selection intersection', () => {
  const doc = 'Before\n$$\na^2 + b^2 = c^2\n$$\nAfter';
  const hidden = getBlockWidgets(doc, { anchor: 0 });
  expect(hidden).toHaveLength(1);
  expect(hidden[0].widget.displayMode).toBe(true);
  expect(hidden[0].widget.latex).toBe('a^2 + b^2 = c^2');

  const revealed = getBlockWidgets(doc, { anchor: 12, head: 15 });
  expect(revealed).toEqual([]);
});

test('reveals every multiline math block intersected by a selection and restores them', () => {
  const doc = '$$\na\n$$\ntext\n$$\nb\n$$';
  const firstFrom = doc.indexOf('$$');
  const secondFrom = doc.lastIndexOf('$$');
  const selected = getBlockWidgets(doc, {
    anchor: secondFrom - 1,
    head: firstFrom + 2,
  });
  expect(selected).toHaveLength(0);
  expect(getBlockWidgets(doc, { anchor: 0 })).toHaveLength(2);
});

test('multiline math boundary contact does not hide a block widget', () => {
  const doc = 'before\n$$\na\n$$\nafter';
  const from = doc.indexOf('$$');
  const to = doc.indexOf('$$', from + 2) + 2;
  expect(getBlockWidgets(doc, { anchor: 0, head: from })).toHaveLength(1);
  expect(getBlockWidgets(doc, { anchor: to, head: doc.length })).toHaveLength(
    1
  );
});

test('reveals inline and single-line display math on selection intersection', () => {
  const doc = 'Text $x^2$ and $$y^2$$ end';
  expect(getInlineWidgets(doc, { anchor: 0 })).toHaveLength(2);
  const revealedFirst = getInlineWidgets(doc, { anchor: 6 });
  expect(revealedFirst).toHaveLength(1);
  expect(revealedFirst[0].widget.latex).toBe('y^2');
});

test('reveals every inline formula intersected by forward and reverse selections', () => {
  const doc = '$a$ text $b$ text $c$';
  const first = doc.indexOf('$a$');
  const second = doc.indexOf('$b$');
  const third = doc.indexOf('$c$');
  const forward = getInlineWidgets(doc, {
    anchor: first - 1,
    head: second + 2,
  });
  expect(forward.map(widget => widget.widget.latex)).toEqual(['c']);
  const reverse = getInlineWidgets(doc, {
    anchor: second + 2,
    head: first - 1,
  });
  expect(reverse.map(widget => widget.widget.latex)).toEqual(['c']);
  expect(third).toBeGreaterThan(second);
});

test('does not reveal a formula when selection only touches its boundary', () => {
  const doc = 'x $a$ y';
  const from = doc.indexOf('$a$');
  const to = from + 3;
  expect(getInlineWidgets(doc, { anchor: 0, head: from })).toHaveLength(1);
  expect(getInlineWidgets(doc, { anchor: to, head: doc.length })).toHaveLength(
    1
  );
});

test('restores inline math widgets when selection leaves the formula range', () => {
  const doc = 'x $a$ y $b$ z';
  const first = doc.indexOf('$a$');
  const second = doc.indexOf('$b$');
  expect(getInlineWidgets(doc, { anchor: first + 1 })).toHaveLength(1);
  expect(getInlineWidgets(doc, { anchor: second + 1 })).toHaveLength(1);
  expect(getInlineWidgets(doc, { anchor: 0 })).toHaveLength(2);
});

test('Source Mode does not initialize math syntax or blockMath field', () => {
  const state = EditorState.create({
    doc: '$x^2$\n\n$$\ny^2\n$$',
    extensions: sourceMode,
  });
  expect(state.field(blockMath, false)).toBeUndefined();
  expect(state.field(mathSourceState, false)).toBeUndefined();
  const nodes: string[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'InlineMath' || ref.name === 'DisplayMath') {
        nodes.push(ref.name);
      }
    },
  });
  expect(nodes).toEqual([]);
});

test('renderKatexInto enforces trust:false, limits, max length, and safe fallback', () => {
  const makeContainer = () => {
    const classes = new Set<string>();
    return {
      classList: {
        add: (name: string) => classes.add(name),
        has: (name: string) => classes.has(name),
      },
      textContent: '',
      title: '',
    };
  };

  const spy = vi.spyOn(katex, 'render').mockImplementation(() => {});
  const okContainer = makeContainer();
  renderKatexInto(okContainer as unknown as HTMLElement, 'x^2', false);
  expect(spy).toHaveBeenCalledWith('x^2', okContainer, {
    displayMode: false,
    output: 'htmlAndMathml',
    trust: false,
    throwOnError: false,
    maxSize: 10,
    maxExpand: 100,
  });

  spy.mockImplementationOnce(() => {
    throw new Error('Unexpected KaTeX crash');
  });
  const errContainer = makeContainer();
  renderKatexInto(errContainer as unknown as HTMLElement, '\\bad', true);
  expect(errContainer.classList.has('foam-math-error')).toBe(true);
  expect(errContainer.textContent).toBe('\\bad');
  expect(errContainer.title).toBe('Unexpected KaTeX crash');

  const longLatex = 'x'.repeat(MAX_MATH_EXPRESSION_LENGTH + 1);
  const longContainer = makeContainer();
  renderKatexInto(longContainer as unknown as HTMLElement, longLatex, false);
  expect(longContainer.classList.has('foam-math-error')).toBe(true);
  expect(longContainer.textContent).toBe(longLatex);
  spy.mockRestore();
});

test('MathWidget.eq compares latex and displayMode', () => {
  const a = new MathWidget('x^2', false);
  const b = new MathWidget('x^2', false);
  const c = new MathWidget('x^2', true);
  const d = new MathWidget('x^2', true, 2, 7);
  const e = new MathWidget('x^2', true, 2, 7);
  const f = new MathWidget('x^2', true, 3, 8);
  expect(a.eq(b)).toBe(true);
  expect(a.eq(c)).toBe(false);
  expect(d.eq(e)).toBe(true);
  expect(d.eq(f)).toBe(false);
});

test('display math source reveal keeps the rendered widget below editable source', () => {
  const doc = '$$x^2$$';
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: [mathSyntax] }),
      mathSourceState,
      blockMath,
    ],
  });
  const shown = state.update({
    effects: showMathSource.of({ from: 0, to: doc.length }),
    selection: { anchor: 2 },
  }).state;
  const widgets = getInlineWidgetsFromState(shown);
  expect(shown.sliceDoc()).toBe(doc);
  // CodeMirror rejects block decorations provided by a ViewPlugin.
  expect(widgets).toHaveLength(0);
  expect(shown.field(blockMath).decorations.size).toBe(1);
});

test('places a revealed single-line display widget after its line break', () => {
  const doc = '$$x^2$$\nMarkdown below';
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: [mathSyntax] }),
      mathSourceState,
      blockMath,
    ],
  });
  const shown = state.update({
    effects: showMathSource.of({ from: 0, to: 7 }),
    selection: { anchor: 2 },
  }).state;
  const widgets: number[] = [];
  shown
    .field(blockMath)
    .decorations.between(0, shown.doc.length, (from, to) => {
      if (from === to) widgets.push(from);
    });

  expect(widgets).toEqual([8]);
});

test('keeps adjacent display blocks valid when only the first source is revealed', () => {
  const doc = '$$\na\n$$\n$$\nb\n$$';
  const firstTo = doc.indexOf('$$', 2) + 2;
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: [mathSyntax] }),
      mathSourceState,
      blockMath,
    ],
  });

  const shown = state.update({
    effects: showMathSource.of({ from: 0, to: firstTo }),
    selection: { anchor: 3 },
  }).state;
  const widgets: number[] = [];
  shown
    .field(blockMath)
    .decorations.between(0, shown.doc.length, (from, to, value) => {
      if (from === to && value.spec.widget instanceof MathWidget) {
        widgets.push(from);
      }
    });

  expect(widgets).toEqual([firstTo + 1]);
  expect(shown.field(blockMath).decorations.size).toBe(2);
});

test('display math source reveal clears when selection leaves the expression', () => {
  const doc = '$$x^2$$ outside';
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: [mathSyntax] }),
      mathSourceState,
      blockMath,
    ],
  });
  const shown = state.update({
    effects: showMathSource.of({ from: 0, to: 7 }),
    selection: { anchor: 2 },
  }).state;
  const restored = shown.update({ selection: { anchor: doc.length } }).state;
  expect(restored.field(mathSourceState)).toEqual([]);
  expect(getInlineWidgetsFromState(restored)).toHaveLength(1);
});

test('multiline display source reveal keeps one block widget after an edit', () => {
  const doc = 'before\n$$\nx^2\n$$\nafter';
  const from = doc.indexOf('$$');
  const to = doc.lastIndexOf('$$') + 2;
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: [mathSyntax] }),
      mathSourceState,
      blockMath,
    ],
  });
  const shown = state.update({
    effects: showMathSource.of({ from, to }),
    selection: { anchor: from + 3 },
  }).state;
  expect(shown.field(blockMath).decorations.size).toBe(1);
  const edited = shown.update({
    changes: { from: from + 3, insert: 'y' },
    selection: { anchor: from + 4 },
  }).state;
  expect(edited.sliceDoc()).toContain('yx^2');
  expect(edited.field(blockMath).decorations.size).toBe(1);
});

function getInlineWidgetsFromState(
  state: EditorState
): Array<{ from: number; to: number; widget: MathWidget }> {
  const decos = previewDecorations(state, [{ from: 0, to: state.doc.length }]);
  const result: Array<{ from: number; to: number; widget: MathWidget }> = [];
  decos.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.widget instanceof MathWidget) {
      result.push({ from, to, widget: value.spec.widget });
    }
  });
  return result;
}
