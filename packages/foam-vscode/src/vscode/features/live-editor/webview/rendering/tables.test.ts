import { EditorState } from '@codemirror/state';
import { expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { TextPosition } from '../../shared/protocol';
import { createEditor, previewMode } from '../editor';
import { parseGfmTable, scanTables } from './tables';

async function withEditor(
  doc: string,
  run: (
    editor: ReturnType<typeof createEditor>,
    openLink: ReturnType<typeof vi.fn>
  ) => Promise<void>
): Promise<void> {
  const domWindow = new Window();
  vi.stubGlobal('document', domWindow.document);
  vi.stubGlobal('window', domWindow);
  vi.stubGlobal('MutationObserver', domWindow.MutationObserver);
  vi.stubGlobal(
    'requestAnimationFrame',
    domWindow.requestAnimationFrame.bind(domWindow)
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    domWindow.cancelAnimationFrame.bind(domWindow)
  );
  const openLink = vi.fn();
  const editor = createEditor(
    domWindow.document.body as unknown as HTMLElement,
    doc,
    () => {},
    async () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    openLink as (position: TextPosition) => void
  );
  try {
    await run(editor, openLink);
  } finally {
    editor.view.destroy();
    vi.unstubAllGlobals();
    await domWindow.happyDOM.close();
  }
}

test('parses GFM table alignments, escaped pipes, code pipes, and aliased wikilinks', () => {
  const raw = [
    '| Left | Center | Right | Def |',
    '|:---|:---:|---:|---|',
    '| **Bold** \\| pipe | `a|b` `-42` | [[sample-note|Sample]] | [[sample-note\\|Esc]] #tag |',
  ].join('\n');

  const table = parseGfmTable(raw, 0);
  expect(table).toBeDefined();
  expect(table?.alignments).toEqual(['left', 'center', 'right', 'left']);
  expect(table?.header.map(cell => cell.raw)).toEqual([
    'Left',
    'Center',
    'Right',
    'Def',
  ]);
  expect(table?.rows).toHaveLength(1);
  expect(table?.rows[0].map(cell => cell.raw)).toEqual([
    '**Bold** \\| pipe',
    '`a|b` `-42`',
    '[[sample-note|Sample]]',
    '[[sample-note\\|Esc]] #tag',
  ]);

  const fenced = ['```md', raw, '```'].join('\n');
  const fencedState = EditorState.create({
    doc: fenced,
    extensions: previewMode,
  });
  expect(scanTables(fencedState)).toEqual([]);

  expect(parseGfmTable('| A | B |\n| just text |', 0)).toBeUndefined();
  expect(parseGfmTable('| A | B |\n|---|\n| 1 | 2 |', 0)).toBeUndefined();
  expect(
    parseGfmTable('| A | B |\n|---x---|---|\n| 1 | 2 |', 0)
  ).toBeUndefined();
  expect(parseGfmTable('| Only Header |', 0)).toBeUndefined();
});

test('renders safe GFM table DOM with alignment, inline formatting, XSS safety, and link click handling', async () => {
  const doc = [
    '| Left | Center | Right | Def |',
    '|:---|:---:|---:|---|',
    '| **Bold** *it* ~~no~~ | `a|b` `-42` | [[sample-note|Sample]] | [Docs](docs.md) #tag <img src=x onerror=alert(1)> |',
    '',
    'End',
  ].join('\n');

  await withEditor(doc, async ({ view }, openLink) => {
    view.dispatch({ selection: { anchor: doc.length } });

    const block = view.contentDOM.querySelector('.foam-table-block');
    expect(block).not.toBeNull();
    expect(block?.querySelector('.foam-table-source-button')).toBeNull();

    const table = block?.querySelector('.foam-table-scroll > table.foam-table');
    expect(table).not.toBeNull();
    const ths = [...(table?.querySelectorAll('thead th') ?? [])];
    expect(ths.map(el => (el as HTMLElement).style.textAlign)).toEqual([
      'left',
      'center',
      'right',
      'left',
    ]);
    const tds = [...(table?.querySelectorAll('tbody td') ?? [])];
    expect(tds.map(el => (el as HTMLElement).style.textAlign)).toEqual([
      'left',
      'center',
      'right',
      'left',
    ]);

    expect(tds[0].querySelector('strong.foam-strong')?.textContent).toBe(
      'Bold'
    );
    expect(tds[0].querySelector('em.foam-emphasis')?.textContent).toBe('it');
    expect(tds[0].querySelector('s.foam-strikethrough')?.textContent).toBe(
      'no'
    );
    expect(
      [...tds[1].querySelectorAll('code.foam-inline-code')].map(
        n => n.textContent
      )
    ).toEqual(['a|b', '-42']);
    const wikilink = tds[2].querySelector('.foam-wikilink') as HTMLElement;
    expect(wikilink.textContent).toBe('Sample');
    const mdLink = tds[3].querySelector('.foam-link') as HTMLElement;
    expect(mdLink.textContent).toBe('Docs');
    expect(tds[3].querySelector('.foam-tag')?.textContent).toBe('#tag');
    // Raw HTML is rendered inertly as text, never parsed into an <img> element
    expect(tds[3].querySelector('img')).toBeNull();
    expect(tds[3].textContent).toContain('<img src=x onerror=alert(1)>');

    // Clicking a wikilink or Markdown link inside a cell calls openLink with exact document position and keeps table rendered
    wikilink.dispatchEvent(
      new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      }) as unknown as MouseEvent
    );
    mdLink.dispatchEvent(
      new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      }) as unknown as MouseEvent
    );
    const expectedLine2 = doc.split('\n')[2];
    expect(openLink).toHaveBeenCalledTimes(2);
    expect(openLink).toHaveBeenNthCalledWith(1, {
      line: 2,
      character: expectedLine2.indexOf('[[sample-note|Sample]]'),
    });
    expect(openLink).toHaveBeenNthCalledWith(2, {
      line: 2,
      character: expectedLine2.indexOf('[Docs](docs.md)'),
    });
    expect(view.contentDOM.querySelector('.foam-table-block')).not.toBeNull();
  });
});

