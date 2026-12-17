import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import { expect, test, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { blockMedia, mediaEmbedSyntax, readMediaLink } from './media';
import { mediaWidgetType } from './media-widget';
import { readInlineImage } from './images';
import { wikilinkSyntax } from './links';
import { imageSyntax } from './image-syntax';

test('selection reveals one media embed source while keeping its player and document', () => {
  const doc = '![Video](./clip.mp4)\n![[./sound.mp3]]\nEnd';
  const field = blockMedia(loader);
  let state = EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: mediaEmbedSyntax }),
      imageSyntax,
      field,
    ],
  });
  state = state.update({ selection: { anchor: 4 } }).state;
  const ranges: Array<[number, number]> = [];
  state.field(field).between(0, state.doc.length, (from, to) => {
    ranges.push([from, to]);
  });
  expect(ranges).toEqual([
    [state.doc.line(1).to, state.doc.line(1).to],
    [state.doc.line(2).from, state.doc.line(2).to],
  ]);
  state = state.update({ selection: { anchor: state.doc.length } }).state;
  const restored: Array<[number, number]> = [];
  state.field(field).between(0, state.doc.length, (from, to) => {
    restored.push([from, to]);
  });
  expect(restored[0]).toEqual([state.doc.line(1).from, state.doc.line(1).to]);
  expect(state.doc.toString()).toBe(doc);
});

const loader = {
  load: async () => ({
    url: 'blob:test',
    mime: 'video/mp4' as const,
    release() {},
  }),
};

test('ordinary media links remain links and only embed syntax gets block media', () => {
  const doc = [
    '[Video](./clip.mp4)',
    '[Audio](/music/song.mp3)',
    '![Video](./clip.mp4)',
    '![WAV](./sound%20file.wav)',
    '![[./clip.mp4]]',
    '![[sound.ogg]]',
    'Before [Inline](./clip.mp4) after',
    '[WebM](./clip.webm)',
    '[Remote](https://example.com/clip.mp4)',
  ].join('\n');
  const field = blockMedia(loader);
  const state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: mediaEmbedSyntax }), field],
  });
  const links: string[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'Link') {
        const media = readMediaLink(state, ref.node);
        if (media) links.push(`${media.kind}:${media.destination}`);
      }
    },
  });
  expect(links).toEqual([
    'video:./clip.mp4',
    'audio:/music/song.mp3',
    'video:./clip.mp4',
  ]);
  const positions: Array<[number, number]> = [];
  state.field(field).between(0, state.doc.length, (from, to) => {
    positions.push([from, to]);
  });
  expect(positions).toEqual(
    [3, 4, 5, 6].map(line => [
      state.doc.line(line).from,
      state.doc.line(line).to,
    ])
  );
});

test('media embeds do not become image widgets and ordinary images still do', () => {
  const state = EditorState.create({
    doc: '![Clip](./clip.mp4)\n![[./sound.mp3]]\n![Photo](./photo.png)',
    extensions: [
      markdown({ extensions: [wikilinkSyntax, mediaEmbedSyntax] }),
      blockMedia(loader),
    ],
  });
  const images: string[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      const image = readInlineImage(state, ref.node);
      if (image) images.push(image.destination);
    },
  });
  expect(images).toEqual(['./photo.png']);
});

test('media decoration maps document edits and does not rescan on selection changes', () => {
  const field = blockMedia(loader);
  let state = EditorState.create({
    doc: '![Video](./clip.mp4)\nEnd',
    extensions: [markdown(), field],
  });
  const initial = state.field(field);
  state = state.update({ selection: { anchor: 5 } }).state;
  expect(state.field(field)).toBe(initial);
  state = state.update({ changes: { from: 0, insert: 'Intro\n' } }).state;
  const positions: number[] = [];
  state.field(field).between(0, state.doc.length, from => {
    positions.push(from);
  });
  expect(positions).toEqual([state.doc.line(2).from]);
});

test('Source Mode removes media decorations without changing Markdown or selection', () => {
  const field = blockMedia(loader);
  const mode = new Compartment();
  let state = EditorState.create({
    doc: '![Video](./clip.mp4)',
    selection: { anchor: 4 },
    extensions: [markdown(), mode.of(field)],
  });
  expect(state.field(field).size).toBe(1);
  state = state.update({ effects: mode.reconfigure([]) }).state;
  expect(state.field(field, false)).toBeUndefined();
  expect(state.doc.toString()).toBe('![Video](./clip.mp4)');
  expect(state.selection.main.head).toBe(4);
});

test('media widget identity tracks destination, label and kind', () => {
  const Widget = mediaWidgetType(loader);
  const video = new Widget('./clip.mp4', 'Video', 'video');
  expect(video.eq(new Widget('./clip.mp4', 'Video', 'video'))).toBe(true);
  expect(video.eq(new Widget('./other.mp4', 'Video', 'video'))).toBe(false);
  expect(video.eq(new Widget('./clip.mp4', 'Other', 'video'))).toBe(false);
  expect(video.eq(new Widget('./clip.mp4', 'Video', 'audio'))).toBe(false);
});

