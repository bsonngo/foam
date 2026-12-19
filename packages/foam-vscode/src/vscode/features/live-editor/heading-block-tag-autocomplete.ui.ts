import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const FILES = {
  'p05-s2b-source.md': [
    '---',
    'tags: ',
    '---',
    '# P05-S2b Source',
    '',
    '## Self Overview',
    '',
    'Self paragraph ^self-blk',
    '',
    'Ready.',
    '',
  ].join('\n'),
  'p05-s2b-target.md': [
    '---',
    'tags: [p05-s2b-alpha, p05-s2b-beta]',
    '---',
    '# Target Note',
    '',
    '## Cross Heading',
    '',
    'Cross block line ^cross-blk',
    '',
  ].join('\n'),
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

test('provides heading, block, and tag autocomplete in Live Preview and Source Mode with navigation', async () => {
  const vscode = await openVSCode({ files: FILES, settings: {} });

  await vscode.openFile('p05-s2b-source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.cm-line').count(), { timeout: 8000 })
    .toBeGreaterThanOrEqual(8);

  const popup = frame.locator('.cm-tooltip-autocomplete');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

  // 1. YAML frontmatter tag via mouse click (replaces leading # cleanly, no ]])
  await frame.locator('.cm-line', { hasText: 'tags:' }).first().click();
  await vscode.page.keyboard.press('End');
  await vscode.page.keyboard.type('#');
  const alphaOption = popup.locator('li', { hasText: 'p05-s2b-alpha' }).first();
  await expect
    .poll(() => alphaOption.isVisible(), { timeout: 8000 })
    .toBe(true);
  await alphaOption.click();

  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('tags: p05-s2b-alpha');
  expect(await readDocText(frame)).not.toContain('p05-s2b-alpha]]');

  // Undo / Redo YAML tag
  await vscode.page.keyboard.press(`${mod}+z`);
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('tags: #');
  await vscode.page.keyboard.press(`${mod}+y`);
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('tags: p05-s2b-alpha');

  // Focus body end for remaining tests
  await frame.locator('.cm-line').last().click();

  // 2. Markdown body tag via keyboard Enter (no ]])
  await vscode.page.keyboard.type('#p05-s2b-b');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(expect.arrayContaining([expect.stringContaining('p05-s2b-beta')]));
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('#p05-s2b-beta');
  expect(await readDocText(frame)).not.toContain('#p05-s2b-beta]]');

  // 3. Same-note heading completion via keyboard Enter
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[#Self');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('Self Overview')])
    );
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[#Self Overview]]');

  // 4. Same-note block completion via mouse click
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[#^self');
  const selfBlkOpt = popup.locator('li', { hasText: '^self-blk' }).first();
  await expect.poll(() => selfBlkOpt.isVisible(), { timeout: 8000 }).toBe(true);
  await selfBlkOpt.click();
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[#^self-blk]]');

  // 5. Cross-note block completion
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05-s2b-target#^cross');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(expect.arrayContaining([expect.stringContaining('^cross-blk')]));
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2b-target#^cross-blk]]');

  // 6. Cross-note heading completion
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05-s2b-target#Cross');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('Cross Heading')])
    );
  await vscode.page.waitForTimeout(120);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2b-target#Cross Heading]]');

  // No accidental navigation during autocomplete acceptance
  expect(
    await vscode.page.locator('.tab.active').first().innerText()
  ).toContain('p05-s2b-source.md');

  // 7. Source Mode autocomplete works too
  await frame.locator('button[aria-label="Editor options"]').click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await frame.locator('.cm-line').last().click();
  await vscode.page.keyboard.press('Enter');
  await vscode.page.keyboard.type('[[p05-s2b-target#Target');
  await expect
    .poll(() => popup.locator('li').allInnerTexts(), { timeout: 8000 })
    .toEqual(expect.arrayContaining([expect.stringContaining('Target Note')]));
  await vscode.page.waitForTimeout(100);
  await vscode.page.keyboard.press('Enter');
  await expect
    .poll(() => readDocText(frame), { timeout: 5000 })
    .toContain('[[p05-s2b-target#Target Note]]');

  // Switch back to Live Preview and click inserted cross-note heading link to verify navigation
  await frame.locator('button[aria-label="Editor options"]').click();
  await frame.getByRole('menuitemradio', { name: 'Live Preview' }).click();
  const insertedLink = frame
    .locator('.cm-line', { hasText: 'p05-s2b-target#Cross Heading' })
    .first();
  await expect
    .poll(() => insertedLink.isVisible(), { timeout: 5000 })
    .toBe(true);
  await insertedLink.click({ position: { x: 40, y: 8 } });

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 8000,
    })
    .toContain('p05-s2b-target.md');
  const targetFrame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => targetFrame.locator('.foam-reveal-highlight').allInnerTexts(), {
      timeout: 8000,
    })
    .toEqual(
      expect.arrayContaining([expect.stringContaining('Cross Heading')])
    );
}, 90_000);
