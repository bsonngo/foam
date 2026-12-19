import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { expect, test } from 'vitest';
import { blockImages } from './block-images';
import { previewDecorations } from './decorations';
import { hideImageSyntax, imageSyntax, showImageSyntax } from './image-syntax';

const loader = {
  load: async () => ({
    url: 'blob:test',
    mime: 'image/png' as const,
    release() {},
  }),
};

function ranges(field: ReturnType<typeof blockImages>, state: EditorState) {
  const result: Array<[number, number]> = [];
  state.field(field).visible.between(0, state.doc.length, (from, to) => {
    result.push([from, to]);
  });
  return result;
}

test('standalone images become block ranges while inline images remain inline', () => {
  const field = blockImages(loader);
  const state = EditorState.create({
    doc: 'Intro\n![Block](./block.png)\nText ![Inline](./inline.png) end\n',
    extensions: [markdown(), imageSyntax, field],
  });
  expect(ranges(field, state)).toEqual([[6, 27]]);
  const inline = previewDecorations(
    state,
    [{ from: 0, to: state.doc.length }],
    undefined,
    class extends WidgetType {
      toDOM(): HTMLElement {
        throw new Error('not mounted');
      }
    }
  );
  const widgets: Array<[number, number]> = [];
  inline.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.widget) widgets.push([from, to]);
  });
  expect(widgets).toHaveLength(1);
});

test('selection reveals one block image source and restores its replacement on exit', () => {
  const field = blockImages(loader);
  let state = EditorState.create({
    doc: 'Text\n![Photo](./photo.png)\n',
    extensions: [markdown(), imageSyntax, field],
  });
  expect(ranges(field, state)).toHaveLength(1);
  state = state.update({ selection: { anchor: 10 } }).state;
  const from = state.doc.line(2).from;
  const to = state.doc.line(2).to;
  expect(ranges(field, state)).toEqual([[to, to]]);
  state = state.update({ effects: showImageSyntax.of({ from, to }) }).state;
  expect(ranges(field, state)).toEqual([[to, to]]);
  state = state.update({ selection: { anchor: 0 } }).state;
  expect(ranges(field, state)).toEqual([[from, to]]);
  state = state.update({ effects: hideImageSyntax.of(null) }).state;
  expect(ranges(field, state)).toEqual([[from, to]]);
});

test('document edits remap and update nearby block image ranges', () => {
  const field = blockImages(loader);
  let state = EditorState.create({
    doc: 'Intro\n![Photo](./photo.png)\n',
    extensions: [markdown(), imageSyntax, field],
  });
  const original = ranges(field, state);
  state = state.update({ changes: { from: 0, insert: 'Before\n' } }).state;
  expect(ranges(field, state)).toEqual(
    original.map(([from, to]) => [from + 7, to + 7])
  );
  const line = state.doc.line(3);
  state = state.update({
    changes: { from: line.from, to: line.to, insert: 'plain' },
  }).state;
  expect(ranges(field, state)).toEqual([]);
});

test('selection on a 10,000-line document leaves candidates unchanged', () => {
  const field = blockImages(loader);
  let state = EditorState.create({
    doc: `${'ordinary line\n'.repeat(9999)}![Photo](./photo.png)`,
    extensions: [markdown(), imageSyntax, field],
  });
  const candidates = state.field(field).candidates;
  expect(candidates.size).toBe(1);
  state = state.update({ selection: { anchor: 5 } }).state;
  expect(state.field(field).candidates).toBe(candidates);
});
