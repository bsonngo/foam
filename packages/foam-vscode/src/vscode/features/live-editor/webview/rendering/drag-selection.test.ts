import {
  redo,
  selectCharLeft,
  selectCharRight,
  undo,
} from '@codemirror/commands';
import { expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { NoteEmbedRpcResult } from '../../shared/protocol';
import { createEditor } from '../editor';
import type { ImageLoader } from './image-widget';
import type { MediaLoader } from './media-widget';
import type { MermaidRenderer } from './mermaid';
import type { NoteEmbedLoader } from './note-embed';

function pointerEvent(
  win: Window,
  type: string,
  init: {
    pointerId?: number;
    pointerType?: string;
    isPrimary?: boolean;
    button?: number;
    buttons?: number;
    clientX?: number;
    clientY?: number;
  } = {}
) {
  const EventCtor =
    (win as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent ??
    (win as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    buttons: init.buttons ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  Object.defineProperty(event, 'pointerType', {
    value: init.pointerType ?? 'mouse',
  });
  Object.defineProperty(event, 'isPrimary', {
    value: init.isPrimary ?? true,
  });
  return event as unknown as InstanceType<Window['Event']>;
}

const okEmbed: NoteEmbedLoader = async () =>
  ({
    status: 'ok',
    displayTitle: 'Embedded Note',
    content: 'Embedded body paragraph.',
  } satisfies NoteEmbedRpcResult);

const okImage: ImageLoader = {
  load: async () => ({
    url: 'data:image/png;base64,AA==',
    mime: 'image/png',
    release: () => {},
  }),
};

const okMedia: MediaLoader = {
  load: async () => ({
    url: 'data:audio/wav;base64,AA==',
    mime: 'audio/wav',
    release: () => {},
  }),
};

const okMermaid: MermaidRenderer = async () => ({
  svg: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120"/></svg>',
});

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 25));
}

