import { markdown } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { expect, test } from 'vitest';
import {
  hideImageSyntax,
  imageSyntax,
  isImageSyntaxShown,
  showImageSyntax,
} from './image-syntax';
import { mediaEmbedSyntax } from './media';

test('selection reveals only the chosen image or media embed and hides it on exit', () => {
  const doc =
    'Text ![Photo](./photo.png) end\n![Audio](./sound.mp3)\n![[./clip.mp4]]\n';
  let state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: mediaEmbedSyntax }), imageSyntax],
  });
  const spans = [
    '![Photo](./photo.png)',
    '![Audio](./sound.mp3)',
    '![[./clip.mp4]]',
  ].map(source => ({
    from: doc.indexOf(source),
    to: doc.indexOf(source) + source.length,
  }));
  for (const span of spans) {
    state = state.update({ selection: { anchor: span.from + 3 } }).state;
    expect(
      isImageSyntaxShown(state, span.from, span.to),
      doc.slice(span.from, span.to)
    ).toBe(true);
    expect(state.field(imageSyntax).size).toBe(1);
  }
  state = state.update({ selection: { anchor: 0 } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
  expect(state.doc.toString()).toBe(doc);
});

test('ordinary text selection that does not intersect an image leaves rendering alone', () => {
  const doc = 'Before ![Photo](./photo.png) after';
  const from = doc.indexOf('![Photo]');
  let state = EditorState.create({
    doc,
    extensions: [markdown(), imageSyntax],
  });
  const empty = state.field(imageSyntax);
  state = state.update({ selection: { anchor: 0, head: from } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
  expect(state.field(imageSyntax)).toBe(empty);
  state = state.update({ selection: { anchor: from - 1, head: 0 } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
});

test('forward and reverse selections reveal an intersected image, including boundary cases', () => {
  const doc = 'Before ![Photo](./photo.png) after';
  const from = doc.indexOf('![Photo]');
  const to = from + '![Photo](./photo.png)'.length;
  let state = EditorState.create({
    doc,
    extensions: [markdown(), imageSyntax],
  });
  state = state.update({ selection: { anchor: 0, head: from + 2 } }).state;
  expect(isImageSyntaxShown(state, from, to)).toBe(true);
  state = state.update({ selection: { anchor: to + 2, head: to - 1 } }).state;
  expect(isImageSyntaxShown(state, from, to)).toBe(true);
  state = state.update({ selection: { anchor: from - 2, head: from } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
  state = state.update({ selection: { anchor: to, head: to + 2 } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
});

test('one selection reveals every intersected image and media element', () => {
  const doc = '![Photo](./photo.png)\n![Video](./clip.mp4)\n![[./song.mp3]]\n';
  const spans = [
    '![Photo](./photo.png)',
    '![Video](./clip.mp4)',
    '![[./song.mp3]]',
  ].map(source => ({
    from: doc.indexOf(source),
    to: doc.indexOf(source) + source.length,
  }));
  let state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: mediaEmbedSyntax }), imageSyntax],
  });
  state = state.update({
    selection: { anchor: spans[2].to, head: spans[0].from },
  }).state;
  for (const span of spans)
    expect(isImageSyntaxShown(state, span.from, span.to)).toBe(true);
  expect(state.selection.main.anchor).toBe(spans[2].to);
  expect(state.selection.main.head).toBe(spans[0].from);
});

test('selecting a media link reveals its Markdown while a caret keeps it clickable', () => {
  const doc = 'Before [Audio](./song.mp3) after';
  const from = doc.indexOf('[Audio]');
  const to = from + '[Audio](./song.mp3)'.length;
  let state = EditorState.create({
    doc,
    extensions: [markdown(), imageSyntax],
  });
  state = state.update({ selection: { anchor: from + 1 } }).state;
  expect(isImageSyntaxShown(state, from, to)).toBe(false);
  state = state.update({
    selection: { anchor: from + 1, head: from + 4 },
  }).state;
  expect(isImageSyntaxShown(state, from, to)).toBe(true);
  state = state.update({ selection: { anchor: 0 } }).state;
  expect(state.field(imageSyntax).size).toBe(0);
});

test('the revealed source survives edits in its range and closes explicitly', () => {
  const doc = 'Intro\n![One](./one.png)\n![Two](./two.png)\n';
  let state = EditorState.create({
    doc,
    extensions: [markdown(), imageSyntax],
  });
  const first = {
    from: doc.indexOf('![One]'),
    to: doc.indexOf('![One]') + '![One](./one.png)'.length,
  };
  const second = {
    from: doc.indexOf('![Two]'),
    to: doc.indexOf('![Two]') + '![Two](./two.png)'.length,
  };
  state = state.update({ effects: showImageSyntax.of(first) }).state;
  expect(isImageSyntaxShown(state, first.from, first.to)).toBe(true);
  expect(isImageSyntaxShown(state, second.from, second.to)).toBe(false);
  state = state.update({ selection: { anchor: first.from + 3 } }).state;
  expect(isImageSyntaxShown(state, first.from, first.to)).toBe(true);
  state = state.update({ changes: { from: 0, insert: 'Prefix\n' } }).state;
  expect(isImageSyntaxShown(state, first.from + 7, first.to + 7)).toBe(true);
  state = state.update({
    changes: { from: first.from + 9, insert: 'Edited ' },
  }).state;
  expect(isImageSyntaxShown(state, first.from + 7, first.to + 14)).toBe(true);
  state = state.update({
    effects: hideImageSyntax.of(null),
  }).state;
  expect(isImageSyntaxShown(state, first.from + 7, first.to + 14)).toBe(false);
});

test('multiple selection ranges reveal each intersected image source', () => {
  const doc = 'Before ![One](./one.png) and ![Two](./two.png) after';
  let state = EditorState.create({
    doc,
    extensions: [
      markdown(),
      imageSyntax,
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  const first = {
    from: doc.indexOf('![One]'),
    to: doc.indexOf('![One]') + '![One](./one.png)'.length,
  };
  state = state.update({ effects: showImageSyntax.of(first) }).state;
  state = state.update({
    selection: EditorSelection.create([
      EditorSelection.range(0, 20),
      EditorSelection.range(25, doc.length),
    ]),
  }).state;
  expect(state.field(imageSyntax).size).toBe(2);
});
