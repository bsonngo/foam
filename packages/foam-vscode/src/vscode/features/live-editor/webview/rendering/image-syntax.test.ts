import { markdown } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { expect, test } from 'vitest';
import {
  hideImageSyntax,
  imageSyntax,
  isImageSyntaxShown,
  showImageSyntax,
} from './image-syntax';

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
  const beforeSelection = state.field(imageSyntax);
  state = state.update({ selection: { anchor: second.from } }).state;
  expect(state.field(imageSyntax)).toBe(beforeSelection);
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

test('multiple selection ranges do not change per-image syntax state', () => {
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
  const toggles = state.field(imageSyntax);
  state = state.update({
    selection: EditorSelection.create([
      EditorSelection.range(0, 20),
      EditorSelection.range(25, doc.length),
    ]),
  }).state;
  expect(state.field(imageSyntax)).toBe(toggles);
  expect(isImageSyntaxShown(state, first.from, first.to)).toBe(true);
});
