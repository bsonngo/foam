import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { redo, undo } from '@codemirror/commands';
import type { Text } from '@codemirror/state';
import type { CompletionProvideResult, TextPosition } from '../shared/protocol';
import { createEditor } from './editor';
import type { CompletionRequester } from './completion';

function withDom<T>(
  fn: (win: Window, parent: HTMLElement) => T | Promise<T>
): Promise<T> {
  const win = new Window();
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    MouseEvent: globalThis.MouseEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    MutationObserver: globalThis.MutationObserver,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    MouseEvent: win.MouseEvent,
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

function typeInEditor(editor: ReturnType<typeof createEditor>, text: string) {
  const pos = editor.view.state.selection.main.head;
  editor.view.dispatch({
    changes: { from: pos, to: pos, insert: text },
    selection: { anchor: pos + text.length },
    userEvent: 'input.type',
  });
}

describe('webview wikilink completion (P05-S2a)', () => {
  it('triggers on [[, inserts note/alias with ]], supports undo/redo, and does not trigger link navigation', async () => {
    await withDom(async (win, parent) => {
      const requests: Array<{ position: TextPosition; signal: AbortSignal }> =
        [];
      const localChanges: number[] = [];
      const openedLinks: TextPosition[] = [];

      const requester: CompletionRequester = async (position, _doc, signal) => {
        requests.push({ position, signal });
        return {
          status: 'ok',
          from: { line: position.line, character: 2 },
          to: position,
          truncated: false,
          items: [
            {
              label: 'p05-s2a-alpha',
              insertText: 'p05-s2a-alpha',
              kind: 'note',
              detail: 'p05-s2a-alpha.md',
            },
            {
              label: 'Custom Alias',
              insertText: 'p05-s2a-beta|Custom Alias',
              kind: 'alias',
              detail: 'Alias of p05-s2a-beta.md',
            },
          ],
        };
      };

      const editor = createEditor(
        parent,
        '',
        () => localChanges.push(1),
        async () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        pos => openedLinks.push(pos),
        requester
      );
      editor.setEditable(true);

      typeInEditor(editor, '[[');

      await vi.waitFor(() => {
        expect(requests.length).toBeGreaterThanOrEqual(1);
        expect(parent.querySelector('.cm-tooltip-autocomplete')).not.toBeNull();
      });
      expect(requests[0].position).toEqual({ line: 0, character: 2 });

      // Click alias option — must insert and NOT call openLink
      const options = Array.from(
        parent.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete li')
      );
      expect(options.length).toBe(2);
      const aliasOption = options.find(el =>
        el.textContent?.includes('Custom Alias')
      )!;
      expect(aliasOption).toBeDefined();
      aliasOption.dispatchEvent(
        new win.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
        }) as unknown as Event
      );
      aliasOption.dispatchEvent(
        new win.MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
        }) as unknown as Event
      );

      expect(editor.view.state.doc.toString()).toBe(
        '[[p05-s2a-beta|Custom Alias]]'
      );
      expect(editor.view.state.selection.main.head).toBe(
        '[[p05-s2a-beta|Custom Alias]]'.length
      );
      expect(openedLinks).toEqual([]);
      expect(localChanges.length).toBeGreaterThanOrEqual(2);

      // Single undo restores '[['; redo restores '[[p05-s2a-beta|Custom Alias]]'
      undo(editor.view);
      expect(editor.view.state.doc.toString()).toBe('[[');
      redo(editor.view);
      expect(editor.view.state.doc.toString()).toBe(
        '[[p05-s2a-beta|Custom Alias]]'
      );

      // Source Mode keeps completion working when ]] already exists
      editor.setLivePreview(false, true);
      editor.view.dispatch({
        changes: { from: 0, to: editor.view.state.doc.length, insert: '[[]]' },
        selection: { anchor: 2 },
      });
      typeInEditor(editor, 'p05');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')
        ).not.toBeNull();
      });
      const sourceOpt = parent.querySelector<HTMLElement>(
        '.cm-tooltip-autocomplete li'
      )!;
      sourceOpt.dispatchEvent(
        new win.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
        }) as unknown as Event
      );
      expect(editor.view.state.doc.toString()).toBe('[[p05-s2a-alpha]]');
      expect(editor.view.state.selection.main.head).toBe(
        '[[p05-s2a-alpha]]'.length
      );

      editor.view.destroy();
    });
  });

  it('aborts in-flight completion and ignores stale results on rapid typing', async () => {
    await withDom(async (_win, parent) => {
      let resolveFirst!: (value: CompletionProvideResult | null) => void;
      const signals: AbortSignal[] = [];
      let call = 0;

      const requester: CompletionRequester = (_pos, _doc, signal) => {
        signals.push(signal);
        call++;
        if (call === 1) {
          return new Promise(resolve => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({
          status: 'ok',
          from: { line: 0, character: 2 },
          to: { line: 0, character: 4 },
          truncated: false,
          items: [
            {
              label: 'ab-note',
              insertText: 'ab-note',
              kind: 'note',
            },
          ],
        });
      };

      const editor = createEditor(
        parent,
        '',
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
        requester
      );

      typeInEditor(editor, '[[');
      await vi.waitFor(() => expect(signals).toHaveLength(1));

      // Rapid typing aborts first request
      typeInEditor(editor, 'ab');
      expect(signals[0].aborted).toBe(true);
      resolveFirst({
        status: 'ok',
        from: { line: 0, character: 2 },
        to: { line: 0, character: 2 },
        truncated: false,
        items: [{ label: 'stale', insertText: 'stale', kind: 'note' }],
      });

      await vi.waitFor(() => {
        const items = Array.from(
          parent.querySelectorAll('.cm-tooltip-autocomplete li')
        ).map(el => el.textContent);
        expect(items.some(t => t?.includes('ab-note'))).toBe(true);
        expect(items.some(t => t?.includes('stale'))).toBe(false);
      });

      editor.view.destroy();
    });
  });
});
