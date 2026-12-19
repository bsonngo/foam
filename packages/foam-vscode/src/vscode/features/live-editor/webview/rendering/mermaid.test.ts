import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import { sourceMode } from '../editor';
import {
  formatMermaidError,
  isSafeSvgFragmentUrl,
  MAX_MERMAID_SOURCE_LENGTH,
  MermaidWidget,
  mermaidSelectionIntersects,
  mermaidSourceState,
  readMermaidBlock,
  sanitizeSvgCss,
  sanitizeSvgElement,
  sanitizeMermaidSvg,
  showMermaidSource,
} from './mermaid';
import { blockMermaid, scanMermaidBlocks } from './mermaid-blocks';
import type { MermaidRenderer } from './mermaid';

function createPreviewState(
  doc: string,
  selection?: { anchor: number; head?: number }
) {
  return EditorState.create({
    doc,
    selection,
    extensions: [markdown(), mermaidSourceState, blockMermaid],
  });
}

function getMermaidBlockWidgets(
  doc: string,
  selection?: { anchor: number; head?: number }
): Array<{ from: number; to: number; block: boolean; widget: MermaidWidget }> {
  const state = createPreviewState(doc, selection);
  const decos = state.field(blockMermaid).decorations;
  const result: Array<{
    from: number;
    to: number;
    block: boolean;
    widget: MermaidWidget;
  }> = [];
  decos.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.widget instanceof MermaidWidget) {
      result.push({
        from,
        to,
        block: Boolean(value.spec.block),
        widget: value.spec.widget,
      });
    }
  });
  return result;
}

describe('Mermaid fenced-code detection', () => {
  test('detects closed mermaid fenced code blocks (flowchart and sequence)', () => {
    const doc = [
      '```mermaid',
      'flowchart TD',
      '  A --> B',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      '  Alice->>Bob: Hi',
      '```',
    ].join('\n');
    const state = createPreviewState(doc);
    const blocks = scanMermaidBlocks(state);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].code).toBe('flowchart TD\n  A --> B');
    expect(blocks[1].code).toBe('sequenceDiagram\n  Alice->>Bob: Hi');
  });

  test('ignores unclosed mermaid fences, empty mermaid fences, inline code, and non-mermaid fences', () => {
    const doc = [
      'Inline ` ```mermaid A-->B``` ` here.',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '```mermaid',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
    ].join('\n');
    const state = createPreviewState(doc);
    expect(scanMermaidBlocks(state)).toEqual([]);
  });

  test('readMermaidBlock requires FencedCode with mermaid info and closing mark', () => {
    const doc = '```mermaid\ngraph TD\nA-->B\n```';
    const state = createPreviewState(doc);
    let found = 0;
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name === 'FencedCode') {
          const block = readMermaidBlock(state, ref.node);
          if (block) found++;
        }
      },
    });
    expect(found).toBe(1);
  });
});

