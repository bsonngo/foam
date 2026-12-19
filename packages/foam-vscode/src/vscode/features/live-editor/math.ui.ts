import type { EditorView } from '@codemirror/view';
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
  const sourceButton = frame.getByRole('button', { name: 'Show Syntax' });
  await sourceButton.waitFor({ state: 'visible' });
  await expect
    .poll(() =>
      sourceButton.evaluate(button => getComputedStyle(button).opacity)
    )
    .toBe('1');
  await sourceButton.click();
  await expect.poll(() => frame.locator('.foam-math .katex').count()).toBe(1);
  await expect
    .poll(() => frame.locator('.cm-content').innerText())
    .toContain('$$x^2 + y^2 = z^2$$');
});

test('preserves the newline after a single-line display math source edit', async () => {
  const vscode = await openVSCode({
    files: {
      'math-edit.md': '$$x^2$$\nMarkdown below\n',
    },
  });
  await vscode.openFile('math-edit.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  const formula = frame.locator('.foam-math-display');
  await formula.hover();
  await formula.getByRole('button', { name: 'Show Syntax' }).click();
  await expect.poll(() => frame.locator('.foam-math-display').count()).toBe(1);

  await frame.locator('.cm-content').press('2');
  await expect
    .poll(() =>
      frame.evaluate(() => {
        const content = document.querySelector('.cm-content') as HTMLElement & {
          cmTile: { root: { view: EditorView } };
        };
        return content.cmTile.root.view.state.doc.toString();
      })
    )
    .toBe('$$2x^2$$\nMarkdown below\n');
});

test('maps visual lines below display math in preview and with source open', async () => {
  const vscode = await openVSCode({
    files: {
      'math.md': [
        'Before formulas',
        '$$x^2$$',
        'After single line formula',
        '$$',
        'a^2 + b^2',
        '$$',
        '$$',
        'c^2',
        '$$',
        'After multiline formulas',
        'Final line',
      ].join('\n'),
    },
  });
  await vscode.openFile('math.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const formulas = frame.locator('.foam-math-display');
  await expect.poll(() => formulas.count()).toBe(3);
  await frame.evaluate(() => document.fonts.ready.then(() => undefined));

  for (const showSource of [false, true]) {
    if (showSource) {
      await formulas.first().hover();
      await formulas
        .first()
        .getByRole('button', { name: 'Show Syntax' })
        .click();
      await frame.getByText('$$x^2$$', { exact: true }).waitFor();
    }
    for (const text of [
      'After single line formula',
      'After multiline formulas',
    ]) {
      const line = frame.getByText(text, { exact: true });
      await line.scrollIntoViewIfNeeded();
      const { delta, expected, mapped } = await line.evaluate(element => {
        const content = element.closest('.cm-content') as HTMLElement & {
          cmTile: { root: { view: EditorView } };
        };
        const view = content.cmTile.root.view;
        const from = view.posAtDOM(element);
        const rect = element.getBoundingClientRect();
        // Compare to text above the widgets so editor padding rounding cancels.
        const baseline = content.querySelector('.cm-line')!;
        const baselineTop = view.lineBlockAt(view.posAtDOM(baseline)).top;
        const pos = view.posAtCoords({
          x: rect.left + 12,
          y: rect.top + rect.height * 0.75,
        });
        return {
          delta:
            rect.top -
            baseline.getBoundingClientRect().top -
            (view.lineBlockAt(from).top - baselineTop),
          expected: view.state.doc.lineAt(from).number,
          mapped: pos === null ? null : view.state.doc.lineAt(pos).number,
        };
      });
      expect({ text, mapped }).toEqual({ text, mapped: expected });
      expect(Math.abs(delta)).toBeLessThan(1);
    }
  }
});
