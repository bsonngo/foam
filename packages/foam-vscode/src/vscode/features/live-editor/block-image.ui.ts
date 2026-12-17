import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('standalone images render as blocks and return to source on mode switch', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lE0AAAAASUVORK5CYII=',
    'base64'
  );
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Intro\n![One](./images/one.png)\nMiddle\n![Two](./images/two.png)\nEnd\n',
      'images/one.png': png,
      'images/two.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const blocks = frame.locator('.foam-block-image img');
  await expect.poll(() => blocks.count()).toBe(2);
  expect(await frame.locator('.foam-inline-image img').count()).toBe(0);
  const sources = await blocks.evaluateAll(images =>
    images.map(image => (image as HTMLImageElement).src)
  );
  expect(sources.every(source => source.startsWith('blob:'))).toBe(true);
  const firstLine = await frame.locator('.cm-line').first().boundingBox();
  if (!firstLine) throw new Error('Editor line is not drawn');
  await vscode.page.mouse.move(
    firstLine.x + 30,
    firstLine.y + firstLine.height / 2
  );
  await vscode.page.mouse.down();
  await vscode.page.mouse.move(100, firstLine.y + firstLine.height / 2, {
    steps: 12,
  });
  await vscode.page.mouse.up();
  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => blocks.count()).toBe(0);
  expect(await frame.locator('.cm-content').innerText()).toContain(
    '![One](./images/one.png)'
  );
});

test('block images remain bounded as the viewport moves through many lines', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lE0AAAAASUVORK5CYII=',
    'base64'
  );
  const lines = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`);
  lines[3] = '![First](./images/photo.png)';
  lines[190] = '![Last](./images/photo.png)';
  const vscode = await openVSCode({
    files: { 'note.md': lines.join('\n'), 'images/photo.png': png },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await frame.locator('.foam-block-image img[alt="First"]').waitFor();
  const scroller = frame.locator('.cm-scroller');
  await scroller.evaluate(node => {
    node.scrollTop = node.scrollHeight;
  });
  await frame.locator('.foam-block-image img[alt="Last"]').waitFor();
  expect(await frame.locator('.foam-inline-image img').count()).toBe(0);
  const layout = await frame
    .locator('.foam-block-image')
    .last()
    .evaluate(node => ({
      container: node.getBoundingClientRect().height,
      image: node.querySelector('img')!.getBoundingClientRect().height,
    }));
  expect(layout.container).toBeGreaterThanOrEqual(layout.image);
});
