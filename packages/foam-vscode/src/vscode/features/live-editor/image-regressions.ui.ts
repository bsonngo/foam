import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lE0AAAAASUVORK5CYII=',
  'base64'
);
const inlineMarker = '<!-- foam-widget-inline-probe -->';
const blockMarker = '<!-- foam-widget-block-probe -->';

test('real image widgets reuse DOM and old probe markers remain inert', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md': `Before ![Inline](./photo.png) after\n${inlineMarker}\n![Block](./photo.png)\n${blockMarker}\nEnd\n`,
      'photo.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const editor = frame.locator('.cm-editor');
  const originalEditor = await editor.elementHandle();
  const inline = frame.locator('.foam-inline-image img');
  const block = frame.locator('.foam-block-image img');
  await inline.waitFor();
  await block.waitFor();
  const originalInline = await inline.elementHandle();
  const originalBlock = await block.elementHandle();
  expect(
    await frame
      .locator('.foam-widget-probe-inline, .foam-widget-probe-block')
      .count()
  ).toBe(0);
  await frame.locator('.cm-line').last().click();
  expect(await originalInline?.evaluate(node => node.isConnected)).toBe(true);
  expect(await originalBlock?.evaluate(node => node.isConnected)).toBe(true);

  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => inline.count()).toBe(0);
  await expect.poll(() => block.count()).toBe(0);
  expect(await originalInline?.evaluate(node => node.isConnected)).toBe(false);
  expect(await originalBlock?.evaluate(node => node.isConnected)).toBe(false);
  expect(await frame.locator('.cm-content').innerText()).toContain(
    inlineMarker
  );
  expect(await frame.locator('.cm-content').innerText()).toContain(blockMarker);
  expect(await originalEditor?.evaluate(node => node.isConnected)).toBe(true);
  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Live Preview' }).click();
  await inline.waitFor();
  await block.waitFor();
  expect(
    await frame
      .locator('.foam-widget-probe-inline, .foam-widget-probe-block')
      .count()
  ).toBe(0);
  expect(await originalEditor?.evaluate(node => node.isConnected)).toBe(true);
});

test('selection crosses image widgets and releases after dragging outside the webview', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md': 'Start text\n![Block](./photo.png)\nEnd text\n',
      'photo.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await frame.locator('.foam-block-image img').waitFor();
  const lines = frame.locator('.cm-line');
  const first = await lines.first().boundingBox();
  const last = await lines.last().boundingBox();
  if (!first || !last) throw new Error('Editor lines are not drawn');
  for (const [index, [start, end]] of [
    [first, last],
    [last, first],
  ].entries()) {
    if (index > 0) await lines.last().click();
    await vscode.page.mouse.move(start.x + 30, start.y + start.height / 2);
    await vscode.page.mouse.down();
    await vscode.page.mouse.move(end.x + 30, end.y + end.height / 2, {
      steps: 12,
    });
    await vscode.page.mouse.up();
    expect(await frame.evaluate(() => window.getSelection()?.isCollapsed)).toBe(
      false
    );
    expect(await frame.locator('.foam-block-image img').count()).toBe(1);
    expect(
      await frame.locator('.cm-line').filter({ hasText: '![Block]' }).count()
    ).toBe(1);
  }
  await lines.last().click();
  await vscode.page.mouse.move(first.x + 30, first.y + first.height / 2);
  await vscode.page.mouse.down();
  await vscode.page.mouse.move(100, first.y + first.height / 2, { steps: 12 });
  await vscode.page.mouse.up();
  const scroller = frame.locator('.cm-scroller');
  const scrollAfterRelease = await scroller.evaluate(node => node.scrollTop);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(await scroller.evaluate(node => node.scrollTop)).toBe(
    scrollAfterRelease
  );
  const options = frame.getByRole('button', { name: 'Editor options' });
  await options.click();
  expect(await options.getAttribute('aria-expanded')).toBe('true');
});
