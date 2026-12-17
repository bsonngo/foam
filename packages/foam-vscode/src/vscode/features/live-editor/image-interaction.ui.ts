import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const png = readFileSync(
  path.join(
    process.cwd(),
    'src/vscode/features/live-editor/test/fixtures/landscape.png'
  )
);

test('loaded image toolbar supports hover, keyboard focus, zoom and explicit syntax', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Intro\n![First](./first.png)\nMiddle\n![Second](./second.png)\nInline ![Third](./third.png) after\nEnd\n',
      'first.png': png,
      'second.png': png,
      'third.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const first = frame
    .locator('.foam-block-image')
    .filter({ has: frame.locator('img[alt="First"]') });
  const second = frame
    .locator('.foam-block-image')
    .filter({ has: frame.locator('img[alt="Second"]') });
  await first.locator('img').waitFor();
  await second.locator('img').waitFor();
  const toolbar = first.locator('.foam-image-toolbar');
  expect(await toolbar.evaluate(node => getComputedStyle(node).opacity)).toBe(
    '0'
  );
  await first.locator('img').hover();
  await expect
    .poll(() => toolbar.evaluate(node => getComputedStyle(node).opacity))
    .toBe('1');
  const placement = await toolbar.evaluate(node => {
    const controls = node.getBoundingClientRect();
    const image = node
      .closest('.foam-block-image')!
      .querySelector('img')!
      .getBoundingClientRect();
    return {
      top: controls.top - image.top,
      right: image.right - controls.right,
    };
  });
  expect(await toolbar.textContent()).toBe('');
  expect(await toolbar.locator('button svg').count()).toBe(2);
  expect(placement.top).toBeGreaterThanOrEqual(0);
  expect(placement.right).toBeGreaterThanOrEqual(0);
  expect(placement.right).toBeLessThan(20);
  const originalSrc = await first.locator('img').getAttribute('src');
  await toolbar.getByRole('button', { name: 'Zoom image' }).click();
  const viewer = frame.getByRole('dialog', { name: 'Zoomed image: First' });
  await viewer.waitFor();
  expect(await viewer.locator('img').getAttribute('src')).toBe(originalSrc);
  await expect
    .poll(() =>
      viewer
        .locator('img')
        .evaluate(node => (node as HTMLImageElement).naturalWidth)
    )
    .toBe(480);
  const fit = await viewer.locator('img').evaluate(node => {
    const box = node.getBoundingClientRect();
    return {
      width: box.width,
      height: box.height,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    };
  });
  expect(fit.width).toBeLessThanOrEqual(fit.viewportWidth);
  expect(fit.height).toBeLessThanOrEqual(fit.viewportHeight);
  await vscode.page.keyboard.press('Escape');
  await expect.poll(() => viewer.count()).toBe(0);
  await first.locator('img').hover();
  await toolbar.getByRole('button', { name: 'Zoom image' }).click();
  await viewer.getByRole('button', { name: 'Close image zoom' }).click();
  await expect.poll(() => viewer.count()).toBe(0);

  const show = toolbar.getByRole('button', { name: 'Show Syntax' });
  await show.focus();
  expect(await toolbar.evaluate(node => getComputedStyle(node).opacity)).toBe(
    '1'
  );
  await vscode.page.keyboard.press('Enter');
  await expect.poll(() => first.locator('img').count()).toBe(1);
  expect(await first.locator('img').getAttribute('src')).toBe(originalSrc);
  const sourceLine = frame
    .locator('.cm-line')
    .filter({ hasText: '![First](./first.png)' });
  await sourceLine.waitFor();
  const sourceBox = await sourceLine.boundingBox();
  const imageBox = await first.boundingBox();
  if (!sourceBox || !imageBox)
    throw new Error('Image or source line is missing');
  expect(sourceBox.y + sourceBox.height).toBeLessThanOrEqual(imageBox.y + 2);
  expect(
    await frame
      .locator('.cm-line')
      .filter({ hasText: '![Second](./second.png)' })
      .count()
  ).toBe(0);
  await sourceLine.click();
  await vscode.page.keyboard.press('Home');
  await vscode.page.keyboard.press('ArrowRight');
  await vscode.page.keyboard.press('ArrowRight');
  await vscode.page.keyboard.insertText('Edited ');
  await expect.poll(() => sourceLine.count()).toBe(0);
  await frame
    .locator('.cm-line')
    .filter({ hasText: '![Edited First](./first.png)' })
    .waitFor();
  await frame.locator('.cm-line').last().click();
  await expect
    .poll(() =>
      frame.locator('.cm-line').filter({ hasText: '![Edited First]' }).count()
    )
    .toBe(0);
  await first.locator('img').waitFor({ state: 'hidden' });
  await frame.locator('img[alt="Edited First"]').waitFor();
  await expect.poll(() => sourceLine.count()).toBe(0);
  await vscode.page.mouse.move(100, 100);
  await expect
    .poll(() =>
      frame
        .locator('.foam-block-image')
        .filter({ has: frame.locator('img[alt="Edited First"]') })
        .locator('.foam-image-toolbar')
        .evaluate(node => getComputedStyle(node).opacity)
    )
    .toBe('0');

  const inline = frame
    .locator('.foam-inline-image')
    .filter({ has: frame.locator('img[alt="Third"]') });
  await inline.locator('img').hover();
  const inlineSrc = await inline.locator('img').getAttribute('src');
  expect(await inline.locator('.foam-image-toolbar button svg').count()).toBe(
    2
  );
  await inline.getByRole('button', { name: 'Show Syntax' }).click();
  await expect.poll(() => inline.locator('img').count()).toBe(1);
  expect(await inline.locator('img').getAttribute('src')).toBe(inlineSrc);
  const inlineLine = frame
    .locator('.cm-line')
    .filter({ hasText: '![Third](./third.png)' });
  expect(await inlineLine.count()).toBe(1);
  expect(await inlineLine.innerText()).toContain(' after');
  await frame.locator('.cm-line').last().click();
  await expect.poll(() => inlineLine.count()).toBe(0);
  expect(await inline.locator('img').getAttribute('src')).toBe(inlineSrc);
});