function fakeDocument() {
  const players: Array<Record<string, unknown>> = [];
  vi.stubGlobal('document', {
    createElement(tag: string) {
      const attributes = new Map<string, string>();
      const element = {
        tag,
        children: [] as object[],
        textContent: '',
        className: '',
        classList: { add: vi.fn(), contains: vi.fn(() => true) },
        listeners: new Map<string, () => void>(),
        addEventListener(name: string, listener: () => void) {
          this.listeners.set(name, listener);
        },
        setAttribute(name: string, value: string) {
          attributes.set(name, value);
        },
        getAttribute(name: string) {
          return attributes.get(name);
        },
        removeAttribute(name: string) {
          attributes.delete(name);
        },
        append(...children: object[]) {
          this.children.push(...children);
        },
        replaceChildren(...children: object[]) {
          this.children = children;
        },
        remove: vi.fn(),
        pause: vi.fn(),
        load: vi.fn(),
      };
      if (tag === 'video' || tag === 'audio') players.push(element);
      return element;
    },
  });
  return players;
}

test.each([
  ['video', 'video/mp4'],
  ['audio', 'audio/wav'],
] as const)(
  'renders native %s controls and pauses/releases on destruction',
  async (kind, mime) => {
    const players = fakeDocument();
    try {
      const release = vi.fn();
      const Widget = mediaWidgetType({
        load: () => Promise.resolve({ url: 'blob:trusted', mime, release }),
      });
      const widget = new Widget('clip', 'Accessible label', kind);
      const dom = widget.toDOM();
      await Promise.resolve();
      const player = players[0];
      expect(player.tag).toBe(kind);
      expect(player.controls).toBe(true);
      expect(player.preload).toBe('metadata');
      expect(player.src).toBe('blob:trusted');
      expect(
        (player.getAttribute as (name: string) => string | undefined)(
          'aria-label'
        )
      ).toBe('Accessible label');
      widget.destroy(dom);
      widget.destroy(dom);
      expect(player.pause).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

test('failed or late media leaves the Markdown link available and releases late bytes', async () => {
  fakeDocument();
  try {
    let reply!: (value: {
      url: string;
      mime: 'video/mp4';
      release(): void;
    }) => void;
    const release = vi.fn();
    const Widget = mediaWidgetType({
      load: () =>
        new Promise(resolve => {
          reply = resolve;
        }),
    });
    const widget = new Widget('clip.mp4', 'Video', 'video');
    const dom = widget.toDOM();
    widget.destroy(dom);
    reply({ url: 'blob:late', mime: 'video/mp4', release });
    await Promise.resolve();
    expect(release).toHaveBeenCalledOnce();
    expect((dom as unknown as { children: unknown[] }).children).toHaveLength(
      1
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test('oversized media shows a text fallback without a broken player', async () => {
  const players = fakeDocument();
  try {
    const Widget = mediaWidgetType({
      load: () => Promise.reject({ code: 'FILE_TOO_LARGE' }),
    });
    const dom = widgetDOM(new Widget('./large.mp4', 'Large video', 'video'));
    await Promise.resolve();
    const content = dom.children[0] as { textContent: string };
    expect(content.textContent).toContain('5 MiB');
    expect(players).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('native decoder error releases the URL and retains a readable fallback', async () => {
  const players = fakeDocument();
  try {
    const release = vi.fn();
    const Widget = mediaWidgetType({
      load: () =>
        Promise.resolve({ url: 'blob:invalid', mime: 'video/mp4', release }),
    });
    const widget = new Widget('./invalid.mp4', 'Invalid video', 'video');
    const dom = widgetDOM(widget);
    await Promise.resolve();
    (players[0].onerror as () => void)();
    expect(release).toHaveBeenCalledOnce();
    expect((dom.children[0] as { textContent: string }).textContent).toContain(
      'cannot be played'
    );
    widget.destroy(dom as unknown as HTMLElement);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(['audio', 'video'] as const)(
  'clicking a failed %s embed selects its original source',
  async kind => {
    fakeDocument();
    try {
      const source =
        kind === 'audio' ? '![Audio](./missing.mp3)' : '![[./missing.mp4]]';
      const state = EditorState.create({ doc: source });
      const dispatch = vi.fn();
      const view = {
        state,
        posAtDOM: () => 0,
        dispatch,
        focus: vi.fn(),
        requestMeasure: vi.fn(),
      } as unknown as EditorView;
      const Widget = mediaWidgetType({
        load: () => Promise.reject({ code: 'NOT_FOUND' }),
      });
      const dom = new Widget('./missing', kind, kind, source).toDOM(
        view
      ) as unknown as { listeners: Map<string, () => void> };
      await Promise.resolve();
      dom.listeners.get('click')?.();
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0].selection.anchor).toBe(2);
      expect(state.doc.toString()).toBe(source);
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

function widgetDOM(widget: InstanceType<ReturnType<typeof mediaWidgetType>>) {
  return widget.toDOM() as unknown as { children: object[] };
}