test('keeps tables rendered on cell click and cursor selection in Live Preview and isolates Source Mode', async () => {
  const doc = ['| A | B |', '|---|---|', '| 1 | 2 |', '', 'After'].join('\n');

  await withEditor(doc, async editor => {
    const { view } = editor;
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      1
    );
    expect(
      view.contentDOM.querySelectorAll('.foam-table-source-button')
    ).toHaveLength(0);

    // Click non-link cell -> stays rendered (does NOT reveal raw syntax)
    const cell = view.contentDOM.querySelector('tbody td') as HTMLElement;
    cell.dispatchEvent(
      new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      }) as unknown as MouseEvent
    );
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      1
    );
    expect(view.contentDOM.textContent).not.toContain('| A | B |');

    // Move cursor and range selection inside table -> stays rendered in Live Preview
    view.dispatch({ selection: { anchor: 5 } });
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      1
    );
    view.dispatch({ selection: { anchor: 2, head: 18 } });
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      1
    );
    expect(view.contentDOM.textContent).not.toContain('| A | B |');

    // Switch to Source Mode -> zero table widgets and raw pipe Markdown visible
    editor.setLivePreview(false, true);
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      0
    );
    expect(view.contentDOM.textContent).toContain('| A | B |');
    expect(view.state.doc.toString()).toBe(doc);
  });
});

test('keeps malformed tables inert as raw Markdown without crashing', async () => {
  const doc = ['| Broken | Table |', '| not a delimiter |', '', 'End'].join(
    '\n'
  );
  await withEditor(doc, async ({ view }) => {
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.contentDOM.querySelectorAll('.foam-table-block')).toHaveLength(
      0
    );
    expect(view.contentDOM.textContent).toContain('| Broken | Table |');
  });
});