test('inline drag selection keeps the image and Source Mode closes an open zoom', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Start ![Inline](./photo.png) end\nSecond line\n\n## Foldable\n\nBody\n',
      'photo.png': png,
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  expect(await frame.locator('.cm-foldGutter').count()).toBe(0);
  const image = frame.locator('.foam-inline-image img');
  await image.waitFor();
  const lines = frame.locator('.cm-line');
  const first = await lines.first().boundingBox();
  const second = await lines.nth(1).boundingBox();
  if (!first || !second) throw new Error('Editor lines are missing');
  for (const [index, [start, end]] of [
    [first, second],
    [second, first],
  ].entries()) {
    if (index > 0) await lines.last().click();
    await vscode.page.mouse.move(start.x + 10, start.y + start.height / 2);
    await vscode.page.mouse.down();
    await vscode.page.mouse.move(end.x + 40, end.y + end.height / 2, {
      steps: 12,
    });
    await vscode.page.mouse.up();
    await expect.poll(() => image.count()).toBe(1);
    await expect
      .poll(() =>
        frame.locator('.cm-line').filter({ hasText: '![Inline]' }).count()
      )
      .toBe(1);
  }
  await image.hover();
  await frame.getByRole('button', { name: 'Zoom image' }).click();
  const viewer = frame.getByRole('dialog', { name: 'Zoomed image: Inline' });
  await viewer.waitFor();
  await frame
    .locator('.editor-menu > button')
    .evaluate(node => (node as HTMLElement).click());
  await frame
    .locator('[role="menuitemradio"]')
    .filter({ hasText: 'Source Mode' })
    .evaluate(node => (node as HTMLElement).click());
  await expect.poll(() => viewer.count()).toBe(0);
  await expect.poll(() => image.count()).toBe(0);
  expect(await frame.locator('.cm-content').innerText()).toContain(
    '![Inline](./photo.png)'
  );
  await frame.locator('.cm-foldGutter [title="Fold line"]').first().waitFor();
});
