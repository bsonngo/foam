import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import type { TextPosition } from '../../shared/protocol';
import { createEditor } from '../editor';

function withDom<T>(fn: (win: Window, parent: HTMLElement) => T): T {
  const win = new Window();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevMouseEvent = globalThis.MouseEvent;
  const prevMutationObserver = globalThis.MutationObserver;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevRequestAnimationFrame = globalThis.requestAnimationFrame;
  const prevCancelAnimationFrame = globalThis.cancelAnimationFrame;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    MouseEvent: win.MouseEvent,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });

  const parent = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.append(
    parent as unknown as Parameters<typeof win.document.body.append>[0]
  );
  try {
    return fn(win, parent);
  } finally {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      Element: prevElement,
      HTMLElement: prevHTMLElement,
      Node: prevNode,
      MouseEvent: prevMouseEvent,
      MutationObserver: prevMutationObserver,
      getComputedStyle: prevGetComputedStyle,
      requestAnimationFrame: prevRequestAnimationFrame,
      cancelAnimationFrame: prevCancelAnimationFrame,
    });
    void win.close();
  }
}

function mockPosAtCoords(
  view: ReturnType<typeof createEditor>['view'],
  pos: number
) {
  const original = view.posAtCoords.bind(view);
  view.posAtCoords = () => pos;
  return () => {
    view.posAtCoords = original;
  };
}

function dispatchPointerClick(
  win: Window,
  target: Element,
  options: {
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    startX?: number;
    endX?: number;
    detail?: number;
    onMouseDown?: () => void;
    omitClick?: boolean;
  } = {}
) {
  const startX = options.startX ?? 10;
  const endX = options.endX ?? startX;
  const detail = options.detail ?? 1;
  target.dispatchEvent(
    new win.MouseEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: startX,
      clientY: 10,
      ctrlKey: options.ctrlKey,
      metaKey: options.metaKey,
      shiftKey: options.shiftKey,
      altKey: options.altKey,
    }) as unknown as Event
  );
  options.onMouseDown?.();
  const upTarget = target.isConnected
    ? target
    : (win.document.body as unknown as Element);
  upTarget.dispatchEvent(
    new win.MouseEvent('pointerup', {
      bubbles: true,
      button: 0,
      clientX: endX,
      clientY: 10,
      ctrlKey: options.ctrlKey,
      metaKey: options.metaKey,
      shiftKey: options.shiftKey,
      altKey: options.altKey,
    }) as unknown as Event
  );
  upTarget.dispatchEvent(
    new win.MouseEvent('mouseup', {
      bubbles: true,
      button: 0,
      detail,
      clientX: endX,
      clientY: 10,
      ctrlKey: options.ctrlKey,
      metaKey: options.metaKey,
      shiftKey: options.shiftKey,
      altKey: options.altKey,
    }) as unknown as Event
  );
  if (!options.omitClick && target.isConnected) {
    target.dispatchEvent(
      new win.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        detail,
        clientX: endX,
        clientY: 10,
        ctrlKey: options.ctrlKey,
        metaKey: options.metaKey,
        shiftKey: options.shiftKey,
        altKey: options.altKey,
      }) as unknown as Event
    );
  }
}

