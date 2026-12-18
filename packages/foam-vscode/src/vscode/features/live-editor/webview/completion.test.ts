import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { redo, undo } from '@codemirror/commands';
import { startCompletion } from '@codemirror/autocomplete';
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

describe('P05-S2b final gate regressions', () => {
  it.each([
    [
      '[[target#Ov¦view]] after',
      'Overview',
      'section',
      9,
      15,
      '[[target#Overview]] after',
      19,
    ],
    [
      '[[target#^bl¦-old]] after',
      '^block',
      'block',
      9,
      16,
      '[[target#^block]] after',
      17,
    ],
    [
      '[[target#Ov¦view|alias]] after',
      'Overview',
      'section',
      9,
      15,
      '[[target#Overview|alias]] after',
      25,
    ],
    ['#prim¦ZZ, after', 'primary', 'tag', 1, 7, '#primary, after', 8],
    [
      '---\ntags: [#pri¦ZZ, secondary]\n---',
      'primary',
      'tag',
      7,
      13,
      '---\ntags: [primary, secondary]\n---',
      18,
    ],
  ] as const)(
    'B01 applies a full replacement in %s',
    async (marked, label, kind, from, to, expected, cursor) => {
      await withDom(async (win, parent) => {
        const position = marked.indexOf('¦');
        const text = marked.replace('¦', '');
        const requester: CompletionRequester = async pos => ({
          status: 'ok',
          from: { line: pos.line, character: from },
          to: { line: pos.line, character: to },
          items: [{ label, insertText: label, kind }],
          truncated: false,
        });
        const editor = createEditor(
          parent,
          text,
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
        try {
          editor.setEditable(true);
          editor.view.dispatch({ selection: { anchor: position } });
          startCompletion(editor.view);
          await vi.waitFor(() =>
            expect(
              parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
            ).toContain(label)
          );
          parent
            .querySelector<HTMLElement>('.cm-tooltip-autocomplete li')!
            .dispatchEvent(
              new win.MouseEvent('mousedown', {
                bubbles: true,
                button: 0,
              }) as unknown as Event
            );
          expect(editor.view.state.doc.toString()).toBe(expected);
          expect(editor.view.state.selection.main.head).toBe(cursor);
          undo(editor.view);
          expect(editor.view.state.doc.toString()).toBe(text);
          redo(editor.view);
          expect(editor.view.state.doc.toString()).toBe(expected);
        } finally {
          editor.view.destroy();
        }
      });
    }
  );

  it.each([
    ['\n---\ntags: pri', true],
    ['---\n"tags": pri', true],
    ["---\n'description': #pri", false],
    ['---\ntags: first\n"other": pri', false],
    ['---\ntags: [first, pri', true],
    ['---\ntags:\n  - pri', true],
    ['---\ntags: first\n---\nplain pri', false],
    ['---\ntags: first\n--- trailing\nplain pri', false],
  ] as const)(
    'YAML trigger follows the Host context in %s',
    async (text, shouldRequest) => {
      await withDom(async (_win, parent) => {
        const requester = vi.fn<CompletionRequester>(async () => ({
          status: 'none',
        }));
        const editor = createEditor(
          parent,
          text.slice(0, -1),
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
        try {
          editor.setEditable(true);
          editor.view.dispatch({ selection: { anchor: text.length - 1 } });
          typeInEditor(editor, text.slice(-1));
          if (shouldRequest) {
            await vi.waitFor(() => expect(requester).toHaveBeenCalled());
          } else {
            await new Promise(resolve => setTimeout(resolve, 200));
            expect(requester).not.toHaveBeenCalled();
          }
        } finally {
          editor.view.destroy();
        }
      });
    }
  );
});

describe('webview heading, block & tag completion (P05-S2b)', () => {
  it('triggers sections, switches to blocks after ^, inserts ]] once, and handles tags without ]]', async () => {
    await withDom(async (win, parent) => {
      const calls: Array<{
        lineText: string;
        position: TextPosition;
        signal: AbortSignal;
      }> = [];
      const openedLinks: TextPosition[] = [];

      const requester: CompletionRequester = async (position, doc, signal) => {
        const lineText = doc.line(position.line + 1).text;
        calls.push({ lineText, position, signal });

        if (lineText.includes('#^')) {
          const hashPos = lineText.indexOf('#');
          return {
            status: 'ok',
            from: { line: position.line, character: hashPos + 1 },
            to: position,
            truncated: false,
            items: [
              {
                label: '^blk-one',
                insertText: '^blk-one',
                kind: 'block',
                detail: 'paragraph',
              },
            ],
          };
        }
        if (lineText.includes('#')) {
          const wikilinkHash = lineText.indexOf('[[');
          if (wikilinkHash >= 0) {
            const hashPos = lineText.indexOf('#', wikilinkHash);
            return {
              status: 'ok',
              from: { line: position.line, character: hashPos + 1 },
              to: position,
              truncated: false,
              items: [
                {
                  label: 'Overview',
                  insertText: 'Overview',
                  kind: 'section',
                },
              ],
            };
          }
        }
        if (lineText.startsWith('tags: #')) {
          return {
            status: 'ok',
            from: { line: position.line, character: 6 },
            to: position,
            truncated: false,
            items: [
              {
                label: 'front-tag',
                insertText: 'front-tag',
                kind: 'tag',
              },
            ],
          };
        }
        if (lineText.includes('#body')) {
          return {
            status: 'ok',
            from: { line: position.line, character: lineText.indexOf('#') + 1 },
            to: position,
            truncated: false,
            items: [
              {
                label: 'body-tag',
                insertText: 'body-tag',
                kind: 'tag',
              },
            ],
          };
        }
        return { status: 'none' };
      };

      const editor = createEditor(
        parent,
        '---\ntitle: fixed\ntags: \n---\n',
        () => {},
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

      // 1. Unrelated YAML key does not dispatch RPC
      editor.view.dispatch({
        selection: { anchor: '---\ntitle: fixed'.length },
      });
      typeInEditor(editor, 'x');
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(calls).toHaveLength(0);

      // 2. YAML frontmatter tags: # replaces unwanted # without ]]
      editor.view.dispatch({
        selection: { anchor: '---\ntitle: fixedx\ntags: '.length },
      });
      typeInEditor(editor, '#');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
        ).toContain('front-tag');
      });
      parent
        .querySelector<HTMLElement>('.cm-tooltip-autocomplete li')!
        .dispatchEvent(
          new win.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
          }) as unknown as Event
        );
      expect(editor.view.state.doc.toString()).toContain('tags: front-tag');
      expect(editor.view.state.doc.toString()).not.toContain(
        'tags: front-tag]]'
      );

      // Undo/Redo YAML tag in one step
      undo(editor.view);
      expect(editor.view.state.doc.toString()).toContain('tags: #');
      redo(editor.view);
      expect(editor.view.state.doc.toString()).toContain('tags: front-tag');

      // 3. Heading line `# Title` and `##` must NOT trigger body tag completion
      const endPos = editor.view.state.doc.length;
      editor.view.dispatch({ selection: { anchor: endPos } });
      typeInEditor(editor, '# Title\n##');
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(
        calls.some(c => c.lineText === '# Title' || c.lineText === '##')
      ).toBe(false);

      // 4. Body tag inserts without ]] and places cursor after tag
      typeInEditor(editor, '\n#body');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
        ).toContain('body-tag');
      });
      parent
        .querySelector<HTMLElement>('.cm-tooltip-autocomplete li')!
        .dispatchEvent(
          new win.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
          }) as unknown as Event
        );
      expect(editor.view.state.doc.toString()).toContain('\n#body-tag');
      expect(editor.view.state.doc.toString()).not.toContain('#body-tag]]');

      // 5. Heading -> Block context transition when typing ^ after [[note#
      typeInEditor(editor, '\n[[note#');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
        ).toContain('Overview');
      });
      typeInEditor(editor, '^');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
        ).toContain('^blk-one');
      });
      parent
        .querySelector<HTMLElement>('.cm-tooltip-autocomplete li')!
        .dispatchEvent(
          new win.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
          }) as unknown as Event
        );
      expect(editor.view.state.doc.toString()).toContain('[[note#^blk-one]]');
      expect(openedLinks).toEqual([]);

      // 6. Existing ]] avoids duplicate ]] and places cursor past ]]
      typeInEditor(editor, '\n[[]]');
      const insideCursor = editor.view.state.doc.length - 2;
      editor.view.dispatch({ selection: { anchor: insideCursor } });
      typeInEditor(editor, '#');
      await vi.waitFor(() => {
        expect(
          parent.querySelector('.cm-tooltip-autocomplete li')?.textContent
        ).toContain('Overview');
      });
      parent
        .querySelector<HTMLElement>('.cm-tooltip-autocomplete li')!
        .dispatchEvent(
          new win.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
          }) as unknown as Event
        );
      expect(editor.view.state.doc.toString()).toContain('[[#Overview]]');
      expect(editor.view.state.doc.toString()).not.toContain('[[#Overview]]]]');
      expect(editor.view.state.selection.main.head).toBe(
        editor.view.state.doc.length
      );

      editor.view.destroy();
    });
  });

  it('rejects stale S2b completion results on rapid typing and disposal', async () => {
    await withDom(async (_win, parent) => {
      let resolveFirst!: (val: CompletionProvideResult | null) => void;
      const signals: AbortSignal[] = [];
      let n = 0;

      const requester: CompletionRequester = (_pos, _doc, signal) => {
        signals.push(signal);
        n++;
        if (n === 1) {
          return new Promise(resolve => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({
          status: 'ok',
          from: { line: 0, character: 3 },
          to: { line: 0, character: 4 },
          truncated: false,
          items: [
            { label: '^fresh-id', insertText: '^fresh-id', kind: 'block' },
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
      typeInEditor(editor, '[[#');
      await vi.waitFor(() => expect(signals).toHaveLength(1));

      typeInEditor(editor, '^');
      expect(signals[0].aborted).toBe(true);
      resolveFirst({
        status: 'ok',
        from: { line: 0, character: 3 },
        to: { line: 0, character: 3 },
        truncated: false,
        items: [
          {
            label: 'Stale Heading',
            insertText: 'Stale Heading',
            kind: 'section',
          },
        ],
      });

      await vi.waitFor(() => {
        const items = Array.from(
          parent.querySelectorAll('.cm-tooltip-autocomplete li')
        ).map(el => el.textContent);
        expect(items.some(t => t?.includes('^fresh-id'))).toBe(true);
        expect(items.some(t => t?.includes('Stale Heading'))).toBe(false);
      });

      editor.view.destroy();
    });
  });
});
