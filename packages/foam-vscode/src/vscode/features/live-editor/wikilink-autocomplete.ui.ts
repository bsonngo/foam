import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const FILES = {
  'p05-s2a-source.md': '# P05-S2a Autocomplete Source\n\nReady.\n',
  'p05-s2a-mulching.md': '# p05-s2a-mulching\n\nMulching note.\n',
  'p05-s2a-watering.md': '# p05-s2a-watering\n\nWatering note.\n',
  'p05-s2a-guide.md': '---\nalias: Mulch Guide\n---\n# Guide\n\nGuide body.\n',
};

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

test('provides wikilink and alias completion in Live Preview and Source Mode with keyboard/mouse and undo/redo', async () => {
  const vscode = await openVSCode({
    files: FILES,
    settings: {},
  });

  await vscode.openFile('p05-s2a-source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.cm-line').count(), { timeout: 5000 })
    .toBeGreaterThanOrEqual(3);

  // Focus end of document
  await frame.locator('.cm-line').last().click();

  // 1. Typing [[ opens suggestions and filtering narrows to mulching
  await vscode.page.keyboard.type('[[p05-s2a-');
  const popup = frame.locator('.cm-tooltip-autocomplete');
  await expect.poll(() => popup.isVisible(), { timeout: 8000 }).toBe(true);
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 5000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('p05-s2a-mulching')])
    );

  await vscode.page.keyboard.type('mul');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 5000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('p05-s2a-mulching')])
    );

  // 2. Keyboard Enter accepts note suggestion
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2a-mulching]]');
  await expect.poll(() => popup.isVisible(), { timeout: 3000 }).toBe(false);

  // 3. Undo / Redo works cleanly
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await vscode.page.keyboard.press(`${mod}+z`);
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .not.toContain('[[p05-s2a-mulching]]');
  await vscode.page.keyboard.press(`${mod}+y`);
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2a-mulching]]');

  // 4. Alias suggestion + mouse click inserts identifier|alias without accidental navigation
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[Mulch G');
  const aliasOption = popup.locator('li', { hasText: 'Mulch Guide' }).first();
  await expect
    .poll(() => aliasOption.isVisible(), { timeout: 8000 })
    .toBe(true);
  await aliasOption.click();

  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2a-guide|Mulch Guide]]');
  expect(
    await vscode.page.locator('.tab.active').first().innerText()
  ).toContain('p05-s2a-source.md');

  // 5. Escape closes popup without inserting
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05');
  await expect.poll(() => popup.isVisible(), { timeout: 8000 }).toBe(true);
  await vscode.page.keyboard.press('Escape');
  await expect.poll(() => popup.isVisible(), { timeout: 5000 }).toBe(false);

  // 6. Switch to Source Mode and verify autocomplete works there too
  await frame.locator('button[aria-label="Editor options"]').click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await frame.locator('.cm-line').last().click();
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05-s2a-wat');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('p05-s2a-watering')])
    );
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2a-watering]]');
}, 60_000);
