import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';
import { pcmWav } from './test/pcm-wav';

test('maps Markdown clicks below audio and video embeds to their source lines', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md': [
        'Before embeds',
        '![Audio](./clip.wav)',
        'After audio',
        '![[./missing.mp4]]',
        'After video',
        'Final line',
      ].join('\n'),
      'clip.wav': pcmWav(),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await frame.locator('.foam-audio-widget audio').waitFor();
  await frame.locator('.foam-audio-widget .foam-media-status').waitFor({
    state: 'detached',
  });
  await frame.locator('.foam-video-widget.foam-media-error').waitFor();

  for (const text of ['Before embeds', 'After audio', 'After video']) {
    const line = frame.getByText(text, { exact: true });
    await line.scrollIntoViewIfNeeded();
    const { offset, expected, mapped } = await line.evaluate(element => {
      const content = element.closest('.cm-content') as HTMLElement & {
        cmTile: { root: { view: EditorView } };
      };
      const view = content.cmTile.root.view;
      const from = view.posAtDOM(element);
      const rect = element.getBoundingClientRect();
      const pos = view.posAtCoords({
        x: rect.left + 12,
        y: rect.top + rect.height * 0.75,
      });
      return {
        offset: rect.top - view.documentTop - view.lineBlockAt(from).top,
        expected: view.state.doc.lineAt(from).number,
        mapped: pos === null ? null : view.state.doc.lineAt(pos).number,
      };
    });
    expect({ text, mapped }).toEqual({ text, mapped: expected });
    expect(Math.abs(offset)).toBeLessThan(1);
  }
});

test('media link previews on hover, remains open across the pointer gap, and opens a VS Code tab', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md': '[Audio](./clip.wav)\n',
      'clip.wav': pcmWav(),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const link = frame.locator('.foam-media-link');
  expect(await frame.locator('.foam-media-widget').count()).toBe(0);
  await link.hover();
  const preview = frame.locator('.foam-media-hover');
  await expect
    .poll(() => preview.locator('audio').getAttribute('src'))
    .toMatch(/^blob:/);
  await preview.hover();
  expect(await preview.count()).toBe(1);
  await frame.locator('.editor-menu').hover();
  await expect.poll(() => preview.count()).toBe(0);
  await link.click();
  await expect
    .poll(() => vscode.page.getByRole('tab', { name: 'Media' }).count())
    .toBe(1);
  const viewer = await vscode.webview('audio[controls]');
  await expect
    .poll(() => viewer.locator('audio').getAttribute('src'))
    .toMatch(/^blob:/);
});

test('Markdown and Obsidian media embeds persist while ordinary links stay inline', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        '[Audio](./clip.wav)\n![Audio](./clip.wav)\n![[./clip.wav]]\n![Photo](./photo.png)\n',
      'clip.wav': pcmWav(),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.foam-audio-widget audio').count())
    .toBe(2);
  expect(await frame.locator('.foam-media-link').count()).toBe(1);
  expect(await frame.locator('.foam-block-image').count()).toBe(1);
  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => frame.locator('.foam-audio-widget').count()).toBe(0);
  expect(await frame.locator('.cm-content').innerText()).toContain(
    '![[./clip.wav]]'
  );
});

test('failed image, audio and video embeds reveal editable source on click', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Intro\n![Missing](./missing.png)\n![Audio](./missing.mp3)\n![[./missing.mp4]]\n![Invalid](./invalid.mp4)\nEnd\n',
      'invalid.mp4': 'not an MP4 file',
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const image = frame.locator('.foam-image-error');
  const audio = frame.locator('.foam-audio-widget.foam-media-error');
  const video = frame.locator('.foam-video-widget.foam-media-error');
  await expect.poll(() => image.count()).toBe(1);
  await expect.poll(() => audio.count()).toBe(1);
  await expect.poll(() => video.count()).toBe(2);
  for (const fallback of [image, audio]) {
    const style = await fallback.evaluate(element => ({
      align: getComputedStyle(element).alignItems,
      justify: getComputedStyle(element).justifyItems,
      width: element.getBoundingClientRect().width,
    }));
    expect(style.align).toBe('center');
    expect(style.justify).toBe('center');
    expect(style.width).toBeGreaterThan(0);
  }
  for (const [fallback, source] of [
    [image, '![Missing](./missing.png)'],
    [audio, '![Audio](./missing.mp3)'],
    [video.first(), '![[./missing.mp4]]'],
    [video.last(), '![Invalid](./invalid.mp4)'],
  ] as const) {
    await fallback.click();
    await expect
      .poll(() => frame.locator('.cm-content').innerText())
      .toContain(source);
  }
  const videoStyle = await video.first().evaluate(element => ({
    ratio: getComputedStyle(element).aspectRatio,
    height: element.getBoundingClientRect().height,
    width: element.getBoundingClientRect().width,
  }));
  expect(videoStyle.ratio).toBe('16 / 9');
  expect(videoStyle.width).toBeGreaterThan(0);
  expect(videoStyle.height).toBeGreaterThan(0);
});
