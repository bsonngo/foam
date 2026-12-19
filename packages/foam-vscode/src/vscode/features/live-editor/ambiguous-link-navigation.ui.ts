import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const SOURCE_DOC = [
  '# P05-S1b-C Ambiguous Link Navigation',
  '',
  '- [[p05-s1b-c-dup]]',
  '- [[p05-s1b-c-dup#Cài đặt]]',
  '- [[alpha/p05-s1b-c-dup]]',
].join('\n');

const ALPHA_DOC = [
  '# Shared Title',
  '',
  'Alpha unique body text.',
  '',
  '## Cài đặt',
  '',
  'Alpha install details.',
  '',
  '## Sibling',
  '',
  'Alpha sibling text.',
].join('\n');

const BETA_DOC = [
  '# Shared Title',
  '',
  ...Array.from({ length: 16 }, (_, i) => `Beta intro filler ${i + 1}\n`),
  '## Cài đặt',
  '',
  'Beta install paragraph one.',
  '',
  '### Cài đặt nâng cao',
  '',
  'Beta nested details.',
  '',
  '## Sibling',
  '',
  'Beta sibling must not highlight.',
].join('\n');

async function readHighlightText(
  frame: Awaited<ReturnType<Awaited<ReturnType<typeof openVSCode>>['webview']>>
) {
  return frame.evaluate(() => {
    const marks = Array.from(
      document.querySelectorAll<HTMLElement>('.foam-reveal-highlight')
    );
    return {
      count: marks.length,
      joined: marks.map(el => el.textContent ?? '').join('\n'),
    };
  });
}

test('resolves ambiguous links via native QuickPick, supports cancel, fragment highlight, and >10s open picker', async () => {
  const vscode = await openVSCode({
    files: {
      'p05-s1b-c-source.md': SOURCE_DOC,
      'alpha/p05-s1b-c-dup.md': ALPHA_DOC,
      'beta/p05-s1b-c-dup.md': BETA_DOC,
    },
    settings: {},
  });

  await vscode.openFile('p05-s1b-c-source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const sourceFrame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => sourceFrame.locator('.foam-wikilink').count())
    .toBeGreaterThanOrEqual(3);

  const clickWikilink = async (
    frame: typeof sourceFrame,
    exactText: string
  ) => {
    const link = frame
      .locator('.foam-wikilink')
      .filter({
        hasText: new RegExp(
          `^${exactText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
        ),
      })
      .first();
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    await vscode.page.mouse.click(
      box!.x + box!.width / 2,
      box!.y + box!.height / 2
    );
  };

  // 1. Ambiguous click opens native QuickPick with distinguishing paths; Escape cancels silently without navigation
  await clickWikilink(sourceFrame, 'p05-s1b-c-dup');
  const alphaOption = vscode.page.getByRole('option', {
    name: /alpha\/p05-s1b-c-dup\.md/,
  });
  const betaOption = vscode.page.getByRole('option', {
    name: /beta\/p05-s1b-c-dup\.md/,
  });
  await expect
    .poll(() => alphaOption.isVisible(), { timeout: 5000 })
    .toBe(true);
  await expect.poll(() => betaOption.isVisible(), { timeout: 5000 }).toBe(true);

  await vscode.page.keyboard.press('Escape');
  await expect
    .poll(() => alphaOption.isVisible(), { timeout: 5000 })
    .toBe(false);
  expect(
    await vscode.page.locator('.tab.active').first().innerText()
  ).toContain('p05-s1b-c-source.md');

  // 2. Ambiguous click + wait > 10s (beyond RPC timeout) + select alpha candidate -> opens in Live Preview
  await clickWikilink(sourceFrame, 'p05-s1b-c-dup');
  await expect
    .poll(() => alphaOption.isVisible(), { timeout: 5000 })
    .toBe(true);
  await vscode.page.waitForTimeout(10_800);
  expect(await alphaOption.isVisible()).toBe(true);
  await alphaOption.click();

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 5000,
    })
    .toContain('p05-s1b-c-dup.md');
  const alphaFrame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => alphaFrame.locator('.cm-content').innerText(), {
      timeout: 5000,
    })
    .toContain('Alpha unique body text.');

  // 3. Return to source, click ambiguous fragment link [[p05-s1b-c-dup#Cài đặt]], select beta -> opens in Live Preview & highlights section
  await vscode.page.locator('.tab', { hasText: 'p05-s1b-c-source.md' }).click();
  const sourceFrame2 = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => sourceFrame2.locator('.foam-wikilink').count())
    .toBeGreaterThanOrEqual(3);

  await clickWikilink(sourceFrame2, 'p05-s1b-c-dup#Cài đặt');
  await expect.poll(() => betaOption.isVisible(), { timeout: 5000 }).toBe(true);
  await betaOption.click();

  const betaFrame = await vscode.webview('.foam-reveal-highlight');
  await expect
    .poll(async () => (await readHighlightText(betaFrame)).joined, {
      timeout: 5000,
    })
    .toContain('Beta nested details.');
  const highlight = await readHighlightText(betaFrame);
  expect(highlight.joined).toContain('Cài đặt');
  expect(highlight.joined).toContain('Beta install paragraph one.');
  expect(highlight.joined).not.toContain('Beta sibling must not highlight.');
  expect(highlight.joined).not.toContain('## Cài đặt');
}, 60_000);