async function withEditor(
  doc: string,
  run: (ctx: {
    editor: ReturnType<typeof createEditor>;
    win: Window;
    onChange: ReturnType<typeof vi.fn>;
    openEmbed: ReturnType<typeof vi.fn>;
  }) => Promise<void>
) {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('window', win);
  vi.stubGlobal('Element', win.Element);
  vi.stubGlobal('HTMLElement', win.HTMLElement);
  vi.stubGlobal('MouseEvent', win.MouseEvent);
  vi.stubGlobal('DOMParser', win.DOMParser);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  vi.stubGlobal('requestAnimationFrame', win.requestAnimationFrame.bind(win));
  vi.stubGlobal('cancelAnimationFrame', win.cancelAnimationFrame.bind(win));
  const onChange = vi.fn();
  const openEmbed = vi.fn(async () => {});
  const editor = createEditor(
    win.document.body as unknown as HTMLElement,
    doc,
    onChange,
    async () => {},
    okImage,
    okMedia,
    async () => {},
    okMermaid,
    okEmbed,
    openEmbed
  );
  editor.setEditable(true);
  try {
    await flush();
    await run({ editor, win, onChange, openEmbed });
  } finally {
    editor.view.destroy();
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
}

function startMouseDrag(
  win: Window,
  target: EventTarget,
  fromY = 200,
  toY = 180
) {
  target.dispatchEvent(
    pointerEvent(win, 'pointerdown', {
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: fromY,
    }) as unknown as Event
  );
  win.document.dispatchEvent(
    pointerEvent(win, 'pointermove', {
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: toY,
    })
  );
}

test('defers note embed source reveal during reverse drag across adjacent embeds and reconciles on pointerup', async () => {
  const doc = 'Top\n\n![[one]]\n![[two]]\n\nBottom';
  await withEditor(doc, async ({ editor, win, onChange }) => {
    const { view } = editor;
    const cardsBefore = Array.from(
      view.contentDOM.querySelectorAll('.foam-note-embed')
    );
    expect(cardsBefore).toHaveLength(2);

    const bottomLine =
      view.contentDOM.querySelectorAll('.cm-line')[
        view.contentDOM.querySelectorAll('.cm-line').length - 1
      ];
    startMouseDrag(win, bottomLine);

    // Reverse selection from bottom across both adjacent embeds
    view.dispatch({ selection: { anchor: doc.length, head: 0 } });
    expect(view.state.selection.main.anchor).toBe(doc.length);
    expect(view.state.selection.main.head).toBe(0);

    // During drag: source lines stay collapsed and previews remain mounted
    expect(view.contentDOM.textContent).not.toContain('![[one]]');
    expect(view.contentDOM.textContent).not.toContain('![[two]]');
    expect(view.contentDOM.querySelectorAll('.foam-note-embed')).toHaveLength(
      2
    );

    // End drag -> reconcile reveal once, keeping cards below source
    win.document.dispatchEvent(
      pointerEvent(win, 'pointerup', { pointerId: 1, button: 0, buttons: 0 })
    );
    expect(view.contentDOM.textContent).toContain('![[one]]');
    expect(view.contentDOM.textContent).toContain('![[two]]');
    expect(view.contentDOM.querySelectorAll('.foam-note-embed')).toHaveLength(
      2
    );
    expect(view.state.doc.toString()).toBe(doc);
    expect(onChange).not.toHaveBeenCalled();
  });
});

test('keeps Mermaid SVG and Display KaTeX mounted during reverse drag and reveals source on pointerup', async () => {
  const doc = [
    'Top',
    '',
    '$$',
    'x^2 + y^2',
    '$$',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    'Bottom',
  ].join('\n');
  await withEditor(doc, async ({ editor, win }) => {
    const { view } = editor;
    const mermaidEl = view.contentDOM.querySelector('.foam-mermaid');
    const mathEl = view.contentDOM.querySelector('.foam-math-display');
    expect(mermaidEl?.querySelector('svg')).not.toBeNull();
    expect(mathEl).not.toBeNull();

    const bottomLine =
      view.contentDOM.querySelectorAll('.cm-line')[
        view.contentDOM.querySelectorAll('.cm-line').length - 1
      ];
    startMouseDrag(win, bottomLine);

    // Drag upward across Mermaid and KaTeX
    view.dispatch({ selection: { anchor: doc.length, head: 0 } });
    expect(view.state.selection.main.anchor).toBe(doc.length);
    expect(view.state.selection.main.head).toBe(0);

    // During drag: both previews remain mounted (same DOM nodes, no collapse)
    expect(view.contentDOM.querySelector('.foam-mermaid')).toBe(mermaidEl);
    expect(view.contentDOM.querySelector('.foam-mermaid svg')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-math-display')).toBe(mathEl);

    // Release pointer -> both reveal their Markdown source
    win.document.dispatchEvent(
      pointerEvent(win, 'pointerup', { pointerId: 1, button: 0, buttons: 0 })
    );
    expect(view.contentDOM.querySelector('.foam-mermaid')).toBeNull();
    expect(view.contentDOM.querySelector('.foam-math-display')).toBeNull();
    expect(view.contentDOM.textContent).toContain('x^2 + y^2');
    expect(view.contentDOM.textContent).toContain('flowchart TD');
    expect(view.state.doc.toString()).toBe(doc);
  });
});

test('stabilizes reverse and forward drags across mixed Image, Audio, KaTeX, Mermaid and Note Embeds', async () => {
  const doc = [
    'Top',
    '',
    '![Alt](pic.png)',
    '',
    '![[clip.wav]]',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '![[target]]',
    '![[target#Summary]]',
    '',
    'Bottom',
  ].join('\n');
  await withEditor(doc, async ({ editor, win }) => {
    const { view } = editor;
    expect(view.contentDOM.querySelector('.foam-block-image')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-audio-widget')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-math-display')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-mermaid svg')).not.toBeNull();
    expect(view.contentDOM.querySelectorAll('.foam-note-embed')).toHaveLength(
      2
    );

    // Reverse drag
    startMouseDrag(win, view.contentDOM);
    view.dispatch({ selection: { anchor: doc.length, head: 0 } });
    expect(view.contentDOM.textContent).not.toContain('![Alt](pic.png)');
    expect(view.contentDOM.textContent).not.toContain('![[clip.wav]]');
    expect(view.contentDOM.querySelector('.foam-math-display')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-mermaid svg')).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain('![[target]]');

    win.document.dispatchEvent(
      pointerEvent(win, 'pointerup', { pointerId: 1, button: 0, buttons: 0 })
    );
    expect(view.contentDOM.textContent).toContain('![Alt](pic.png)');
    expect(view.contentDOM.textContent).toContain('![[clip.wav]]');
    expect(view.contentDOM.textContent).toContain('E = mc^2');
    expect(view.contentDOM.textContent).toContain('flowchart TD');
    expect(view.contentDOM.textContent).toContain('![[target]]');
    expect(view.contentDOM.textContent).toContain('![[target#Summary]]');

    // Clear selection, then forward drag
    view.dispatch({ selection: { anchor: 0 } });
    await flush();
    startMouseDrag(win, view.contentDOM, 20, 40);
    view.dispatch({ selection: { anchor: 0, head: doc.length } });
    expect(view.state.selection.main.anchor).toBe(0);
    expect(view.state.selection.main.head).toBe(doc.length);
    expect(view.contentDOM.querySelector('.foam-math-display')).not.toBeNull();
    expect(view.contentDOM.querySelector('.foam-mermaid')).not.toBeNull();

    win.document.dispatchEvent(
      pointerEvent(win, 'pointerup', { pointerId: 1, button: 0, buttons: 0 })
    );
    expect(view.contentDOM.textContent).toContain('![[target]]');
    expect(view.state.doc.toString()).toBe(doc);
  });
});

test('cleans up drag state on pointercancel, blur, and drag ending outside editor', async () => {
  const doc = 'Top\n\n$$\nx^2\n$$\n\nBottom';
  for (const termination of [
    'pointercancel',
    'blur',
    'outside-mouseup',
  ] as const) {
    await withEditor(doc, async ({ editor, win }) => {
      const { view } = editor;
      startMouseDrag(win, view.contentDOM);
      view.dispatch({ selection: { anchor: doc.length, head: 0 } });
      expect(
        view.contentDOM.querySelector('.foam-math-display')
      ).not.toBeNull();

      if (termination === 'pointercancel') {
        win.document.dispatchEvent(
          pointerEvent(win, 'pointercancel', { pointerId: 1 })
        );
      } else if (termination === 'blur') {
        win.dispatchEvent(new win.Event('blur'));
      } else {
        win.dispatchEvent(
          new win.MouseEvent('mouseup', { button: 0, buttons: 0 })
        );
      }

      // Drag state must be cleared and source revealed
      expect(view.contentDOM.querySelector('.foam-math-display')).toBeNull();
      expect(view.contentDOM.textContent).toContain('x^2');
    });
  }
});

test('keeps Shift+Arrow selection, click-to-reveal, open button, audio controls, Source Mode, and Undo/Redo working', async () => {
  const doc = 'Top\n\n![[clip.wav]]\n\n![[target]]\n\nBottom';
  await withEditor(doc, async ({ editor, win, openEmbed }) => {
    const { view } = editor;

    // 1. Shift+Arrow keyboard selection reveals immediately without pointerup
    const embedStart = doc.indexOf('![[target]]');
    view.dispatch({ selection: { anchor: embedStart } });
    selectCharRight(view);
    expect(view.contentDOM.textContent).toContain('![[target]]');
    selectCharLeft(view);

    // 2. Click-to-reveal source on note embed
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.contentDOM.textContent).not.toContain('![[target]]');
    const card = view.contentDOM.querySelector(
      '.foam-note-embed'
    ) as HTMLElement;
    card.click();
    expect(view.contentDOM.textContent).toContain('![[target]]');

    // 3. Open target note button works
    const openBtn = card.querySelector('header button') as HTMLButtonElement;
    openBtn.click();
    expect(openEmbed).toHaveBeenCalledWith('![[target]]');

    // 4. Audio control pointerdown does not enter drag state
    view.dispatch({ selection: { anchor: 0 } });
    const audio = view.contentDOM.querySelector('.foam-audio-widget audio')!;
    startMouseDrag(win, audio);
    view.dispatch({ selection: { anchor: doc.length, head: 0 } });
    expect(view.contentDOM.textContent).toContain('![[target]]');

    // 5. Source Mode round trip cleans up active drag state
    view.dispatch({ selection: { anchor: 0 } });
    startMouseDrag(win, view.contentDOM);
    editor.setLivePreview(false, true);
    expect(view.contentDOM.querySelector('.foam-note-embed')).toBeNull();
    editor.setLivePreview(true, false);
    await flush();
    view.dispatch({ selection: { anchor: doc.length, head: 0 } });
    expect(view.contentDOM.textContent).toContain('![[target]]');

    // 6. Undo/Redo works cleanly
    view.dispatch({ changes: { from: 0, to: 3, insert: 'Changed' } });
    expect(view.state.doc.toString().startsWith('Changed')).toBe(true);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
    redo(view);
    expect(view.state.doc.toString().startsWith('Changed')).toBe(true);
  });
});

test('does not leak duplicate pointer listeners across Source Mode toggles', async () => {
  const doc = 'Top\n\n$$\nx^2\n$$\n\nBottom';
  await withEditor(doc, async ({ editor, win }) => {
    const addSpy = vi.spyOn(win.document, 'addEventListener');
    const removeSpy = vi.spyOn(win.document, 'removeEventListener');
    editor.setLivePreview(false, true);
    editor.setLivePreview(true, false);
    editor.setLivePreview(false, true);
    const addedPointerMove = addSpy.mock.calls.filter(
      ([type]) => type === 'pointermove'
    ).length;
    const removedPointerMove = removeSpy.mock.calls.filter(
      ([type]) => type === 'pointermove'
    ).length;
    expect(removedPointerMove).toBeGreaterThanOrEqual(addedPointerMove);
  });
});
