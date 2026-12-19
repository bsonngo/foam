import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('renders a local inline image from a Blob URL and isolates Source Mode', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lE0AAAAASUVORK5CYII=',
    'base64'
  );
  const vscode = await openVSCode({
    files: {
      'note.md': 'Before ![Photo](./images/photo.png) after\n',
      'images/photo.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const image = frame.locator('.foam-inline-image img');
  await expect.poll(() => image.getAttribute('src')).toMatch(/^blob:/);
  expect(await image.getAttribute('alt')).toBe('Photo');
  expect(await image.getAttribute('draggable')).toBe('false');
  await expect
    .poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth))
    .toBe(1);
  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => image.count()).toBe(0);
  expect(await frame.locator('.cm-content').innerText()).toContain(
    '![Photo](./images/photo.png)'
  );
});

test('shows a fallback when an inline image is missing', async () => {
  const vscode = await openVSCode({
    files: { 'note.md': 'Before ![Missing](./images/missing.png) after\n' },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.foam-inline-image').innerText())
    .toBe('"./images/missing.png" could not be found.');
  expect(await frame.locator('.foam-inline-image img').count()).toBe(0);
});