describe('link navigation webview interaction (P05-S1a)', () => {
  it('navigates on ordinary single-click and Ctrl/Cmd+Click in Live Preview for wikilinks, aliases, and Markdown links', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'See [[target|Custom Alias]] and [Label](folder/note.md).';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const aliasEl = parent.querySelector('.foam-wikilink')!;
      const aliasOffset = doc.indexOf('Custom');
      const restore1 = mockPosAtCoords(editor.view, aliasOffset);
      // Ordinary single-click (no Ctrl) navigates immediately in Live Preview
      dispatchPointerClick(win, aliasEl, {});
      restore1();

      // Ordinary single-click on Markdown link navigates immediately
      const mdLinkEl = parent.querySelector('.foam-link')!;
      const mdOffset = doc.indexOf('Label');
      const restore2 = mockPosAtCoords(editor.view, mdOffset);
      dispatchPointerClick(win, mdLinkEl, {});
      restore2();

      // Ctrl+Click and Cmd+Click also continue to navigate
      const restore3 = mockPosAtCoords(editor.view, aliasOffset);
      dispatchPointerClick(win, aliasEl, { ctrlKey: true });
      dispatchPointerClick(win, aliasEl, { metaKey: true });
      restore3();

      expect(opened).toEqual([
        { line: 0, character: aliasOffset },
        { line: 0, character: mdOffset },
        { line: 0, character: aliasOffset },
        { line: 0, character: aliasOffset },
      ]);

      editor.view.destroy();
    });
  });

  it('prevents syntax reveal flicker on ordinary single-click in Live Preview, while Alt+Click reveals syntax without navigating', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'See [[target|Alias]] here.';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const aliasEl = parent.querySelector('.foam-wikilink')!;
      const aliasOffset = doc.indexOf('Alias');
      editor.view.posAtCoords = () => aliasOffset;

      // Ordinary single-click prevents mousedown selection flicker and navigates once
      aliasEl.dispatchEvent(
        new win.MouseEvent('pointerdown', {
          bubbles: true,
          button: 0,
          clientX: 10,
          clientY: 10,
        }) as unknown as Event
      );
      const mouseDown = new win.MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        detail: 1,
        clientX: 10,
        clientY: 10,
      });
      aliasEl.dispatchEvent(mouseDown as unknown as Event);
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(editor.view.state.selection.main.head).toBe(0);
      expect(aliasEl.isConnected).toBe(true);

      aliasEl.dispatchEvent(
        new win.MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 10,
          clientY: 10,
        }) as unknown as Event
      );
      expect(opened).toEqual([{ line: 0, character: aliasOffset }]);

      // Double-click (detail: 2) does not produce duplicate navigation
      dispatchPointerClick(win, aliasEl, { detail: 2 });
      expect(opened).toEqual([{ line: 0, character: aliasOffset }]);

      // Alt+Click does NOT navigate and lets CodeMirror reveal editable source syntax
      dispatchPointerClick(win, aliasEl, {
        altKey: true,
        onMouseDown: () => {
          editor.view.dispatch({ selection: { anchor: aliasOffset } });
        },
      });
      expect(aliasEl.isConnected).toBe(false);
      expect(opened).toEqual([{ line: 0, character: aliasOffset }]);

      editor.view.destroy();
    });
  });

  it('selects text and does not navigate on ordinary drag or Ctrl+drag starting on a rendered link', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'See [[target]] and trailing text.';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const linkEl = parent.querySelector('.foam-wikilink')!;
      const startOffset = doc.indexOf('target');
      const endOffset = doc.indexOf('trailing');
      let pos = startOffset;
      editor.view.posAtCoords = () => pos;

      // Ordinary drag starting on link
      linkEl.dispatchEvent(
        new win.MouseEvent('pointerdown', {
          bubbles: true,
          button: 0,
          clientX: 10,
          clientY: 10,
        }) as unknown as Event
      );
      pos = endOffset;
      linkEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          buttons: 1,
          clientX: 40,
          clientY: 10,
        }) as unknown as Event
      );
      linkEl.dispatchEvent(
        new win.MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 40,
          clientY: 10,
        }) as unknown as Event
      );

      expect(opened).toEqual([]);
      expect(editor.view.state.selection.main.anchor).toBe(startOffset);
      expect(editor.view.state.selection.main.head).toBe(endOffset);

      // Ctrl+drag also does not navigate
      pos = startOffset;
      dispatchPointerClick(win, parent.querySelector('.cm-line')!, {
        ctrlKey: true,
        startX: 10,
        endX: 40,
      });
      expect(opened).toEqual([]);
      expect(editor.view.state.doc.toString()).toBe(doc);

      editor.view.destroy();
    });
  });

  it('does not navigate on link-like text inside inline code or fenced code blocks', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'Inline `[[inline-code]]`\n\n```md\n[[fenced-code]]\n```';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const lineEl = parent.querySelector('.cm-line')!;
      const restore1 = mockPosAtCoords(editor.view, doc.indexOf('inline-code'));
      dispatchPointerClick(win, lineEl, {});
      dispatchPointerClick(win, lineEl, { ctrlKey: true });
      restore1();

      const restore2 = mockPosAtCoords(editor.view, doc.indexOf('fenced-code'));
      dispatchPointerClick(win, lineEl, {});
      dispatchPointerClick(win, lineEl, { ctrlKey: true });
      restore2();

      expect(opened).toEqual([]);

      editor.view.destroy();
    });
  });

  it('requires Ctrl/Cmd+Click in Source Mode and ignores ordinary click', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'Source [[target]] and [Label](note.md).';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      editor.setLivePreview(false, true);
      const lineEl = parent.querySelector('.cm-line')!;

      const wikiOffset = doc.indexOf('target');
      const restore1 = mockPosAtCoords(editor.view, wikiOffset);
      // Ordinary click in Source Mode MUST NOT navigate
      dispatchPointerClick(win, lineEl, {});
      // Ctrl+Click in Source Mode navigates
      dispatchPointerClick(win, lineEl, { ctrlKey: true });
      restore1();

      const mdOffset = doc.indexOf('Label');
      const restore2 = mockPosAtCoords(editor.view, mdOffset);
      dispatchPointerClick(win, lineEl, {});
      dispatchPointerClick(win, lineEl, { ctrlKey: true });
      restore2();

      expect(opened).toEqual([
        { line: 0, character: wikiOffset },
        { line: 0, character: mdOffset },
      ]);

      editor.view.destroy();
    });
  });

  it('shows pointer cursor on ordinary hover in Live Preview, modifier-only hover in Source Mode, and cleans up on blur/destroy', () => {
    withDom((win, parent) => {
      const doc = 'Plain [[target|Alias]] [Label](note.md) `[[code]]`';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => {}
      );

      const content = editor.view.contentDOM;
      const aliasEl = parent.querySelector('.foam-wikilink')!;
      const mdLinkEl = parent.querySelector('.foam-link')!;
      const lineEl = parent.querySelector('.cm-line')!;
      let currentPos = doc.indexOf('Alias');
      editor.view.posAtCoords = () => currentPos;

      // Live Preview: ordinary hover on wikilink shows pointer cursor without Ctrl
      aliasEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 10,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(true);

      // Holding Alt in Live Preview restores text cursor (edit mode)
      win.dispatchEvent(
        new win.KeyboardEvent('keydown', { key: 'Alt', altKey: true })
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);
      win.dispatchEvent(
        new win.KeyboardEvent('keyup', { key: 'Alt', altKey: false })
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(true);

      // Live Preview: ordinary hover on Markdown link shows pointer cursor
      currentPos = doc.indexOf('Label');
      mdLinkEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 20,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(true);

      // Inline code never shows pointer cursor
      currentPos = doc.indexOf('code');
      lineEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 30,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);

      // Source Mode: ordinary hover does NOT show pointer cursor; Ctrl+hover DOES
      editor.setLivePreview(false, true);
      currentPos = doc.indexOf('Alias');
      const sourceLine = parent.querySelector('.cm-line')!;
      sourceLine.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 10,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);

      win.dispatchEvent(
        new win.KeyboardEvent('keydown', { key: 'Control', ctrlKey: true })
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(true);

      // Blur and destroy clean up class
      win.dispatchEvent(new win.Event('blur'));
      expect(content.classList.contains('foam-link-navigable')).toBe(false);

      editor.view.destroy();
      expect(content.classList.contains('foam-link-navigable')).toBe(false);
    });
  });

  it('does not activate hover cursor or navigation in trailing empty space or outside rendered link rects', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc = 'Before [[target|Alias]] after';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const content = editor.view.contentDOM;
      const lineEl = parent.querySelector('.cm-line')!;
      const aliasEl = parent.querySelector('.foam-wikilink')!;
      const linkEnd = doc.indexOf(']]') + 2;
      const aliasOffset = doc.indexOf('Alias');

      // Simulate CodeMirror snapping posAtCoords to linkEnd when clicking/hovering
      // empty trailing space on .cm-line
      editor.view.posAtCoords = () => linkEnd;
      lineEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 350,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);

      dispatchPointerClick(win, lineEl, { startX: 350, endX: 350 });
      expect(opened).toEqual([]);

      // Simulate wrapped link with two distinct visual rects; point outside both rects must not match
      const rectList = [
        { left: 10, right: 60, top: 5, bottom: 20, width: 50, height: 15 },
        { left: 0, right: 40, top: 22, bottom: 37, width: 40, height: 15 },
      ] as unknown as DOMRectList;
      aliasEl.getClientRects = () => rectList;
      editor.view.posAtCoords = () => aliasOffset;

      // Point in empty space to the right of wrapped line 2 (x: 120, y: 30)
      aliasEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 120,
          clientY: 30,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);
      dispatchPointerClick(win, aliasEl, { startX: 120, endX: 120 });
      expect(opened).toEqual([]);

      // Point strictly inside rect 1 (x: 30, y: 10) succeeds
      aliasEl.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 30,
          clientY: 10,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(true);
      dispatchPointerClick(win, aliasEl, { startX: 30, endX: 30 });
      expect(opened).toEqual([{ line: 0, character: aliasOffset }]);

      // Source Mode: posAtCoords returning null in trailing space must not navigate
      editor.setLivePreview(false, true);
      const sourceLine = parent.querySelector('.cm-line')!;
      editor.view.posAtCoords = (() =>
        null) as unknown as typeof editor.view.posAtCoords;
      sourceLine.dispatchEvent(
        new win.MouseEvent('pointermove', {
          bubbles: true,
          clientX: 350,
          clientY: 10,
          ctrlKey: true,
        }) as unknown as Event
      );
      expect(content.classList.contains('foam-link-navigable')).toBe(false);
      dispatchPointerClick(win, sourceLine, {
        ctrlKey: true,
        startX: 350,
        endX: 350,
      });
      expect(opened).toEqual([{ line: 0, character: aliasOffset }]);

      editor.view.destroy();
    });
  });
});