describe('Mermaid block decorations and selection', () => {
  test('replaces a diagram after its document position shifts so Show Syntax uses the new range', () => {
    const renderer = vi.fn(async () => ({ svg: '<svg />' }));
    const before = new MermaidWidget('flowchart TD\nA-->B', 10, 40, renderer);
    const after = new MermaidWidget('flowchart TD\nA-->B', 25, 55, renderer);

    expect(before.eq(after)).toBe(false);
  });

  test('replaces stale SVG after Mermaid source changes without a selection update', async () => {
    const window = new Window();
    vi.stubGlobal('DOMParser', window.DOMParser);
    const renderer = vi.fn<MermaidRenderer>(async (_id, code) => ({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>${
        code.split('\n')[1]
      }</text></svg>`,
    }));
    const oldWidget = new MermaidWidget(
      'flowchart TD\nFinish',
      0,
      32,
      renderer
    );
    const editedWidget = new MermaidWidget(
      'flowchart TD\ncomplete',
      0,
      34,
      renderer,
      true
    );
    const view = {
      dom: { ownerDocument: window.document },
      contentDOM: { contains: () => true },
      requestMeasure: () => {},
    };
    const dom = oldWidget.toDOM(view as never);
    window.document.body.append(dom as never);
    await Promise.resolve();
    expect(dom.querySelector('text')?.textContent).toBe('Finish');

    expect(editedWidget.updateDOM(dom)).toBe(false);
    oldWidget.destroy(dom);
    dom.remove();
    const editedDom = editedWidget.toDOM(view as never);
    window.document.body.append(editedDom as never);
    await new Promise(resolve => setTimeout(resolve, 190));
    expect(editedDom.querySelector('text')?.textContent).toBe('complete');
    expect(editedDom.textContent).not.toContain('Finish');
    editedWidget.destroy(editedDom);
    window.happyDOM.abort();
    vi.unstubAllGlobals();
  });

  test('keeps identical diagrams distinct when their source differs', () => {
    const renderer = vi.fn(async () => ({ svg: '<svg />' }));
    const first = new MermaidWidget('flowchart TD\nA-->B', 10, 40, renderer);
    const second = new MermaidWidget('flowchart TD\nA-->C', 50, 80, renderer);

    expect(first.eq(second)).toBe(false);
  });

  test('keeps same-source diagrams distinct during widget reconciliation', () => {
    const doc = [
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
      '',
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
    ].join('\n');
    const widgets = getMermaidBlockWidgets(doc, { anchor: 0 });

    expect(widgets).toHaveLength(2);
    expect(widgets[0].widget.code).toBe(widgets[1].widget.code);
    expect(widgets[0].widget.eq(widgets[1].widget)).toBe(false);
  });

  test('preserves each diagram identity through edits before and between repeated diagrams', () => {
    const doc = [
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      'A->>B: hi',
      '```',
      '',
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
    ].join('\n');
    let state = createPreviewState(doc, { anchor: 0 });
    const getWidgets = () => {
      const widgets: MermaidWidget[] = [];
      state
        .field(blockMermaid)
        .decorations.between(0, state.doc.length, (_from, _to, decoration) => {
          if (decoration.spec.widget instanceof MermaidWidget) {
            widgets.push(decoration.spec.widget);
          }
        });
      return widgets;
    };
    const before = getWidgets();
    expect(before).toHaveLength(3);
    expect(before[0].eq(before[2])).toBe(false);

    state = state.update({ changes: { from: 0, insert: 'Heading\n\n' } }).state;
    const afterPrefixEdit = getWidgets();
    expect(afterPrefixEdit).toHaveLength(3);
    expect(afterPrefixEdit[0].identity).toBe(before[0].identity);
    expect(afterPrefixEdit[1].identity).toBe(before[1].identity);
    expect(afterPrefixEdit[2].identity).toBe(before[2].identity);
    expect(afterPrefixEdit[2].eq(before[2])).toBe(false);

    const middleStart = state.doc.toString().indexOf('```mermaid', 20);
    state = state.update({
      changes: { from: middleStart, insert: 'Note\n\n' },
    }).state;
    const afterMiddleEdit = getWidgets();
    expect(afterMiddleEdit.map(widget => widget.identity)).toEqual(
      before.map(widget => widget.identity)
    );
  });

  test('Show Syntax click dispatches the clicked diagram range after position mapping', () => {
    const window = new Window();
    const doc = [
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      'A->>B: hi',
      '```',
      '',
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
    ].join('\n');
    let state = createPreviewState(doc, { anchor: 0 });
    const getWidgets = () => {
      const widgets: MermaidWidget[] = [];
      state
        .field(blockMermaid)
        .decorations.between(0, state.doc.length, (_from, _to, decoration) => {
          if (decoration.spec.widget instanceof MermaidWidget) {
            widgets.push(decoration.spec.widget);
          }
        });
      return widgets;
    };
    const widgets = getWidgets();
    const effects: Array<{ from: number; to: number }> = [];
    const view = {
      dom: { ownerDocument: window.document },
      contentDOM: { contains: () => true },
      get state() {
        return state;
      },
      dispatch: (spec: {
        effects: { value: { from: number; to: number } };
      }) => {
        effects.push(spec.effects.value);
      },
      focus: () => {},
      requestMeasure: () => {},
    };
    const dom = widgets[2].toDOM(view as never);
    window.document.body.append(dom as never);
    const inserted = 'Intro\n\n';
    state = state.update({ changes: { from: 0, insert: inserted } }).state;
    const movedWidgets = getWidgets();
    expect(movedWidgets[2].eq(widgets[2])).toBe(false);
    expect(movedWidgets[2].updateDOM(dom)).toBe(false);
    widgets[2].destroy(dom);
    const movedDom = movedWidgets[2].toDOM(view as never);
    window.document.body.append(movedDom as never);
    movedDom.querySelector('button')?.dispatchEvent(
      new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      }) as never
    );
    expect(effects).toEqual([
      {
        from: movedWidgets[2].sourceFrom,
        to: movedWidgets[2].sourceTo,
      },
    ]);
    movedWidgets[2].destroy(movedDom);
    window.happyDOM.abort();
  });

  test('debounces edited diagrams and rerenders when the VS Code theme changes', async () => {
    vi.useFakeTimers();
    const window = new Window();
    vi.stubGlobal('DOMParser', window.DOMParser);
    const renderer = vi.fn<MermaidRenderer>(async () => ({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" />',
    }));
    const doc = window.document;
    const view = {
      dom: { ownerDocument: doc },
      contentDOM: { contains: () => true },
      state: EditorState.create({
        doc: '```mermaid\nflowchart TD\nA-->B\n```',
      }),
      dispatch: vi.fn(),
      focus: vi.fn(),
      requestMeasure: vi.fn(),
    };
    const widget = new MermaidWidget(
      'flowchart TD\nA-->B',
      0,
      32,
      renderer,
      true
    );
    const dom = widget.toDOM(view as never);
    doc.body.append(dom as never);

    expect(renderer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(175);
    expect(renderer).toHaveBeenCalledTimes(1);
    expect(renderer.mock.calls[0][2]).toBe(false);

    doc.body.className = 'vscode-high-contrast';
    await vi.waitFor(() => expect(renderer).toHaveBeenCalledTimes(2));
    expect(renderer.mock.calls[1][2]).toBe(true);

    doc.body.className = 'vscode-high-contrast-light';
    await vi.waitFor(() => expect(renderer).toHaveBeenCalledTimes(3));
    expect(renderer.mock.calls[2][2]).toBe(false);

    widget.destroy(dom);
    doc.body.className = 'vscode-dark';
    await Promise.resolve();
    expect(renderer).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('replaces closed mermaid block with block widget when selection is outside', () => {
    const doc = 'Before\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\nAfter';
    const widgets = getMermaidBlockWidgets(doc, { anchor: 0 });
    expect(widgets).toHaveLength(1);
    expect(widgets[0].block).toBe(true);
    expect(widgets[0].from).toBe(doc.indexOf('```mermaid'));
    expect(widgets[0].to).toBe(doc.lastIndexOf('```') + 3);
  });

  test('reveals raw source when selection is strictly inside or intersects block', () => {
    const doc = 'Before\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\nAfter';
    const inside = doc.indexOf('A --> B');
    expect(getMermaidBlockWidgets(doc, { anchor: inside })).toEqual([]);

    // Forward and reverse drag selection intersecting the block
    const blockStart = doc.indexOf('```mermaid');
    const blockEnd = doc.lastIndexOf('```') + 3;
    expect(getMermaidBlockWidgets(doc, { anchor: 0, head: inside })).toEqual(
      []
    );
    expect(
      getMermaidBlockWidgets(doc, { anchor: doc.length, head: inside })
    ).toEqual([]);

    // Empty cursor at exact boundary does not reveal source
    expect(
      mermaidSelectionIntersects(
        createPreviewState(doc, { anchor: blockStart }),
        {
          from: blockStart,
          to: blockEnd,
        }
      )
    ).toBe(false);
  });

  test('keeps diagram widget below source when opened via showMermaidSource', () => {
    const doc = 'Before\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\nAfter';
    const blockStart = doc.indexOf('```mermaid');
    const blockEnd = doc.lastIndexOf('```') + 3;
    let state = createPreviewState(doc, { anchor: 0 });
    state = state.update({
      effects: showMermaidSource.of({ from: blockStart, to: blockEnd }),
      selection: { anchor: doc.indexOf('flowchart') },
    }).state;

    const decos = state.field(blockMermaid).decorations;
    const widgets: Array<{ from: number; to: number; block: boolean }> = [];
    decos.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.widget instanceof MermaidWidget) {
        widgets.push({ from, to, block: Boolean(value.spec.block) });
      }
    });
    expect(widgets).toEqual([{ from: blockEnd, to: blockEnd, block: true }]);

    // Editing source updates widget code while source remains open
    const insertPos = doc.indexOf('A --> B') + 'A --> '.length;
    state = state.update({
      changes: { from: insertPos, to: insertPos + 1, insert: 'C' },
    }).state;
    const updatedWidgets: MermaidWidget[] = [];
    state
      .field(blockMermaid)
      .decorations.between(0, state.doc.length, (_f, _t, v) => {
        if (v.spec.widget instanceof MermaidWidget) {
          updatedWidgets.push(v.spec.widget);
        }
      });
    expect(updatedWidgets).toHaveLength(1);
    expect(updatedWidgets[0].code).toContain('A --> C');
  });

  test('isolates Source Mode from mermaid decorations', () => {
    const doc = '```mermaid\nflowchart TD\n  A --> B\n```\n';
    const state = EditorState.create({ doc, extensions: [sourceMode] });
    expect(state.field(blockMermaid, false)).toBeUndefined();
    expect(state.field(mermaidSourceState, false)).toBeUndefined();
  });
});

