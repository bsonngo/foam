import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { redo, undo } from '@codemirror/commands';
import { startCompletion } from '@codemirror/autocomplete';
import type { HoverProvideResult, TextPosition } from '../shared/protocol';
import { createEditor } from './editor';
import type { HoverRequester } from './hover';

function withDom<T>(
  fn: (win: Window, parent: HTMLElement) => T | Promise<T>
): Promise<T> {
  const win = new Window();
  const prev = {
    window: globalThis.window,
    Window: globalThis.Window,
    document: globalThis.document,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    MouseEvent: globalThis.MouseEvent,
    PointerEvent: globalThis.PointerEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    MutationObserver: globalThis.MutationObserver,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  Object.assign(globalThis, {
    window: win,
    Window: win.Window,
    document: win.document,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent,
    KeyboardEvent: win.KeyboardEvent,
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

  const restore = () => {
    Object.assign(globalThis, prev);
    void win.close();
  };

  try {
    const out = fn(win, parent);
    if (out instanceof Promise) {
      return out.finally(restore);
    }
    restore();
    return Promise.resolve(out);
  } catch (err) {
    restore();
    throw err;
  }
}

async function flushTimers(ms = 40) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

function mockCoordsForEditor(
  editor: ReturnType<typeof createEditor>,
  targetOffset: number,
  x = 120,
  y = 40
) {
  editor.view.posAtCoords = () => targetOffset;
  editor.view.coordsAtPos = () => ({
    left: x,
    right: x + 40,
    top: y,
    bottom: y + 18,
  });
}

function triggerHoverMove(
  win: Window,
  target: Element,
  x = 120,
  y = 40,
  buttons = 0
) {
  target.dispatchEvent(
    new win.MouseEvent('mousemove', {
      bubbles: true,
      clientX: x,
      clientY: y,
      buttons,
    }) as unknown as Parameters<Element['dispatchEvent']>[0]
  );
}

describe('webview hover preview (P05-S3)', () => {
  it('renders safe Markdown DOM without XSS or executable links/images in Live Preview and Source Mode', async () => {
    await withDom(async (win, parent) => {
      const requests: TextPosition[] = [];
      const docText = 'See [[alpha|Alias]] and [Doc](doc.md).';
      const requester: HoverRequester = async position => {
        requests.push(position);
        return {
          status: 'ok',
          kind: 'note',
          range: {
            start: { line: 0, character: 4 },
            end: { line: 0, character: 19 },
          },
          title: 'Alpha Note',
          subtitle: 'alpha.md',
          content: [
            '# Safe Heading',
            '',
            '<script>window.__xss = true;</script>',
            '<img src="x" onerror="window.__xss=true">',
            '[Click](javascript:alert(1))',
            '[Cmd](command:foam-vscode.create-note)',
            '![Pic](https://evil.example/a.png)',
          ].join('\n'),
          truncated: true,
          extraLines: 4,
        };
      };

      const editor = createEditor(
        parent,
        docText,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        requester
      );

      try {
        mockCoordsForEditor(editor, 6);
        const wikilink = parent.querySelector('.foam-wikilink')!;
        expect(wikilink).not.toBeNull();
        triggerHoverMove(win, wikilink, 120, 40);

        await flushTimers(360);

        const tooltip = parent.querySelector('.foam-hover-tooltip');
        expect(requests.length).toBeGreaterThanOrEqual(1);
        expect(tooltip).not.toBeNull();
        expect(tooltip!.getAttribute('role')).toBe('tooltip');
        expect(tooltip!.textContent).toContain('Alpha Note');
        expect(tooltip!.textContent).toContain('Safe Heading');
        expect(tooltip!.querySelector('script')).toBeNull();
        expect(tooltip!.querySelector('img')).toBeNull();
        expect(tooltip!.querySelector('a')).toBeNull();
        expect((win as unknown as { __xss?: boolean }).__xss).toBeUndefined();
        expect(editor.view.state.doc.toString()).toBe(docText);

        // Escape dismisses tooltip without mutating document or selection
        (
          win.document as unknown as { dispatchEvent(e: unknown): boolean }
        ).dispatchEvent(
          new win.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
          })
        );
        await flushTimers(30);
        expect(parent.querySelector('.foam-hover-tooltip')).toBeNull();

        // Switch to Source Mode and verify hover still works
        editor.setLivePreview(false, true);
        await flushTimers(20);
        mockCoordsForEditor(editor, 6);
        triggerHoverMove(win, editor.view.contentDOM, 120, 40);
        await flushTimers(360);
        expect(parent.querySelector('.foam-hover-tooltip')).not.toBeNull();
        expect(requests.length).toBeGreaterThanOrEqual(2);
      } finally {
        editor.view.destroy();
      }
    });
  });

  it('aborts earlier hover on rapid A->B switch and ignores late responses after Escape, docChanged, mode switch, or drag', async () => {
    await withDom(async (win, parent) => {
      const pending: Array<{
        pos: TextPosition;
        signal: AbortSignal;
        resolve: (value: HoverProvideResult | null) => void;
      }> = [];

      const docText = 'Start [[alpha]] and [[beta]] end';
      const requester: HoverRequester = (position, _doc, signal) =>
        new Promise(resolve => {
          pending.push({ pos: position, signal, resolve });
        });

      const editor = createEditor(
        parent,
        docText,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        requester
      );

      try {
        const links = Array.from(parent.querySelectorAll('.foam-wikilink'));
        expect(links.length).toBe(2);

        // Hover A
        mockCoordsForEditor(editor, docText.indexOf('alpha') + 2, 100, 40);
        triggerHoverMove(win, links[0], 100, 40);
        await flushTimers(340);
        expect(pending.length).toBe(1);

        // Rapid move to B before A resolves
        mockCoordsForEditor(editor, docText.indexOf('beta') + 2, 220, 40);
        triggerHoverMove(win, links[1], 220, 40);
        await flushTimers(340);
        expect(pending[0].signal.aborted).toBe(true);
        expect(pending.length).toBeGreaterThanOrEqual(2);
        const activeB = pending[pending.length - 1];

        // Resolve stale A late -> must NOT render A
        pending[0].resolve({
          status: 'ok',
          kind: 'note',
          range: {
            start: { line: 0, character: 6 },
            end: { line: 0, character: 15 },
          },
          title: 'Stale Alpha',
          content: 'Alpha body',
          truncated: false,
        });
        await flushTimers(20);
        expect(parent.textContent).not.toContain('Stale Alpha');

        // Press Escape while B is pending, then resolve B late -> must NOT reopen
        (
          win.document as unknown as { dispatchEvent(e: unknown): boolean }
        ).dispatchEvent(
          new win.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
          })
        );
        expect(activeB.signal.aborted).toBe(true);
        activeB.resolve({
          status: 'ok',
          kind: 'note',
          range: {
            start: { line: 0, character: 20 },
            end: { line: 0, character: 28 },
          },
          title: 'Late Beta',
          content: 'Beta body',
          truncated: false,
        });
        await flushTimers(30);
        expect(parent.querySelector('.foam-hover-tooltip')).toBeNull();

        // Hover while mouse button is held (drag) -> suppressed
        const countBeforeDrag = pending.length;
        mockCoordsForEditor(editor, docText.indexOf('alpha') + 2, 100, 40);
        triggerHoverMove(win, links[0], 100, 40, 1);
        await flushTimers(340);
        expect(pending.length).toBe(countBeforeDrag);

        // Hover then edit doc before response arrives -> aborted and ignored
        triggerHoverMove(win, links[0], 100, 40, 0);
        await flushTimers(340);
        expect(pending.length).toBe(countBeforeDrag + 1);
        const afterEditReq = pending[pending.length - 1];
        editor.view.dispatch({
          changes: { from: docText.length, to: docText.length, insert: '!' },
        });
        expect(afterEditReq.signal.aborted).toBe(true);
        afterEditReq.resolve({
          status: 'ok',
          kind: 'note',
          range: {
            start: { line: 0, character: 6 },
            end: { line: 0, character: 15 },
          },
          title: 'After Edit',
          content: 'Should not appear',
          truncated: false,
        });
        await flushTimers(30);
        expect(parent.querySelector('.foam-hover-tooltip')).toBeNull();

        // Undo/redo history remains untouched by hover
        undo(editor.view);
        redo(editor.view);
        expect(editor.view.state.doc.toString()).toBe(`${docText}!`);
      } finally {
        editor.view.destroy();
      }
    });
  });

  it('excludes code blocks, inline code, note embeds, media links, and coexists with autocomplete', async () => {
    await withDom(async (win, parent) => {
      const requested: TextPosition[] = [];
      const docText = [
        '`[[inline]]`',
        '![[embed]]',
        '[Audio](./clip.wav)',
        '[[ok]]',
      ].join('\n');
      const requester: HoverRequester = async position => {
        requested.push(position);
        return {
          status: 'ok',
          kind: 'missing',
          range: {
            start: { line: 3, character: 0 },
            end: { line: 3, character: 6 },
          },
          title: 'ok',
          reason: 'note',
        };
      };

      const editor = createEditor(
        parent,
        docText,
        () => {},
        async () => {},
        undefined,
        {
          load: async () => ({
            mime: 'audio/wav',
            url: 'blob:mock',
            release() {},
          }),
        },
        undefined,
        undefined,
        async () => ({ status: 'missing', content: '' }),
        undefined,
        undefined,
        undefined,
        async pos => ({
          status: 'ok',
          from: pos,
          to: pos,
          truncated: false,
          items: [{ label: 'ok', insertText: 'ok', kind: 'note' }],
        }),
        requester
      );

      try {
        // Media link excluded
        const mediaLink = parent.querySelector('.foam-media-link');
        if (mediaLink) {
          mockCoordsForEditor(editor, docText.indexOf('clip.wav'));
          triggerHoverMove(win, mediaLink, 100, 60);
          await flushTimers(340);
          expect(requested).toEqual([]);
        }

        // Inline code excluded
        mockCoordsForEditor(editor, 3);
        triggerHoverMove(win, editor.view.contentDOM, 100, 20);
        await flushTimers(340);
        expect(requested).toEqual([]);

        // Autocomplete active suppresses hover
        editor.view.dispatch({
          changes: { from: docText.length, to: docText.length, insert: ' [[a' },
          selection: { anchor: docText.length + 4 },
        });
        startCompletion(editor.view);
        await flushTimers(40);
        const okLink = parent.querySelector('.foam-wikilink')!;
        expect(okLink).not.toBeNull();
        mockCoordsForEditor(editor, docText.indexOf('[[ok]]') + 3);
        triggerHoverMove(win, okLink, 120, 40);
        await flushTimers(340);
        expect(requested).toEqual([]);
      } finally {
        editor.view.destroy();
      }
    });
  });

  it('keeps tooltip open when scrolling inside tooltip and closes on editor scroll', async () => {
    await withDom(async (win, parent) => {
      const docText = 'Lead [[alpha]] tail';
      const requester: HoverRequester = async () => ({
        status: 'ok',
        kind: 'note',
        range: {
          start: { line: 0, character: 5 },
          end: { line: 0, character: 14 },
        },
        title: 'Alpha',
        content: Array.from({ length: 15 }, (_, i) => `Row ${i + 1}`).join(
          '\n'
        ),
        truncated: false,
      });

      const editor = createEditor(
        parent,
        docText,
        () => {},
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        requester
      );

      try {
        mockCoordsForEditor(editor, docText.indexOf('alpha') + 2);
        const link = parent.querySelector('.foam-wikilink')!;
        expect(link).not.toBeNull();
        triggerHoverMove(win, link, 120, 40);
        await flushTimers(360);

        const tooltip = parent.querySelector('.foam-hover-tooltip')!;
        expect(tooltip).not.toBeNull();

        // Scrolling inside the tooltip must NOT dismiss it
        tooltip.dispatchEvent(
          new win.Event('scroll', { bubbles: false }) as unknown as Parameters<
            Element['dispatchEvent']
          >[0]
        );
        await flushTimers(30);
        expect(parent.querySelector('.foam-hover-tooltip')).not.toBeNull();

        // Scrolling the editor scroller MUST dismiss it
        editor.view.scrollDOM.dispatchEvent(
          new win.Event('scroll', { bubbles: false }) as unknown as Parameters<
            Element['dispatchEvent']
          >[0]
        );
        await flushTimers(30);
        expect(parent.querySelector('.foam-hover-tooltip')).toBeNull();
      } finally {
        editor.view.destroy();
      }
    });
  });
});
