import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { expect, test, vi } from 'vitest';
import type { ImageResourceHandle } from '../image-resources';
import { previewDecorations } from './decorations';
import { imageWidgetType } from './image-widget';
import { imageFailureMessage } from './image-widget';
import { readInlineImage } from './images';
import { imageSyntax, showImageSyntax } from './image-syntax';

function fakeDocument() {
  vi.stubGlobal('document', {
    createElement(tag: string) {
      return {
        tag,
        classList: { contains: () => false },
        addEventListener: () => {},
        setAttribute: () => {},
        textContent: '',
        children: [] as Array<{
          tag: string;
          querySelector(selector: string): unknown;
        }>,
        append(...children: typeof this.children) {
          this.children.push(...children);
        },
        replaceChildren(...children: typeof this.children) {
          this.children = children;
          this.textContent = '';
        },
        querySelector(selector: string): unknown {
          for (const child of this.children) {
            if (child.tag === selector) return child;
            const nested = child.querySelector(selector);
            if (nested) return nested;
          }
          return null;
        },
      };
    },
  });
}

class StubImage extends WidgetType {
  constructor(readonly destination: string, readonly alt: string) {
    super();
  }
  toDOM() {
    return document.createElement('span');
  }
}

function stateWithImage(anchor = 0) {
  return EditorState.create({
    doc: 'Before ![photo](./images/photo.png) after',
    selection: { anchor },
    extensions: [markdown()],
  });
}

test('reads the single-line Lezer Image range and raw destination', () => {
  const state = stateWithImage();
  let image;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'Image') image = readInlineImage(state, node.node);
    },
  });
  expect(image).toEqual({
    from: 7,
    to: 35,
    alt: 'photo',
    destination: './images/photo.png',
  });
});

test('keeps an inline image visible when its Markdown range is selected', () => {
  const plain = stateWithImage();
  const ranges = [{ from: 0, to: plain.doc.length }];
  const decorations = previewDecorations(plain, ranges, undefined, StubImage);
  const found: Array<[number, number, unknown]> = [];
  decorations.between(0, plain.doc.length, (from, to, value) => {
    if (value.spec.widget) found.push([from, to, value.spec.widget]);
  });
  expect(found).toHaveLength(1);
  expect(found[0].slice(0, 2)).toEqual([7, 35]);
  expect(found[0][2]).toMatchObject({
    destination: './images/photo.png',
    alt: 'photo',
  });
  const selected = stateWithImage(15);
  const revealed = previewDecorations(selected, ranges, undefined, StubImage);
  const selectedWidgets: unknown[] = [];
  revealed.between(0, selected.doc.length, (_from, _to, value) => {
    if (value.spec.widget) selectedWidgets.push(value.spec.widget);
  });
  expect(selectedWidgets).toHaveLength(1);
});

test('explicit inline toggle keeps source editable and adds an image after it', () => {
  const initial = EditorState.create({
    doc: 'Before ![Photo](./photo.png) after',
    extensions: [markdown(), imageSyntax],
  });
  const from = 7;
  const to = initial.doc.toString().indexOf(')') + 1;
  const state = initial.update({
    effects: showImageSyntax.of({ from, to }),
  }).state;
  const decorations = previewDecorations(
    state,
    [{ from: 0, to: state.doc.length }],
    undefined,
    StubImage
  );
  const positions: Array<[number, number]> = [];
  decorations.between(0, state.doc.length, (start, end, value) => {
    if (value.spec.widget) positions.push([start, end]);
  });
  expect(positions).toEqual([[to, to]]);
  expect(state.doc.toString()).toBe('Before ![Photo](./photo.png) after');
});

test('image widget loads a Blob URL and releases it on destruction', async () => {
  fakeDocument();
  try {
    const release = vi.fn();
    const load = vi.fn().mockResolvedValue({
      url: 'blob:trusted',
      mime: 'image/png',
      release,
    });
    const Image = imageWidgetType({ load });
    const widget = new Image('photo.png', 'Photo');
    expect(widget.eq(new Image('photo.png', 'Photo'))).toBe(true);
    expect(widget.eq(new Image('other.png', 'Photo'))).toBe(false);
    expect(widget.eq(new Image('photo.png', 'Other'))).toBe(false);
    const dom = widget.toDOM();
    expect(dom.textContent).toContain('Loading');
    await Promise.resolve();
    const img = dom.querySelector('img')!;
    expect(img.src).toBe('blob:trusted');
    expect(img.alt).toBe('Photo');
    expect(img.draggable).toBe(false);
    expect(img.tabIndex).toBe(-1);
    widget.destroy(dom);
    widget.destroy(dom);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('destroyed image widget ignores and releases a late response', async () => {
  fakeDocument();
  try {
    let reply!: (value: ImageResourceHandle) => void;
    const release = vi.fn();
    const Image = imageWidgetType({
      load: () => new Promise(resolve => (reply = resolve)),
    });
    const widget = new Image('photo.png', 'Photo');
    const dom = widget.toDOM();
    widget.destroy(dom);
    reply({ url: 'blob:late', mime: 'image/png', release });
    await Promise.resolve();
    expect(dom.querySelector('img')).toBeNull();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('image decode failure shows fallback and releases the Blob URL', async () => {
  fakeDocument();
  try {
    const release = vi.fn();
    const Image = imageWidgetType({
      load: () =>
        Promise.resolve({ url: 'blob:bad', mime: 'image/png', release }),
    });
    const widget = new Image('bad.png', 'Broken');
    const dom = widget.toDOM();
    await Promise.resolve();
    const img = dom.querySelector('img') as HTMLImageElement;
    img.onerror?.(new Event('error'));
    expect(dom.textContent).toBe('Image could not be displayed.');
    widget.destroy(dom);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  ['NOT_FOUND', '"./images/not-found.png" could not be found.'],
  ['OUTSIDE_WORKSPACE', 'Image is outside this workspace.'],
  ['UNSUPPORTED_SCHEME', 'Image source is not supported.'],
  ['UNSUPPORTED_TYPE', 'Image format is not supported.'],
  ['FILE_TOO_LARGE', 'Image exceeds the 1 MiB limit.'],
])('shows a safe fallback for %s', (code, expected) => {
  expect(imageFailureMessage('./images/not-found.png', { code })).toBe(
    expected
  );
});