describe('Mermaid security and SVG sanitization', () => {
  test('isolates identical diagrams with unique IDs and CSS scopes', () => {
    const window = new Window();
    vi.stubGlobal('DOMParser', window.DOMParser);
    const svg = [
      '<svg id="diagram" xmlns="http://www.w3.org/2000/svg">',
      '<style>',
      '#diagram .node, .node:hover { fill: red; }',
      ':root .node { stroke: blue; }',
      'body { color: red; }',
      '@keyframes dash { from { opacity: 0; } to { opacity: 1; } }',
      '.node { animation: dash 1s; }',
      '</style>',
      '<style>@media screen { .node { opacity: 0; } }</style>',
      '<defs>',
      '<linearGradient id="gradient"><stop offset="0" /></linearGradient>',
      '<clipPath id="clip"><rect width="10" height="10" /></clipPath>',
      '<marker id="marker"><path d="M0 0" /></marker>',
      '</defs>',
      '<path class="node" fill="url(#gradient)" clip-path="url(#clip)" marker-end="url(#marker)" />',
      '</svg>',
    ].join('');
    const document = window.document as unknown as Document;

    const first = sanitizeMermaidSvg(svg, document);
    const second = sanitizeMermaidSvg(svg, document);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    const firstClass = first?.getAttribute('class') ?? '';
    const secondClass = second?.getAttribute('class') ?? '';
    expect(firstClass).not.toBe(secondClass);

    const firstIds = Array.from(first?.querySelectorAll('[id]') ?? []).map(
      element => element.id
    );
    const secondIds = Array.from(second?.querySelectorAll('[id]') ?? []).map(
      element => element.id
    );
    expect(firstIds).not.toEqual(expect.arrayContaining(secondIds));

    for (const diagram of [first, second]) {
      const rootClass = diagram?.getAttribute('class') ?? '';
      const styles = Array.from(diagram?.querySelectorAll('style') ?? []);
      const style = styles[0]?.textContent ?? '';
      const scopeClass = rootClass.split(' ').pop();
      expect(style).toContain(`.${scopeClass}`);
      expect(style).toContain(`@keyframes ${scopeClass}-dash`);
      expect(style).not.toContain('@keyframes dash');
      expect(style).not.toMatch(/(^|[{}])\s*(?:html|body)\s*\{/i);
      expect(styles[1]?.textContent).toBe('');
      const path = diagram?.querySelector('path.node');
      expect(path?.getAttribute('fill')).toMatch(/^url\(#foam-mermaid-svg-/);
      expect(path?.getAttribute('clip-path')).toMatch(
        /^url\(#foam-mermaid-svg-/
      );
      expect(path?.getAttribute('marker-end')).toMatch(
        /^url\(#foam-mermaid-svg-/
      );
    }

    vi.unstubAllGlobals();
  });

  test('sanitizes real SVG DOM namespaces, URLs, and CSS scope', () => {
    const window = new Window();
    vi.stubGlobal('DOMParser', window.DOMParser);
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
      '<style>@import url(https://evil.test/x);</style>',
      '<style>body { background: url(https://evil.test/x); } .node { fill: url(#safe); }</style>',
      '<defs><linearGradient id="safe" /></defs>',
      '<use xlink:href="#safe" />',
      '<use href="https://evil.test/x" />',
      '<script>alert(1)</script><foreignObject><div>bad</div></foreignObject>',
      '<path xmlns:evil="urn:evil" evil:href="https://evil.test/x" xml:base="https://evil.test/" fill="url(https://evil.test/x)" />',
      '</svg>',
    ].join('');

    const document = window.document as unknown as Document;
    const sanitized = sanitizeMermaidSvg(svg, document);

    expect(sanitized).not.toBeNull();
    expect(sanitized?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    const safeId = sanitized
      ?.querySelector('linearGradient')
      ?.getAttribute('id');
    expect(sanitized?.querySelector('use')?.getAttribute('xlink:href')).toBe(
      '#' + safeId
    );
    expect(sanitized?.querySelectorAll('use')).toHaveLength(2);
    expect(sanitized?.querySelectorAll('use')[1].hasAttribute('href')).toBe(
      false
    );
    expect(sanitized?.querySelector('script')).toBeNull();
    expect(sanitized?.querySelector('foreignObject')).toBeNull();
    const path = sanitized?.querySelector('path');
    expect(path?.hasAttribute('evil:href')).toBe(false);
    expect(path?.hasAttribute('xml:base')).toBe(false);
    expect(path?.getAttribute('fill')).toBe('none');
    const style = Array.from(sanitized?.querySelectorAll('style') ?? [])
      .map(element => element.textContent ?? '')
      .join('\\n');
    expect(style).toContain('.foam-mermaid-svg');
    expect(style).not.toMatch(/(^|[{}])\\s*body\\s*\\{/i);
    expect(style).not.toContain('https://evil.test');
    expect(sanitizeSvgCss('.node { fill: url(https://evil.test/x);')).toBe('');

    expect(
      sanitizeMermaidSvg(
        '<svg xmlns="http://www.w3.org/1999/xhtml"><p /></svg>',
        document
      )
    ).toBeNull();
    vi.unstubAllGlobals();
  });

  test('formats long parser errors without exposing an excessive expectation list', () => {
    const error = new Error(
      [
        'Parse error on line 2:',
        '   A --> -->',
        '----------^',
        "Expecting 'NODE_STRING', 'TEXT', 'TAGEND', 'PIPE', 'SUBROUTINEEND', got 'LINK'",
      ].join('\n')
    );

    expect(formatMermaidError(error)).toBe(
      [
        'Invalid Mermaid',
        '',
        'Parse error on line 2:',
        '   A --> -->',
        '----------^',
        "Expecting 'NODE_STRING', 'TEXT', 'TAGEND', 'PIPE', …, got 'LINK'",
      ].join('\n')
    );
  });

  test('keeps a short parser error meaningful', () => {
    expect(
      formatMermaidError(
        new Error(
          "Parse error on line 2:\nA --> -->\n----------^\nExpecting 'NODE_STRING', got 'LINK'"
        )
      )
    ).toContain("Expecting 'NODE_STRING', got 'LINK'");
  });

  test('uses a concise generic message for malformed parser input', () => {
    expect(formatMermaidError({ message: ['not', 'an', 'error'] })).toBe(
      'Invalid Mermaid\n\nEdit the Mermaid source to fix this diagram.'
    );
  });

  test('keeps a multiline parser snippet and its line number', () => {
    const formatted = formatMermaidError(
      new Error(
        'Parse error on line 12:\n...long source line\n       ^\nUnexpected end of input'
      )
    );
    expect(formatted).toContain('Parse error on line 12:');
    expect(formatted).toContain('...long source line');
    expect(formatted).toContain('Unexpected end of input');
  });

  test('uses the source line when parser metadata omits a snippet', () => {
    expect(
      formatMermaidError(
        new Error('Parse error on line 2:'),
        'flowchart TD\nA --> -->'
      )
    ).toContain('A --> -->');
  });

  test('isSafeSvgFragmentUrl allows only same-document fragment IDs', () => {
    expect(isSafeSvgFragmentUrl('#arrowhead')).toBe(true);
    expect(isSafeSvgFragmentUrl(' #node_1-a ')).toBe(true);
    expect(isSafeSvgFragmentUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeSvgFragmentUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeSvgFragmentUrl('https://example.com/evil.svg')).toBe(false);
    expect(isSafeSvgFragmentUrl('//evil.com/x')).toBe(false);
    expect(isSafeSvgFragmentUrl('')).toBe(false);
  });

  test('sanitizeSvgCss strips @import, expression(), and non-fragment url()', () => {
    expect(
      sanitizeSvgCss('.node { fill: #fff; marker-end: url(#arrow); }')
    ).toContain('url(#arrow)');
    expect(
      sanitizeSvgCss('@import url("https://evil.com/a.css"); .a { fill: red; }')
    ).not.toContain('@import');
    expect(
      sanitizeSvgCss('.a { background: url(https://evil.com/track.png); }')
    ).not.toContain('https://evil.com');
    expect(sanitizeSvgCss('.a { width: expression(alert(1)); }')).not.toContain(
      'expression('
    );
  });

  test('sanitizeSvgElement removes disallowed elements, event handlers, and unsafe URLs', () => {
    interface MockAttr {
      name: string;
      value: string;
    }
    interface MockEl {
      tagName: string;
      attributes: MockAttr[];
      children: MockEl[];
      parent?: MockEl;
      textContent: string;
      removeAttribute(name: string): void;
      setAttribute(name: string, value: string): void;
      remove(): void;
    }
    const makeEl = (
      tagName: string,
      attrs: Record<string, string> = {},
      children: MockEl[] = [],
      textContent = ''
    ): MockEl => {
      const el: MockEl = {
        tagName,
        attributes: Object.entries(attrs).map(([name, value]) => ({
          name,
          value,
        })),
        children,
        textContent,
        removeAttribute(name: string) {
          this.attributes = this.attributes.filter(a => a.name !== name);
        },
        setAttribute(name: string, value: string) {
          const existing = this.attributes.find(a => a.name === name);
          if (existing) existing.value = value;
          else this.attributes.push({ name, value });
        },
        remove() {
          if (this.parent) {
            this.parent.children = this.parent.children.filter(c => c !== this);
          }
        },
      };
      for (const child of children) {
        child.parent = el;
      }
      return el;
    };

    const script = makeEl('script', {}, [], 'alert(1)');
    const foreign = makeEl('foreignObject', {});
    const extImage = makeEl('image', { href: 'https://evil.com/x.png' });
    const safePath = makeEl('path', {
      d: 'M0 0 L10 10',
      onclick: 'alert(1)',
      'marker-end': 'url(#arrow)',
      href: 'javascript:alert(1)',
    });
    const svg = makeEl('svg', { onload: 'alert(1)' }, [
      script,
      foreign,
      extImage,
      safePath,
    ]);

    sanitizeSvgElement(svg as unknown as Element);

    expect(svg.attributes.map(a => a.name)).not.toContain('onload');
    expect(svg.children).toEqual([safePath]);
    expect(safePath.attributes.map(a => a.name)).not.toContain('onclick');
    expect(safePath.attributes.map(a => a.name)).not.toContain('href');
    expect(safePath.attributes.find(a => a.name === 'marker-end')?.value).toBe(
      'url(#arrow)'
    );
  });

  test('enforces MAX_MERMAID_SOURCE_LENGTH constant', () => {
    expect(MAX_MERMAID_SOURCE_LENGTH).toBeGreaterThanOrEqual(4096);
  });

  test('cancels stale async render results on destroy and renders error fallback safely', async () => {
    let resolveRender!: (value: { svg: string }) => void;
    const pendingRender = new Promise<{ svg: string }>(resolve => {
      resolveRender = resolve;
    });
    const makeDomNode = (tagName: string) => {
      const classes = new Set<string>();
      const node: Record<string, unknown> = {
        tagName,
        className: '',
        textContent: '',
        isConnected: true,
        children: [] as unknown[],
        classList: {
          add: (...c: string[]) => c.forEach(x => classes.add(x)),
          remove: (...c: string[]) => c.forEach(x => classes.delete(x)),
          contains: (c: string) => classes.has(c),
        },
        append: (...items: unknown[]) => {
          (node.children as unknown[]).push(...items);
        },
        replaceChildren: (...items: unknown[]) => {
          node.children = [...items];
        },
        addEventListener: () => {},
        setAttribute: () => {},
      };
      return node;
    };
    const fakeDoc = {
      body: { classList: { contains: () => false } },
      createElement: (tag: string) => makeDomNode(tag),
    };
    const fakeView = {
      dom: { ownerDocument: fakeDoc },
      contentDOM: { contains: () => true },
      requestMeasure: () => {
        measureRequests++;
      },
    };

    let measureRequests = 0;

    let renderSignal: AbortSignal | undefined;
    const widget = new MermaidWidget(
      'flowchart TD\nA-->B',
      0,
      20,
      (_id, _code, _dark, signal) => {
        renderSignal = signal;
        return pendingRender;
      }
    );
    const dom = widget.toDOM(fakeView as never);
    widget.destroy(dom);
    expect(renderSignal?.aborted).toBe(true);
    resolveRender({ svg: '<svg><g/></svg>' });
    await Promise.resolve();
    const diagram = dom.children[0].children[0];
    expect(diagram.textContent).toBe('Rendering diagram...');

    const failingWidget = new MermaidWidget('bad', 0, 10, async () => {
      throw new Error('<img src=x onerror=alert(1)>');
    });
    const failDom = failingWidget.toDOM(fakeView as never);
    await new Promise(resolve => setTimeout(resolve, 0));
    const failDiagram = failDom.children[0].children[0];
    expect(failDiagram.classList.contains('foam-mermaid-error')).toBe(true);
    expect(failDiagram.textContent).toBe(
      'Invalid Mermaid\n\n<img src=x onerror=alert(1)>'
    );
    expect(failDiagram.children).toHaveLength(0);
    expect(measureRequests).toBe(1);
  });
});