describe('editor reveal and fragment link interaction (P05-S1b-A)', () => {
  it('applies per-line transient section highlight without exposing raw syntax, mutating doc, or moving selection, and clears on edit/selection', () => {
    withDom((_win, parent) => {
      let localChanges = 0;
      const doc = [
        '# Top',
        '',
        '## Target Heading',
        '',
        'Paragraph line.',
        '- List item',
        '',
        '### Nested Sub',
        '',
        'Nested body.',
        '',
        '## Next Sibling',
        '',
        'Sibling body.',
      ].join('\n');
      const editor = createEditor(
        parent,
        doc,
        () => {
          localChanges++;
        },
        async () => {}
      );

      // Reveal full section (lines 2..11, exclusive of line 11 '## Next Sibling')
      const revealed = editor.revealRange({
        start: { line: 2, character: 0 },
        end: { line: 11, character: 0 },
      });

      expect(revealed).toBe(true);
      expect(localChanges).toBe(0);
      expect(editor.view.state.doc.toString()).toBe(doc);
      // Selection stays at 0 so raw '## Target Heading' syntax is NOT exposed
      expect(editor.view.state.selection.main.anchor).toBe(0);

      const highlightedTexts = Array.from(
        parent.querySelectorAll('.foam-reveal-highlight')
      ).map(el => el.textContent);
      expect(highlightedTexts.length).toBeGreaterThanOrEqual(5);
      const joined = highlightedTexts.join('\n');
      expect(joined).toContain('Target Heading');
      expect(joined).toContain('Paragraph line.');
      expect(joined).toContain('List item');
      expect(joined).toContain('Nested Sub');
      expect(joined).toContain('Nested body.');
      // Raw heading markers must NOT be exposed and sibling must NOT be highlighted
      expect(joined).not.toContain('Next Sibling');
      expect(joined).not.toContain('Sibling body.');
      // Blank lines must NOT be highlighted
      expect(highlightedTexts.every(t => (t ?? '').trim().length > 0)).toBe(
        true
      );

      // Subsequent user selection clears the transient highlight
      editor.view.dispatch({ selection: { anchor: 1 } });
      expect(parent.querySelectorAll('.foam-reveal-highlight').length).toBe(0);
      expect(localChanges).toBe(0);

      // Re-reveal then edit clears highlight
      editor.revealRange({
        start: { line: 2, character: 0 },
        end: { line: 11, character: 0 },
      });
      expect(
        parent.querySelectorAll('.foam-reveal-highlight').length
      ).toBeGreaterThan(0);
      editor.view.dispatch({ changes: { from: 0, to: 0, insert: ' ' } });
      expect(parent.querySelectorAll('.foam-reveal-highlight').length).toBe(0);

      editor.view.destroy();
    });
  });

  it('skips reveal while drag-selection is active', () => {
    withDom((win, parent) => {
      const doc = '# Top\n\n## Target Heading\n\nBody';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {}
      );

      const pointerDown = new win.MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      });
      Object.assign(pointerDown, {
        isPrimary: true,
        pointerType: 'mouse',
        pointerId: 1,
      });
      editor.view.contentDOM.dispatchEvent(pointerDown as unknown as Event);

      const pointerMove = new win.MouseEvent('pointermove', {
        bubbles: true,
        buttons: 1,
        clientX: 40,
        clientY: 20,
      });
      Object.assign(pointerMove, {
        isPrimary: true,
        pointerType: 'mouse',
        pointerId: 1,
      });
      win.document.dispatchEvent(pointerMove);

      const revealed = editor.revealRange({
        start: { line: 2, character: 0 },
        end: { line: 2, character: 17 },
      });

      expect(revealed).toBe(false);
      expect(editor.view.state.selection.main.anchor).toBe(0);

      const pointerUp = new win.MouseEvent('pointerup', {
        bubbles: true,
        button: 0,
      });
      Object.assign(pointerUp, {
        isPrimary: true,
        pointerType: 'mouse',
        pointerId: 1,
      });
      win.document.dispatchEvent(pointerUp);

      editor.view.destroy();
    });
  });

  it('navigates heading and block fragment links on single-click in Live Preview and Ctrl+Click in Source Mode', () => {
    withDom((win, parent) => {
      const opened: TextPosition[] = [];
      const doc =
        'See [[target#Heading]] [[#Local]] [[target#^blk1]] [Sec](target.md#heading)';
      const editor = createEditor(
        parent,
        doc,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        position => opened.push(position)
      );

      const wikilinks = Array.from(parent.querySelectorAll('.foam-wikilink'));
      expect(wikilinks.length).toBe(3);

      const offsets = [
        doc.indexOf('target#Heading'),
        doc.indexOf('#Local'),
        doc.indexOf('target#^blk1'),
      ];
      wikilinks.forEach((el, i) => {
        const restore = mockPosAtCoords(editor.view, offsets[i]);
        dispatchPointerClick(win, el, {});
        restore();
      });

      const mdLink = parent.querySelector('.foam-link')!;
      const mdOffset = doc.indexOf('Sec');
      const restoreMd = mockPosAtCoords(editor.view, mdOffset);
      dispatchPointerClick(win, mdLink, {});
      restoreMd();

      // Source Mode Ctrl+Click on [[target#^blk1]]
      editor.setLivePreview(false, true);
      const sourceLine = parent.querySelector('.cm-line')!;
      const restoreSource = mockPosAtCoords(editor.view, offsets[2]);
      dispatchPointerClick(win, sourceLine, { ctrlKey: true });
      restoreSource();

      expect(opened).toEqual([
        { line: 0, character: offsets[0] },
        { line: 0, character: offsets[1] },
        { line: 0, character: offsets[2] },
        { line: 0, character: mdOffset },
        { line: 0, character: offsets[2] },
      ]);

      editor.view.destroy();
    });
  });
});
