import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('renders inline, display, and multiline KaTeX math in Live Preview and isolates Source Mode', async () => {
  const vscode = await openVSCode({
    files: {
      'math.md':
        'Inline $x^2$ here.\n\n$$y = mx + b$$\n\n$$\na^2 + b^2 = c^2\n$$\n\nPrice $5 and $10.\n',
    },
  });

  await vscode.openFile('math.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(3);
  await expect
    .poll(() => frame.locator('.foam-math-display .katex-display').count())
    .toBe(2);

  // Currency remains raw text
  expect(await frame.locator('.cm-content').innerText()).toContain(
    'Price $5 and $10.'
  );

  // Click inline math to reveal source
  await frame.locator('.foam-math-inline').first().click();
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(2);
  expect(await frame.locator('.cm-content').innerText()).toContain('$x^2$');

  // Switch to Source Mode and verify isolation
  await frame.getByRole('button', { name: 'Editor options' }).click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect.poll(() => frame.locator('.foam-math').count()).toBe(0);
});

test('reveals all formulas intersected by forward and reverse drag selection', async () => {
  const vscode = await openVSCode({
    files: {
      'math.md': 'Start $a$ middle $b$ end\nNext $c$\n',
    },
  });
  await vscode.openFile('math.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(3);
  const lines = frame.locator('.cm-line');
  const first = await lines.first().boundingBox();
  const last = await lines.last().boundingBox();
  if (!first || !last) throw new Error('Math editor lines are missing');

  for (const [index, [start, end]] of [
    [first, last],
    [last, first],
  ].entries()) {
    if (index > 0) await lines.last().click();
    await vscode.page.mouse.move(start.x + 1, start.y + start.height / 2);
    await vscode.page.mouse.down();
    await vscode.page.mouse.move(end.x + 48, end.y + end.height / 2, {
      steps: 12,
    });
    await vscode.page.mouse.up();
    await expect
      .poll(() => frame.locator('.cm-content').innerText())
      .toContain('$a$');
    await expect
      .poll(() => frame.locator('.cm-content').innerText())
      .toContain('$b$');
    await expect
      .poll(() => frame.locator('.cm-content').innerText())
      .toContain('$c$');
    await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(0);
  }

  await lines.last().click();
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(3);
});

test('keeps display math rendered on click and exposes a source action', async () => {
  const vscode = await openVSCode({
    files: {
      'display-math.md': '$$x^2 + y^2 = z^2$$\n',
    },
  });
  await vscode.openFile('display-math.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(1);
  await frame.locator('.foam-math-display').click();
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(1);
  await expect(
    frame.getByRole('button', { name: 'Show Syntax' })
  ).toBeVisible();
  await frame.getByRole('button', { name: 'Show Syntax' }).click();
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(1);
  await expect
    .poll(() => frame.locator('.cm-content').innerText())
    .toContain('$$x^2 + y^2 = z^2$$');
});
