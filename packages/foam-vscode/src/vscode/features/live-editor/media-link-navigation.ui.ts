import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';
import { pcmWav } from './test/pcm-wav';

// Valid 1x1 transparent PNG
const MINI_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function readDocText(
  frame: Awaited<ReturnType<Awaited<ReturnType<typeof openVSCode>>['webview']>>
) {
  return frame.evaluate(() => {
    const content = document.querySelector('.cm-content') as
      | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
      | null;
    return content?.cmTile?.root?.view?.state.doc.toString() ?? '';
  });
}

test('inserts media wikilinks via autocomplete without opening, then opens image in Image Preview, audio in foam.mediaViewer, and notes in Live Preview', async () => {
  const vscode = await openVSCode({
    files: {
      'p05-media-source.md':
        '# P05-S2a Media Navigation\n\n- [[p05-media-note]]\n\n',
      'p05-media-note.md': '# Media Target Note\n\nMarkdown body.\n',
      'p05-media-pic.png': MINI_PNG,
      'p05-media-audio.wav': pcmWav(),
    },
    settings: {},
  });

  await vscode.openFile('p05-media-source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const sourceFrame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => sourceFrame.locator('.cm-line').count(), { timeout: 5000 })
    .toBeGreaterThanOrEqual(4);

  // 1. Autocomplete inserts image link without navigating
  await sourceFrame.locator('.cm-line').last().click();
  await vscode.page.keyboard.type('[[p05-media-pic');
  const popup = sourceFrame.locator('.cm-tooltip-autocomplete');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('p05-media-pic.png')])
    );
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');

  await expect
    .poll(() => readDocText(sourceFrame), { timeout: 5000 })
    .toContain('[[p05-media-pic.png]]');
  expect(
    await vscode.page.locator('.tab.active').first().innerText()
  ).toContain('p05-media-source.md');
  // Move cursor to next line so Live Preview renders [[p05-media-pic.png]] as .foam-wikilink
  await vscode.page.keyboard.press('Enter');

  // 2. Clicking inserted image wikilink opens VS Code Image Preview (not Live Preview)
  const picLink = sourceFrame.locator('.foam-wikilink', {
    hasText: 'p05-media-pic.png',
  });
  const picBox = await picLink.boundingBox();
  expect(picBox).not.toBeNull();
  await vscode.page.mouse.click(
    picBox!.x + picBox!.width / 2,
    picBox!.y + picBox!.height / 2
  );

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 5000,
    })
    .toContain('p05-media-pic.png');

  // 3. Return to source, insert audio link via autocomplete, then click to open foam.mediaViewer
  await vscode.page.locator('.tab', { hasText: 'p05-media-source.md' }).click();
  const sourceFrame2 = await vscode.webview('.foam-live-preview');
  await expect
    .poll(
      () => sourceFrame2.locator('.cm-content').getAttribute('contenteditable'),
      { timeout: 10_000 }
    )
    .toBe('true');
  await expect
    .poll(() => sourceFrame2.locator('.cm-line').count(), { timeout: 5000 })
    .toBeGreaterThanOrEqual(4);
  await sourceFrame2.locator('.cm-line').last().click();
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05-media-audio');
  const popup2 = sourceFrame2.locator('.cm-tooltip-autocomplete');
  await expect
    .poll(() => popup2.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('p05-media-audio.wav')])
    );
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');

  await expect
    .poll(() => readDocText(sourceFrame2), { timeout: 5000 })
    .toContain('[[p05-media-audio.wav]]');
  // Move cursor to next line so Live Preview renders [[p05-media-audio.wav]] as .foam-wikilink
  await vscode.page.keyboard.press('Enter');

  const audioLink = sourceFrame2.locator('.foam-wikilink', {
    hasText: 'p05-media-audio.wav',
  });
  const audioBox = await audioLink.boundingBox();
  expect(audioBox).not.toBeNull();
  await vscode.page.mouse.click(
    audioBox!.x + audioBox!.width / 2,
    audioBox!.y + audioBox!.height / 2
  );

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 5000,
    })
    .toContain('p05-media-audio.wav');
  const mediaFrame = await vscode.webview('audio');
  await expect
    .poll(
      () =>
        mediaFrame.evaluate(() => {
          const audio = document.querySelector('audio');
          return {
            src: audio?.getAttribute('src') ?? '',
            readyState: audio?.readyState ?? 0,
            duration: audio?.duration ?? 0,
            hasError: audio?.error !== null,
          };
        }),
      { timeout: 8000 }
    )
    .toMatchObject({
      src: expect.stringMatching(/^blob:/),
      hasError: false,
    });

  // 4. Return to source and click Markdown wikilink -> opens in Foam Live Preview
  await vscode.page.locator('.tab', { hasText: 'p05-media-source.md' }).click();
  const sourceFrame3 = await vscode.webview('.foam-live-preview');
  const noteLink = sourceFrame3.locator('.foam-wikilink', {
    hasText: 'p05-media-note',
  });
  const noteBox = await noteLink.boundingBox();
  expect(noteBox).not.toBeNull();
  await vscode.page.mouse.click(
    noteBox!.x + noteBox!.width / 2,
    noteBox!.y + noteBox!.height / 2
  );

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 5000,
    })
    .toContain('p05-media-note.md');
  const noteFrame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => noteFrame.locator('.cm-content').innerText(), {
      timeout: 5000,
    })
    .toContain('Media Target Note');
}, 60_000);
