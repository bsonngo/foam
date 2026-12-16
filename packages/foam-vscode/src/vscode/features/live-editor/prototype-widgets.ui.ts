import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const INLINE = '<!-- foam-widget-inline-probe -->';
const BLOCK = '<!-- foam-widget-block-probe -->';

test('prototype widgets reuse DOM and leave no DOM in Source mode', async () => {
  const vscode = await openVSCode({
    files: { 'probe.md': `Before ${INLINE} after\n${BLOCK}\nEnd` },
  });
  await vscode.openFile('probe.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  const badge = frame.locator('.foam-widget-probe-inline');
  const card = frame.locator('.foam-widget-probe-block');
  await badge.waitFor();
  await card.waitFor();
  const originalBadge = await badge.elementHandle();
  const originalCard = await card.elementHandle();
  expect(
    await card.evaluate(node => {
      const style = getComputedStyle(node);
      return {
        height: style.height,
        contain: style.contain,
        draggable: node.getAttribute('draggable'),
        tabIndex: (node as HTMLElement).tabIndex,
      };
    })
  ).toEqual({
    height: '40px',
    contain: 'layout style',
    draggable: 'false',
    tabIndex: -1,
  });

  await frame.locator('.cm-content').click();
  expect(
    await originalBadge?.evaluate(
      node =>
        node.isConnected &&
        node === document.querySelector('.foam-widget-probe-inline')
    )
  ).toBe(true);
  expect(
    await originalCard?.evaluate(
      node =>
        node.isConnected &&
        node === document.querySelector('.foam-widget-probe-block')
    )
  ).toBe(true);

  const lines = frame.locator('.cm-line');
  const first = await lines.first().boundingBox();
  const last = await lines.last().boundingBox();
  if (!first || !last) throw new Error('Probe lines are not drawn');
  for (const [start, end] of [
    [first, last],
    [last, first],
  ]) {
    await vscode.page.mouse.move(start.x + 30, start.y + start.height / 2);
    await vscode.page.mouse.down();
    await vscode.page.mouse.move(end.x + 30, end.y + end.height / 2, {
      steps: 12,
    });
    await vscode.page.mouse.up();
    expect(await frame.evaluate(() => window.getSelection()?.isCollapsed)).toBe(
      false
    );
  }

  // Start a new text selection outside the previous selected range.
  await lines.last().click();
  await vscode.page.mouse.move(first.x + 30, first.y + first.height / 2);
  await vscode.page.mouse.down();
  await vscode.page.mouse.move(100, first.y + first.height / 2, {
    steps: 12,
  });
  await vscode.page.mouse.up();
  const scrollAfterRelease = await frame
    .locator('.cm-scroller')
    .evaluate(node => node.scrollTop);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(
    await frame.locator('.cm-scroller').evaluate(node => node.scrollTop)
  ).toBe(scrollAfterRelease);

  const options = frame.getByRole('button', { name: 'Editor options' });
  expect(await options.getAttribute('aria-expanded')).toBe('false');
  await options.click();
  expect(await options.getAttribute('aria-expanded')).toBe('true');
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => badge.count()).toBe(0);
  await expect.poll(() => card.count()).toBe(0);
  expect(await originalBadge?.evaluate(node => node.isConnected)).toBe(false);
  expect(await originalCard?.evaluate(node => node.isConnected)).toBe(false);
  expect(await frame.locator('.cm-content').innerText()).toContain(INLINE);
  expect(await frame.locator('.cm-content').innerText()).toContain(BLOCK);

  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Live Preview' }).click();
  await badge.waitFor();
  await card.waitFor();
  const restoredCard = await card.elementHandle();
  await frame.locator('.cm-line').filter({ hasText: BLOCK }).click();
  await vscode.page.keyboard.press('Home');
  await vscode.page.keyboard.press('Shift+End');
  await vscode.page.keyboard.type('ordinary text');
  await expect.poll(() => card.count()).toBe(0);
  expect(await restoredCard?.evaluate(node => node.isConnected)).toBe(false);
});

test('Source mode can open its menu after a drag ends in Explorer', async () => {
  const vscode = await openVSCode({
    files: { 'source.md': 'First line\nSecond line\n' },
  });
  await vscode.openFile('source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const options = frame.getByRole('button', { name: 'Editor options' });
  await options.click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  const line = await frame.locator('.cm-line').first().boundingBox();
  if (!line) throw new Error('Source line is not drawn');
  await vscode.page.mouse.move(line.x + 30, line.y + line.height / 2);
  await vscode.page.mouse.down();
  await vscode.page.mouse.move(100, line.y + line.height / 2, { steps: 12 });
  await vscode.page.mouse.up();
  await options.click();
  expect(await options.getAttribute('aria-expanded')).toBe('true');
});

test('Live mode without probe markers can open its menu after a drag ends in Explorer', async () => {
  const vscode = await openVSCode({
    files: { 'plain.md': 'First line\nSecond line\n' },
  });
  await vscode.openFile('plain.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const options = frame.getByRole('button', { name: 'Editor options' });
  const line = await frame.locator('.cm-line').first().boundingBox();
  if (!line) throw new Error('Live line is not drawn');
  await vscode.page.mouse.move(line.x + 30, line.y + line.height / 2);
  await vscode.page.mouse.down();
  await vscode.page.mouse.move(100, line.y + line.height / 2, { steps: 12 });
  await vscode.page.mouse.up();
  await options.click();
  expect(await options.getAttribute('aria-expanded')).toBe('true');
});

test('wheel scrolling and mode switches keep one editor and restore the block probe', async () => {
  const lines = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`);
  lines[190] = BLOCK;
  const vscode = await openVSCode({
    files: { 'long-probe.md': lines.join('\n') },
  });
  await vscode.openFile('long-probe.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const editor = frame.locator('.cm-editor');
  const originalEditor = await editor.elementHandle();
  const scroller = frame.locator('.cm-scroller');
  const box = await scroller.boundingBox();
  if (!box) throw new Error('Editor scroller is not drawn');
  await vscode.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await vscode.page.mouse.wheel(0, 600);
  await expect
    .poll(() => scroller.evaluate(node => node.scrollTop))
    .toBeGreaterThan(0);

  await scroller.evaluate(node => {
    node.scrollTop = node.scrollHeight;
  });
  const card = frame.locator('.foam-widget-probe-block');
  await card.waitFor();
  const options = frame.getByRole('button', { name: 'Editor options' });
  await options.click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => card.count()).toBe(0);
  expect(
    await originalEditor?.evaluate(
      node => node.isConnected && node === document.querySelector('.cm-editor')
    )
  ).toBe(true);
  expect(await scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(0);

  await options.click();
  await frame.getByRole('menuitemradio', { name: 'Live Preview' }).click();
  await card.waitFor();
  expect(
    await originalEditor?.evaluate(
      node => node.isConnected && node === document.querySelector('.cm-editor')
    )
  ).toBe(true);
});
