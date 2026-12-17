import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('live editor webview permits Blob images under its restricted CSP', async () => {
  const vscode = await openVSCode({ files: { 'note.md': '# Note\n' } });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const csp = await frame
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain('img-src blob:');
  expect(csp).not.toMatch(/img-src[^;]*(?:\*|https:|file:|data:)/);

  const dimensions = await frame.evaluate(async () => {
    const base64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lE0AAAAASUVORK5CYII=';
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    try {
      const image = new Image();
      return await new Promise<[number, number]>((resolve, reject) => {
        image.onload = () => resolve([image.naturalWidth, image.naturalHeight]);
        image.onerror = () => reject(new Error('Blob image failed to load'));
        image.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  expect(dimensions).toEqual([1, 1]);
});
