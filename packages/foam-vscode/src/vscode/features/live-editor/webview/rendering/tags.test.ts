import { EditorState } from '@codemirror/state';
import { expect, test } from 'vitest';
import { previewMode, sourceMode } from '../editor';
import { previewDecorations } from './decorations';

function tagTexts(doc: string, mode = previewMode): string[] {
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [mode],
  });
  const decorations = previewDecorations(state, [
    { from: 0, to: state.doc.length },
  ]);
  const found: string[] = [];
  decorations.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.class === 'foam-tag') {
      found.push(state.sliceDoc(from, to));
    }
  });
  return found;
}

test('marks inline tags with foam-tag class in Live Preview', () => {
  const doc = [
    '#tag at start of line',
    'Body with #Very-important and #nested/tag_1 tags.',
    'Boundaries: (#paren), {#brace}, #comma, #semi; #colon.',
    'Unicode tag #tiếng-việt end.',
  ].join('\n');

  expect(tagTexts(doc)).toEqual([
    '#tag',
    '#Very-important',
    '#nested/tag_1',
    '#paren',
    '#brace',
    '#comma',
    '#semi',
    '#colon',
    '#tiếng-việt',
  ]);
});

test('does not mark tags in Source Mode', () => {
  const doc = 'Body with #tag and #nested/tag_1.';
  expect(tagTexts(doc, sourceMode)).toEqual([]);
});

test('excludes tags inside code, URLs, headings, links, math, and numeric/hex tokens', () => {
  const doc = [
    '# Heading',
    '## Heading with #not-a-tag',
    '',
    '```ts',
    'const x = "#not-a-tag";',
    '#also-not-a-tag',
    '```',
    '',
    '    #indented-code-tag',
    '',
    'Inline code `#inline-code-tag` here.',
    'URL https://example.com/page#anchor and https://example.com/#root-anchor here.',
    'Links [[note#heading]], [[note#^block]], [label](note.md#frag), and [#not-a-tag](https://example.com).',
    'Math $#math-tag$ and $$#display-math-tag$$.',
    'Numbers and hex: #123 #fff #a1b2c3 #AABBCC #12345678.',
    'Escaped \\#escaped and word-attached foo#bar.',
    'Trailing bare # hash and valid #real-tag.',
  ].join('\n');

  expect(tagTexts(doc)).toEqual(['#real-tag']);
});
