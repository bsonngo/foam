import { redo, undo } from '@codemirror/commands';
import { Window } from 'happy-dom';
import { describe, expect, test, vi } from 'vitest';
import type { MediaSaveParams, MediaSaveResult } from '../shared/protocol';
import { createEditor } from './editor';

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

async function flushMicrotasks() {
  await new Promise(resolve => setTimeout(resolve, 25));
}

function makeFakeFile(name: string, type: string, bytes: Uint8Array) {
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return {
    name,
    type,
    size: bytes.length,
    arrayBuffer: async () => buffer,
  } as unknown as File;
}

describe('webview media paste and drop', () => {
  test('pastes binary file into markdown via saveMedia and supports Undo/Redo', async () => {
    await withDom(async (win, parent) => {
      const saveMedia = vi.fn(
        async (_params: MediaSaveParams): Promise<MediaSaveResult> => ({
          ok: true,
          relativePath: 'attachments/pasted.png',
          markdown: '![](attachments/pasted.png)',
        })
      );
      const editor = createEditor(
        parent,
        'Hello ',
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
        undefined,
        saveMedia
      );
      editor.setEditable(true);
      editor.view.dispatch({ selection: { anchor: 6 } });

      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      const file = makeFakeFile('pasted.png', 'image/png', png);
      const event = new win.Event('paste', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [file],
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
          types: ['Files'],
        },
      });

      editor.view.contentDOM.dispatchEvent(event as unknown as Event);
      expect(event.defaultPrevented).toBe(true);
      await flushMicrotasks();

      expect(saveMedia).toHaveBeenCalledTimes(1);
      expect(editor.view.state.doc.toString()).toBe(
        'Hello ![](attachments/pasted.png)'
      );

      expect(undo(editor.view)).toBe(true);
      expect(editor.view.state.doc.toString()).toBe('Hello ');
      expect(redo(editor.view)).toBe(true);
      expect(editor.view.state.doc.toString()).toBe(
        'Hello ![](attachments/pasted.png)'
      );
      editor.view.destroy();
    });
  });

  test('does not intercept plain-text paste when no binary file is present', async () => {
    await withDom(async (win, parent) => {
      const saveMedia = vi.fn(
        async (): Promise<MediaSaveResult> => ({
          ok: true,
          relativePath: 'attachments/x.png',
          markdown: '![](attachments/x.png)',
        })
      );
      const editor = createEditor(
        parent,
        'Hello',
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
        undefined,
        saveMedia
      );
      editor.setEditable(true);
      editor.view.dispatch({ selection: { anchor: 5 } });

      const event = new win.Event('paste', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [],
          items: [
            { kind: 'string', type: 'text/plain', getAsFile: () => null },
          ],
          types: ['text/plain'],
          getData: () => ' world',
        },
      });

      editor.view.contentDOM.dispatchEvent(event as unknown as Event);
      await flushMicrotasks();
      expect(saveMedia).not.toHaveBeenCalled();
      expect(editor.view.state.doc.toString()).toBe('Hello world');
      editor.view.destroy();
    });
  });

  test('drops external file at drop coordinate and leaves internal text drag untouched', async () => {
    await withDom(async (win, parent) => {
      const saveMedia = vi.fn(
        async (): Promise<MediaSaveResult> => ({
          ok: true,
          relativePath: 'attachments/drop.png',
          markdown: '![](attachments/drop.png)',
        })
      );
      const editor = createEditor(
        parent,
        'First\nSecond',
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
        undefined,
        saveMedia
      );
      editor.setEditable(true);
      editor.view.posAtCoords = () => 5;

      // Internal text dragover/drop without Files must NOT be intercepted
      const internalOver = new win.Event('dragover', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(internalOver, 'dataTransfer', {
        value: { types: ['text/plain'], files: [] },
      });
      editor.view.contentDOM.dispatchEvent(internalOver as unknown as Event);
      expect(internalOver.defaultPrevented).toBe(false);

      const internalDrop = new win.Event('drop', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(internalDrop, 'dataTransfer', {
        value: { types: ['text/plain'], files: [] },
      });
      editor.view.contentDOM.dispatchEvent(internalDrop as unknown as Event);
      expect(internalDrop.defaultPrevented).toBe(false);

      // External file dragover + drop IS intercepted and inserts at posAtCoords (5)
      const fileOver = new win.Event('dragover', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(fileOver, 'dataTransfer', {
        value: { types: ['Files'], files: [], dropEffect: 'none' },
      });
      editor.view.contentDOM.dispatchEvent(fileOver as unknown as Event);
      expect(fileOver.defaultPrevented).toBe(true);

      const file = makeFakeFile(
        'drop.png',
        'image/png',
        new Uint8Array([0x89, 0x50, 0x4e, 0x47])
      );
      const fileDrop = new win.Event('drop', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(fileDrop, 'clientX', { value: 20 });
      Object.defineProperty(fileDrop, 'clientY', { value: 10 });
      Object.defineProperty(fileDrop, 'dataTransfer', {
        value: { types: ['Files'], files: [file] },
      });
      editor.view.contentDOM.dispatchEvent(fileDrop as unknown as Event);
      expect(fileDrop.defaultPrevented).toBe(true);
      await flushMicrotasks();

      expect(saveMedia).toHaveBeenCalledTimes(1);
      expect(editor.view.state.doc.toString()).toBe(
        'First![](attachments/drop.png)\nSecond'
      );
      editor.view.destroy();
    });
  });

  test('does not mutate document when saveMedia rejects', async () => {
    await withDom(async (win, parent) => {
      const saveMedia = vi.fn(
        async (): Promise<MediaSaveResult> => ({
          ok: false,
          code: 'unsupported-type',
          message: 'Unsupported media type.',
        })
      );
      const editor = createEditor(
        parent,
        'Keep unchanged',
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
        undefined,
        saveMedia
      );
      editor.setEditable(true);

      const file = makeFakeFile(
        'bad.svg',
        'image/svg+xml',
        new Uint8Array([60, 115, 118, 103])
      );
      const event = new win.Event('paste', {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [file], items: [], types: ['Files'] },
      });

      editor.view.contentDOM.dispatchEvent(event as unknown as Event);
      await flushMicrotasks();

      expect(saveMedia).toHaveBeenCalledTimes(1);
      expect(editor.view.state.doc.toString()).toBe('Keep unchanged');
      editor.view.destroy();
    });
  });
});
