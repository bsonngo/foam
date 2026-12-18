import { expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import { createEditor } from '../editor';
import { parseCalloutHeader } from './callouts';

async function withEditor(
  doc: string,
  run: (editor: ReturnType<typeof createEditor>) => Promise<void>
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
  const editor = createEditor(
    domWindow.document.body as unknown as HTMLElement,
    doc,
    () => {},
    async () => {}
  );
  try {
    await run(editor);
  } finally {
    editor.view.destroy();
    vi.unstubAllGlobals();
    await domWindow.happyDOM.close();
  }
}

test('parses supported callout types, aliases, custom titles, fallbacks, and ignores plain quotes', () => {
  expect(parseCalloutHeader('> [!note]')).toMatchObject({
    tone: 'note',
    icon: 'pencil',
    defaultTitle: 'Note',
    hasCustomTitle: false,
  });

  expect(parseCalloutHeader('> [!tip] Mẹo nhanh')).toMatchObject({
    tone: 'tip',
    icon: 'flame',
    defaultTitle: 'Tip',
    hasCustomTitle: true,
    prefixTo: 9,
    titleFrom: 9,
    titleTo: 18,
  });

  expect(parseCalloutHeader('> [!TIP]+ Mẹo nhanh')).toMatchObject({
    tone: 'tip',
    icon: 'flame',
    defaultTitle: 'Tip',
    hasCustomTitle: true,
    prefixTo: 10,
    titleFrom: 10,
    titleTo: 19,
  });

  expect(parseCalloutHeader('> [!info]')).toMatchObject({ tone: 'info' });
  expect(parseCalloutHeader('> [!todo]')).toMatchObject({ tone: 'info' });
  expect(parseCalloutHeader('> [!hint]')).toMatchObject({ tone: 'tip' });
  expect(parseCalloutHeader('> [!important]')).toMatchObject({ tone: 'tip' });
  expect(parseCalloutHeader('> [!success]')).toMatchObject({ tone: 'success' });
  expect(parseCalloutHeader('> [!check]')).toMatchObject({ tone: 'success' });
  expect(parseCalloutHeader('> [!done]')).toMatchObject({ tone: 'success' });
  expect(parseCalloutHeader('> [!warning]')).toMatchObject({ tone: 'warning' });
  expect(parseCalloutHeader('> [!caution]')).toMatchObject({ tone: 'warning' });
  expect(parseCalloutHeader('> [!attention]')).toMatchObject({
    tone: 'warning',
  });
  expect(parseCalloutHeader('> [!danger]')).toMatchObject({ tone: 'danger' });
  expect(parseCalloutHeader('> [!error]')).toMatchObject({ tone: 'danger' });
  expect(parseCalloutHeader('> [!fail]')).toMatchObject({ tone: 'danger' });
  expect(parseCalloutHeader('> [!failure]')).toMatchObject({ tone: 'danger' });
  expect(parseCalloutHeader('> [!missing]')).toMatchObject({ tone: 'danger' });
  expect(parseCalloutHeader('> [!bug]')).toMatchObject({
    tone: 'danger',
    icon: 'bug',
  });
  expect(parseCalloutHeader('> [!question]')).toMatchObject({
    tone: 'question',
  });
  expect(parseCalloutHeader('> [!help]')).toMatchObject({ tone: 'question' });
  expect(parseCalloutHeader('> [!faq]')).toMatchObject({ tone: 'question' });
  expect(parseCalloutHeader('> [!abstract]')).toMatchObject({
    tone: 'abstract',
  });
  expect(parseCalloutHeader('> [!summary]')).toMatchObject({
    tone: 'abstract',
  });
  expect(parseCalloutHeader('> [!tldr]')).toMatchObject({ tone: 'abstract' });
  expect(parseCalloutHeader('> [!example]')).toMatchObject({ tone: 'example' });
  expect(parseCalloutHeader('> [!quote]')).toMatchObject({ tone: 'quote' });
  expect(parseCalloutHeader('> [!cite]')).toMatchObject({ tone: 'quote' });

  expect(parseCalloutHeader('> [!custom]')).toMatchObject({
    tone: 'note',
    icon: 'pencil',
    defaultTitle: 'Custom',
    hasCustomTitle: false,
  });

  expect(parseCalloutHeader('> normal blockquote')).toBeUndefined();
  expect(parseCalloutHeader('> [!note]nospace')).toBeUndefined();
});

test('renders callout line classes, inline SVG icons, custom title formatting, and preserves plain blockquotes', async () => {
  const doc = [
    '> [!tip] Mẹo **nhanh**',
    '> Body with **bold**, `code`, [[target]], and #tag',
    '',
    '> [!note]',
    '',
    '> plain quote',
    '',
    'End',
  ].join('\n');

  await withEditor(doc, async ({ view }) => {
    view.dispatch({ selection: { anchor: doc.length } });
    const lines = [
      ...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line'),
    ];

    // Multi-line tip callout header (line 0)
    expect(lines[0].classList.contains('foam-callout-line')).toBe(true);
    expect(lines[0].classList.contains('foam-callout-tone-tip')).toBe(true);
    expect(lines[0].classList.contains('foam-callout-header')).toBe(true);
    expect(lines[0].classList.contains('foam-callout-first')).toBe(true);
    expect(lines[0].classList.contains('foam-callout-last')).toBe(false);
    expect(lines[0].classList.contains('foam-quote-line')).toBe(false);

    const tipBadge = lines[0].querySelector('.foam-callout-title-badge');
    expect(tipBadge).not.toBeNull();
    const tipSvg = tipBadge?.querySelector('svg');
    expect(tipSvg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(tipSvg?.getAttribute('width')).toBe('16');
    expect(tipSvg?.getAttribute('height')).toBe('16');
    expect(tipSvg?.getAttribute('aria-hidden')).toBe('true');
    // Custom title stays in the document with bold mark + inner strong formatting
    expect(tipBadge?.textContent).toBe('');
    expect(
      lines[0].querySelector('.foam-callout-title-text')?.textContent
    ).toContain('Mẹo');
    expect(lines[0].querySelector('.foam-strong')?.textContent).toBe('nhanh');

    // Multi-line tip callout body (line 1)
    expect(lines[1].classList.contains('foam-callout-line')).toBe(true);
    expect(lines[1].classList.contains('foam-callout-tone-tip')).toBe(true);
    expect(lines[1].classList.contains('foam-callout-header')).toBe(false);
    expect(lines[1].classList.contains('foam-callout-first')).toBe(false);
    expect(lines[1].classList.contains('foam-callout-last')).toBe(true);
    expect(lines[1].classList.contains('foam-quote-line')).toBe(false);
    expect(lines[1].querySelector('.foam-strong')?.textContent).toBe('bold');
    expect(lines[1].querySelector('.foam-inline-code')?.textContent).toBe(
      'code'
    );
    expect(lines[1].querySelector('.foam-wikilink')?.textContent).toBe(
      'target'
    );
    expect(lines[1].querySelector('.foam-tag')?.textContent).toBe('#tag');

    // 1-line note callout (line 3)
    expect(lines[3].classList.contains('foam-callout-line')).toBe(true);
    expect(lines[3].classList.contains('foam-callout-tone-note')).toBe(true);
    expect(lines[3].classList.contains('foam-callout-header')).toBe(true);
    expect(lines[3].classList.contains('foam-callout-first')).toBe(true);
    expect(lines[3].classList.contains('foam-callout-last')).toBe(true);
    expect(lines[3].classList.contains('foam-quote-line')).toBe(false);
    expect(
      lines[3].querySelector('.foam-callout-title-badge')?.textContent
    ).toBe('Note');
    expect(
      lines[3].querySelector('.foam-callout-title-badge svg')
    ).not.toBeNull();

    // Plain blockquote (line 5) remains unchanged
    expect(lines[5].classList.contains('foam-quote-line')).toBe(true);
    expect(lines[5].classList.contains('foam-callout-line')).toBe(false);
  });
});

test('reveals raw header syntax when cursor enters callout header and isolates Source Mode', async () => {
  const doc = ['> [!note]', '> Callout body', '', 'End'].join('\n');

  await withEditor(doc, async editor => {
    const { view } = editor;
    view.dispatch({ selection: { anchor: doc.length } });
    expect(
      view.contentDOM.querySelectorAll('.foam-callout-title-badge')
    ).toHaveLength(1);

    // Move cursor onto the callout header line
    view.dispatch({ selection: { anchor: 2 } });
    const headerLine = view.contentDOM.querySelector('.cm-line');
    expect(headerLine?.querySelector('.foam-callout-title-badge')).toBeNull();
    expect(headerLine?.textContent).toContain('[!note]');
    expect(headerLine?.classList.contains('foam-callout-line')).toBe(true);

    // Switch to Source Mode: no callout classes or widgets
    view.dispatch({ selection: { anchor: doc.length } });
    editor.setLivePreview(false, true);
    expect(view.contentDOM.querySelectorAll('.foam-callout-line')).toHaveLength(
      0
    );
    expect(
      view.contentDOM.querySelectorAll('.foam-callout-title-badge')
    ).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(doc);
  });
});
