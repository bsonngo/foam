import { redo, selectCharRight, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { NoteEmbedRpcResult } from '../../shared/protocol';
import { createEditor, previewMode, sourceMode } from '../editor';
import { scanNoteEmbeds } from './note-embed';
import type { NoteEmbedLoader } from './note-embed';

test('finds standalone note embeds including adjacent references', () => {
  const destinations = [
    '![[note]]',
    '![[folder/note]]',
    '![[./relative/note]]',
    '![[note|alias]]',
    '![[note#heading]]',
    '![[note#^block-id]]',
    '![[#heading]]',
    '![[#^block-id]]',
  ];
  const doc = destinations.join('\n');
  const state = EditorState.create({ doc, extensions: previewMode });
  const embeds = scanNoteEmbeds(state);
  expect(embeds.map(embed => embed.destination)).toEqual(destinations);
  expect(embeds.map(({ from, to }) => doc.slice(from, to))).toEqual(
    destinations
  );
  expect(embeds[1].from).toBe(embeds[0].to + 1);
});

test('excludes empty references, prose, ordinary links, attachments and code', () => {
  const doc = [
    '![[]]',
    '![[ ]]',
    '![[#]]',
    '![[note| ]]',
    '[[note]]',
    'Before ![[note]]',
    '![[note]] after',
    '![[one]] ![[two]]',
    '![[./photo.png]]',
    '![[clip.wav]]',
    '![[clip.mp4|alias]]',
    '![Photo](./photo.png)',
    '> ![[note]]',
    '    ![[note]]',
    '',
    '```md',
    '![[note]]',
    '```',
    '',
    '`code',
    '![[note]]',
    'code`',
  ].join('\n');
  expect(
    scanNoteEmbeds(EditorState.create({ doc, extensions: previewMode }))
  ).toEqual([]);
});

test('leaves Source Mode without note embed candidates', () => {
  const doc = '![[note]]';
  const state = EditorState.create({ doc, extensions: sourceMode });
  expect(scanNoteEmbeds(state)).toEqual([]);
  expect(state.doc.toString()).toBe(doc);
});

async function withEditor(
  doc: string,
  load: NoteEmbedLoader,
  run: (
    editor: ReturnType<typeof createEditor>,
    onChange: ReturnType<typeof vi.fn>
  ) => Promise<void>,
  open?: (destination: string) => Promise<void>,
  subscribe?: (id: string, refresh: () => void) => () => void,
  resources?: {
    images: Parameters<typeof createEditor>[4];
    media: Parameters<typeof createEditor>[5];
    mermaid: Parameters<typeof createEditor>[7];
  }
) {
  const window = new Window();
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('window', window);
  vi.stubGlobal('MutationObserver', window.MutationObserver);
  vi.stubGlobal(
    'requestAnimationFrame',
    window.requestAnimationFrame.bind(window)
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    window.cancelAnimationFrame.bind(window)
  );
  const onChange = vi.fn();
  const editor = createEditor(
    window.document.body as unknown as HTMLElement,
    doc,
    onChange,
    async () => {},
    resources?.images,
    resources?.media,
    undefined,
    resources?.mermaid,
    load,
    open,
    subscribe
  );
  try {
    await run(editor, onChange);
  } finally {
    editor.view.destroy();
    vi.unstubAllGlobals();
    await window.happyDOM.close();
  }
}

const cards = (view: ReturnType<typeof createEditor>['view']) => [
  ...view.contentDOM.querySelectorAll<HTMLElement>('.foam-note-embed'),
];

test('keeps mixed widgets and document history aligned across edits and mode changes', async () => {
  const doc = [
    'Intro $x$',
    '',
    '![Image](./photo.png)',
    '![[clip.wav]]',
    '',
    '$$x^2$$',
    '',
    '```mermaid',
    'graph TD',
    'A --> B',
    '```',
    '![[note]]',
    '',
    'End',
  ].join('\n');
  const selectors = [
    '.foam-block-image',
    '.foam-media-widget',
    '.foam-math-inline',
    '.foam-math-display',
    '.foam-mermaid',
    '.foam-note-embed',
  ];
  const releaseImage = vi.fn();
  const releaseMedia = vi.fn();
  const subscribe = vi.fn((_id: string, _refresh: () => void) => vi.fn());

  await withEditor(
    doc,
    async () => ({ status: 'ok', content: 'Note body' }),
    async (editor, onChange) => {
      const { view } = editor;
      const mounted = () =>
        selectors.map(
          selector => view.contentDOM.querySelectorAll(selector).length
        );
      expect(mounted()).toEqual([1, 1, 1, 1, 1, 1]);
      await Promise.resolve();

      editor.setEditable(true);
      for (const char of ['a', 'b']) {
        view.dispatch({
          changes: { from: view.state.doc.length, insert: char },
          userEvent: 'input.type',
        });
      }
      expect(onChange).toHaveBeenCalledTimes(2);
      const selection = { anchor: view.state.doc.length, head: 1 };
      view.dispatch({ selection });
      editor.setLivePreview(false, true);
      expect(mounted()).toEqual([0, 0, 0, 0, 0, 0]);
      expect(view.state.selection.main).toMatchObject(selection);
      expect(view.state.doc.toString()).toBe(doc + 'ab');
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(releaseImage).toHaveBeenCalledTimes(1);
      expect(releaseMedia).toHaveBeenCalledTimes(1);
      expect(subscribe.mock.results[0].value).toHaveBeenCalledTimes(1);

      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
      expect(redo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc + 'ab');
      view.dispatch({ selection: { anchor: 0 } });
      editor.setLivePreview(true, false);
      await vi.waitFor(() => expect(mounted()).toEqual([1, 1, 1, 1, 1, 1]));
      expect(subscribe.mock.calls[1][0]).not.toBe(subscribe.mock.calls[0][0]);
      expect(onChange).toHaveBeenCalledTimes(4);
    },
    undefined,
    subscribe,
    {
      images: {
        load: async () => ({
          url: 'blob:image',
          mime: 'image/png',
          release: releaseImage,
        }),
      },
      media: {
        load: async () => ({
          url: 'blob:media',
          mime: 'audio/wav',
          release: releaseMedia,
        }),
      },
      mermaid: async () => ({
        svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      }),
    }
  );
});

test('refreshes mounted embeds and ignores stale or destroyed refresh results', async () => {
  const listeners = new Map<string, () => void>();
  const pending: {
    id: string;
    complete: (result: NoteEmbedRpcResult) => void;
  }[] = [];
  const load = (_destination: string, id: string) =>
    new Promise<NoteEmbedRpcResult>(complete => pending.push({ id, complete }));
  await withEditor(
    '![[note#Heading]]\n![[other]]',
    load,
    async (editor, onChange) => {
      const { view } = editor;
      const [card, other] = cards(view);
      const id = pending[0].id;
      pending[0].complete({ status: 'missing', content: '' });
      pending[1].complete({ status: 'ok', content: 'Other' });
      await Promise.resolve();
      const refresh = listeners.get(id)!;
      refresh();
      refresh();
      expect(pending.map(request => request.id)).toEqual([
        id,
        pending[1].id,
        id,
        id,
      ]);
      pending[3].complete({ status: 'ok', content: 'New heading' });
      pending[2].complete({ status: 'ok', content: 'Stale heading' });
      await Promise.resolve();
      expect(cards(view)).toEqual([card, other]);
      expect(card.textContent).toContain('New heading');
      expect(other.textContent).toContain('Other');
      refresh();
      editor.setLivePreview(false, false);
      expect(listeners.size).toBe(0);
      pending[4].complete({ status: 'ok', content: 'After destroy' });
      await Promise.resolve();
      expect(card.textContent).not.toContain('After destroy');
      expect(onChange).not.toHaveBeenCalled();
      editor.setLivePreview(true, false);
      expect(listeners.size).toBe(2);
    },
    undefined,
    (id, refresh) => {
      listeners.set(id, refresh);
      return () => {
        listeners.delete(id);
      };
    }
  );
});

test('renders a Markdown subset without active HTML, URLs or nested embeds', async () => {
  await withEditor(
    '![[note|Alias]]',
    async () => ({
      status: 'ok',
      displayTitle: 'Alias <em>literal</em>',
      content:
        '# Heading\n\n**bold** and *italic* and `code`\n\n- item\n\n' +
        '[external](https://example.test) [unsafe](javascript:alert%281%29)\n\n' +
        '![image](https://example.test/photo.png)\n\n<img src="remote" onerror="alert(1)">\n\n![[nested]]',
    }),
    async ({ view }, onChange) => {
      await Promise.resolve();
      const [card] = cards(view);
      expect(card.contentEditable).toBe('false');
      expect(card.querySelector('header strong')?.textContent).toBe(
        'Alias <em>literal</em>'
      );
      expect(card.querySelector('h1')?.textContent).toBe('Heading');
      expect(card.querySelector('p strong')?.textContent).toBe('bold');
      expect(card.querySelector('em')?.textContent).toBe('italic');
      expect(card.querySelector('code')?.textContent).toBe('code');
      expect(card.querySelector('li')?.textContent).toBe('item');
      expect(card.textContent).toContain('external');
      expect(card.textContent).toContain('![[nested]]');
      expect(
        card.querySelector('a, img, script, svg, [src], [href], [onerror]')
      ).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    }
  );
});

test.each([
  ['chain', '![[B]]\n\nB links to ![[C]]'],
  ['cycle', '![[B]]\n\nB links back to ![[A]]'],
  ['self', '![[A]]'],
  ['fragments', '![[B#Heading]]\n\n![[B#^block-id]]'],
  ['malformed syntax', '![[unterminated\n\n![[|alias]]'],
])(
  'keeps nested %s syntax inert and does not request it',
  async (_kind, body) => {
    const load = vi.fn(async () => ({ status: 'ok' as const, content: body }));
    await withEditor('![[A]]', load, async ({ view }) => {
      await Promise.resolve();
      const [card] = cards(view);
      expect(load).toHaveBeenCalledExactlyOnceWith(
        '![[A]]',
        expect.any(String)
      );
      expect(card.querySelectorAll('.foam-note-embed')).toHaveLength(0);
      expect(
        card.querySelector('img, iframe, script, svg, [src], [href]')
      ).toBeNull();
      const renderedText =
        card.querySelector('.foam-note-embed-content')?.textContent ?? '';
      for (const syntax of body.match(/!\[\[[^\r\n]*/g) ?? []) {
        expect(renderedText).toContain(syntax);
      }
      expect(view.state.doc.toString()).toBe('![[A]]');
    });
  }
);

test('keeps nested HTML inert and does not recursively request duplicate top-level embeds', async () => {
  const load = vi.fn(async (_destination: string, _subscriptionId: string) => ({
    status: 'ok' as const,
    content: '<script>alert(1)</script> ![[B]]',
  }));
  await withEditor('![[A]]\n![[A]]', load, async ({ view }) => {
    await Promise.resolve();
    const mounted = cards(view);
    expect(mounted).toHaveLength(2);
    expect(mounted[0]).not.toBe(mounted[1]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls.map(([destination]) => destination)).toEqual([
      '![[A]]',
      '![[A]]',
    ]);
    for (const card of mounted) {
      expect(card.textContent).toContain('<script>alert(1)</script>');
      expect(card.textContent).toContain('![[B]]');
      expect(card.querySelector('script, .foam-note-embed')).toBeNull();
    }
  });
});

test.each([
  ['missing', 'Note or section unavailable.'],
  ['ambiguous', 'More than one note or section matches.'],
  ['unsafe', 'Note embed unavailable.'],
  ['truncated', 'Preview truncated.'],
  ['reject', 'Could not load note preview.'],
] as const)(
  'shows %s and remeasures after loading',
  async (status, message) => {
    let complete!: (result: NoteEmbedRpcResult) => void;
    let reject!: (error: Error) => void;
    await withEditor(
      '![[note]]',
      () =>
        new Promise((resolve, fail) => {
          complete = resolve;
          reject = fail;
        }),
      async ({ view }) => {
        const measure = vi.spyOn(view, 'requestMeasure');
        const [card] = cards(view);
        expect(card.textContent).toContain('Loading note preview');
        if (status === 'reject') reject(new Error('D:/private/path'));
        else
          complete({
            status,
            content: status === 'truncated' ? '**partial**' : '',
          });
        await Promise.resolve();
        expect(card.querySelector('[role=status]')?.textContent).toBe(message);
        expect(card.querySelector('header')?.hidden).toBe(
          status !== 'truncated'
        );
        expect(card.textContent).not.toContain('D:/private/path');
        expect(
          card.querySelector('.foam-note-embed-content strong')?.textContent
        ).toBe(status === 'truncated' ? 'partial' : undefined);
        expect(measure).toHaveBeenCalledTimes(1);
      }
    );
  }
);

test('drops stale responses after a source edit or Source Mode switch', async () => {
  const pending: Array<(result: NoteEmbedRpcResult) => void> = [];
  const load = vi.fn(
    (_destination: string) =>
      new Promise<NoteEmbedRpcResult>(resolve => pending.push(resolve))
  );
  await withEditor('![[old]]', load, async editor => {
    const { view } = editor;
    const [oldCard] = cards(view);
    view.dispatch({ changes: { from: 3, to: 6, insert: 'new' } });
    const [newCard] = cards(view);
    expect(load.mock.calls.map(([destination]) => destination)).toEqual([
      '![[old]]',
      '![[new]]',
    ]);
    pending[0]({ status: 'ok', content: 'stale' });
    await Promise.resolve();
    expect(oldCard.textContent).not.toContain('stale');
    expect(newCard.textContent).toContain('Loading');
    editor.setLivePreview(false, false);
    pending[1]({ status: 'ok', content: 'late' });
    await Promise.resolve();
    expect(newCard.textContent).not.toContain('late');
    expect(cards(view)).toHaveLength(0);
    expect(view.contentDOM.textContent).toContain('![[new]]');
    editor.setLivePreview(true, false);
    expect(cards(view)).toHaveLength(1);
  });
});

test('reveals the correct adjacent duplicate after inserting and deleting lines above it', async () => {
  const doc = 'Before\n![[same]]\n![[same]]\nAfter';
  await withEditor(
    doc,
    async () => ({ status: 'ok', content: 'Body' }),
    async ({ view }, onChange) => {
      const [first, second] = cards(view);
      expect(first).not.toBe(second);
      view.dispatch({ changes: { from: 0, insert: 'Added\n' } });
      view.dispatch({ changes: { from: 6, to: 13 } });
      expect(cards(view)).toEqual([first, second]);
      second.querySelector<HTMLElement>('.foam-note-embed-content')?.click();
      expect(view.state.selection.main.anchor).toBe(
        view.state.doc.line(3).from + 1
      );
      expect(cards(view)).toHaveLength(2);
      expect(cards(view)[1].previousElementSibling?.textContent).toBe(
        '![[same]]'
      );
      expect(view.contentDOM.textContent).toContain('![[same]]');
      expect(view.state.doc.toString()).toBe(doc.replace('Before', 'Added'));
      expect(onChange).toHaveBeenCalledTimes(2);
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
      expect(cards(view)).toEqual([first, second]);
      expect(view.state.doc.toString()).toBe(doc.replace('Before', 'Added'));
    }
  );
});

test('opens the target from the header without revealing syntax', async () => {
  const open = vi.fn(async () => {});
  await withEditor(
    '![[target]]',
    async () => ({ status: 'ok', content: 'Body' }),
    async ({ view }) => {
      await Promise.resolve();
      const [card] = cards(view);
      const button = card.querySelector('button');
      expect(button?.getAttribute('aria-label')).toBe('Open target note');
      button?.click();
      expect(open).toHaveBeenCalledExactlyOnceWith('![[target]]');
      expect(view.state.selection.main.anchor).toBe(0);
    },
    open
  );
});

test.each([
  '![[target#Summary]]',
  '![[target#^block-a]]',
  '![[#Summary]]',
  '![[#^block-a]]',
  '![[target#Summary|Alias]]',
])(
  'hides the filename for %s and keeps Open target note',
  async destination => {
    const open = vi.fn(async () => {});
    await withEditor(
      destination,
      async () => ({ status: 'ok', displayTitle: 'target', content: 'Body' }),
      async ({ view }) => {
        await Promise.resolve();
        const [card] = cards(view);
        expect(card.querySelector('header strong')).toBeNull();
        expect(card.querySelector('header')?.hidden).toBe(false);
        card.querySelector('button')?.click();
        expect(open).toHaveBeenCalledExactlyOnceWith(destination);
        expect(view.state.selection.main.anchor).toBe(0);
      },
      open
    );
  }
);

test.each([
  ['![[target]]', 'target'],
  ['![[folder/target]]', 'target'],
  ['![[target|Alias #1]]', 'Alias #1'],
])(
  'keeps the supplied title for full note %s',
  async (destination, displayTitle) => {
    await withEditor(
      destination,
      async () => ({ status: 'ok', displayTitle, content: '# Heading' }),
      async ({ view }) => {
        await Promise.resolve();
        expect(cards(view)[0].querySelector('header strong')?.textContent).toBe(
          displayTitle
        );
      }
    );
  }
);

test('keeps adjacent duplicate previews mounted through forward, reverse and keyboard selection', async () => {
  const doc = 'Before\n![[same]]\n![[same]]\nAfter';
  const load = vi.fn(async () => ({
    status: 'ok' as const,
    content: 'Loaded',
  }));
  await withEditor(doc, load, async (editor, onChange) => {
    const { view } = editor;
    await Promise.resolve();
    const mounted = cards(view);
    for (const [anchor, head] of [
      [2, doc.length - 1],
      [doc.length - 1, 2],
    ]) {
      view.dispatch({ selection: { anchor, head } });
      expect(view.state.selection.main).toMatchObject({ anchor, head });
      expect(cards(view)).toEqual(mounted);
      expect(
        cards(view).map(card => card.previousElementSibling?.textContent)
      ).toEqual(['![[same]]', '![[same]]']);
    }
    const anchor = view.state.doc.line(2).from;
    view.dispatch({ selection: { anchor } });
    expect(selectCharRight(view)).toBe(true);
    expect(view.state.selection.main.anchor).toBe(anchor);
    expect(view.state.selection.main.head).toBeGreaterThan(anchor);
    expect(cards(view)).toEqual(mounted);
    expect(cards(view)[0].previousElementSibling?.textContent).toBe(
      '![[same]]'
    );
    expect(load).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe(doc);

    const selection = view.state.selection;
    editor.setLivePreview(false, false);
    expect(cards(view)).toHaveLength(0);
    expect(view.state.selection.eq(selection)).toBe(true);
    editor.setLivePreview(true, false);
    expect(cards(view)).toHaveLength(2);
    expect(view.state.selection.eq(selection)).toBe(true);
  });
});

test('keeps selections and embed line positions valid through insertion, undo and redo', async () => {
  const doc = 'Before\n![[same]]\n![[same]]\nAfter';
  await withEditor(
    doc,
    async () => ({ status: 'ok', content: 'Body' }),
    async ({ view, setEditable }) => {
      setEditable(true);
      const mounted = cards(view);
      view.dispatch({ selection: { anchor: doc.length, head: 0 } });
      expect(cards(view)).toEqual(mounted);
      view.dispatch({
        changes: { from: 0, insert: 'Added\n' },
        userEvent: 'input',
      });
      expect(view.state.doc.toString()).toBe('Added\n' + doc);
      expect(cards(view)).toEqual(mounted);
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
      expect(view.state.selection.main).toMatchObject({
        anchor: doc.length,
        head: 0,
      });
      expect(cards(view)).toEqual(mounted);
      expect(redo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe('Added\n' + doc);
      expect(cards(view)).toEqual(mounted);
      expect(cards(view)[1].previousElementSibling?.textContent).toBe(
        '![[same]]'
      );
    }
  );
});

test('renders disabled task controls and strips markers outside code', async () => {
  await withEditor(
    '![[target]]',
    async () => ({
      status: 'ok',
      content:
        '# Heading ^heading\n\nBody ^block-a\n\n- [x] Done ^task\n- [ ] Todo\n\n```\nliteral ^code\n```',
    }),
    async ({ view }) => {
      await Promise.resolve();
      const [card] = cards(view);
      expect(card.querySelector('h1')?.textContent).toBe('Heading');
      expect(card.textContent).not.toContain('^block-a');
      expect(card.textContent).not.toContain('^task');
      expect(card.querySelector('pre')?.textContent).toContain('literal ^code');
      const tasks = [
        ...card.querySelectorAll<HTMLInputElement>('input[type=checkbox]'),
      ];
      expect(tasks.map(task => [task.checked, task.disabled])).toEqual([
        [true, true],
        [false, true],
      ]);
    }
  );
});
