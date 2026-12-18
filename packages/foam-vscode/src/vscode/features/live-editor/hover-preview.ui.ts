import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';
import { pcmWav } from './test/pcm-wav';

const LONG_LINES = Array.from(
  { length: 24 },
  (_, i) => `Long line ${i + 1} with enough content to scroll inside tooltip.`
).join('\n');

const FILES: Record<string, string | Buffer> = {
  'source.md': [
    '# Hover Source',
    '',
    'Note: [[target]] and alias [[target|Custom Alias]].',
    'Heading: [[target#Details]] and block [[target#^blk-1]].',
    'Self: [[#Local Section]].',
    'Missing: [[missing-note]].',
    'Ambiguous: [[dup]].',
    'Image: [[pic.png]].',
    'Media link: [Audio](./clip.wav).',
    'Long: [[long-note]].',
    '',
    '## Local Section',
    '',
    'Local section content.',
    '',
  ].join('\n'),
  'target.md': [
    '---',
    'title: Target Title',
    'tags: [demo]',
    '---',
    '',
    '# Target Title',
    '',
    'Target overview paragraph.',
    '',
    '## Details',
    '',
    'Detailed section text.',
    '',
    '## Sibling',
    '',
    'Must not appear in Details hover.',
    '',
    'Block paragraph content. ^blk-1',
    '',
  ].join('\n'),
  'long-note.md': ['# Long Note', '', LONG_LINES, ''].join('\n'),
  'folder-a/dup.md': '# Dup A\n\nFirst duplicate.',
  'folder-b/dup.md': '# Dup B\n\nSecond duplicate.',
  'pic.png': Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
    'base64'
  ),
  'clip.wav': pcmWav(),
};

test('displays hover previews for notes, headings, blocks, aliases, self-links, missing/ambiguous/media targets, supports scrolling & Escape, and works in Source Mode', async () => {
  const vscode = await openVSCode({
    files: FILES,
    settings: {
      'workbench.editorAssociations': {
        '*.md': 'foam.livePreviewEditor',
      },
    },
  });

  await vscode.openFile('source.md');
  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.foam-wikilink').count(), { timeout: 10000 })
    .toBeGreaterThanOrEqual(8);

  const tooltip = frame.locator('.foam-hover-tooltip');
  const clearHover = async () => {
    await vscode.page.keyboard.press('Escape');
    await expect.poll(() => tooltip.count(), { timeout: 4000 }).toBe(0);
    await frame.locator('.editor-menu').hover();
  };

  // 1. Note hover (frontmatter stripped)
  await frame.locator('.foam-wikilink', { hasText: 'target' }).first().hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  const noteText = await tooltip.textContent();
  expect(noteText).toContain('Target Title');
  expect(noteText).toContain('Target overview paragraph.');
  expect(noteText).not.toContain('tags: [demo]');
  await clearHover();

  // 2. Alias hover
  await frame.locator('.foam-wikilink', { hasText: 'Custom Alias' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  expect(await tooltip.textContent()).toContain('Target Title');
  await clearHover();

  // 3. Heading hover (excludes sibling)
  await frame.locator('.foam-wikilink', { hasText: 'target#Details' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  const headingText = await tooltip.textContent();
  expect(headingText).toContain('Detailed section text.');
  expect(headingText).not.toContain('Must not appear in Details hover.');
  await clearHover();

  // 4. Block hover (strips trailing ^blk-1)
  await frame.locator('.foam-wikilink', { hasText: 'target#^blk-1' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  expect(await tooltip.textContent()).toContain('Block paragraph content.');
  expect(
    await tooltip.locator('.foam-hover-content').textContent()
  ).not.toContain('^blk-1');
  await clearHover();

  // 5. Same-note heading hover
  await frame.locator('.foam-wikilink', { hasText: '#Local Section' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  expect(await tooltip.textContent()).toContain('Local section content.');
  await clearHover();

  // 6. Missing note (read-only)
  await frame.locator('.foam-wikilink', { hasText: 'missing-note' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  expect(await tooltip.textContent()).toContain('Note does not exist.');
  expect(await tooltip.locator('button').count()).toBe(0);
  await clearHover();

  // 7. Ambiguous note
  await frame.locator('.foam-wikilink', { hasText: 'dup' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  const ambigText = await tooltip.textContent();
  expect(ambigText).toContain('folder-a/dup.md');
  expect(ambigText).toContain('folder-b/dup.md');
  await clearHover();

  // 8. Media metadata only (no <img>)
  await frame.locator('.foam-wikilink', { hasText: 'pic.png' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  const mediaText = await tooltip.textContent();
  expect(mediaText).toContain('Image');
  expect(mediaText).toContain('pic.png');
  expect(await tooltip.locator('img').count()).toBe(0);
  await clearHover();

  // 9. Pointer into long tooltip & internal scroll stays open, Escape dismisses
  await frame.locator('.foam-wikilink', { hasText: 'long-note' }).hover();
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  await tooltip.hover();
  await tooltip.evaluate(el => {
    el.scrollTop = 40;
  });
  await vscode.page.waitForTimeout(150);
  expect(await tooltip.isVisible()).toBe(true);
  await vscode.page.keyboard.press('Escape');
  await expect.poll(() => tooltip.count(), { timeout: 4000 }).toBe(0);

  // 10. Media link keeps its own .foam-media-hover without duplicating .foam-hover-tooltip
  await frame.locator('.foam-media-link').hover();
  await expect
    .poll(() => frame.locator('.foam-media-hover').isVisible(), {
      timeout: 6000,
    })
    .toBe(true);
  expect(await tooltip.count()).toBe(0);
  await frame.locator('.editor-menu').hover();
  await expect
    .poll(() => frame.locator('.foam-media-hover').count(), { timeout: 4000 })
    .toBe(0);

  // 11. Switch to Source Mode and verify hover still works
  await frame.locator('.editor-menu > button').click();
  await frame.getByRole('menuitemradio', { name: 'Source Mode' }).click();
  await expect
    .poll(() => frame.locator('.foam-live-preview').count(), { timeout: 4000 })
    .toBe(0);
  const sourceLine = frame
    .locator('.cm-line', { hasText: '[[target]]' })
    .first();
  const box = await sourceLine.boundingBox();
  expect(box).not.toBeNull();
  await vscode.page.mouse.move(box!.x + 65, box!.y + box!.height / 2);
  await expect.poll(() => tooltip.isVisible(), { timeout: 6000 }).toBe(true);
  expect(await tooltip.textContent()).toContain('Target Title');
  await vscode.page.keyboard.press('Escape');
  await expect.poll(() => tooltip.count(), { timeout: 4000 }).toBe(0);

  // 12. Switch back to Live Preview and verify click navigation still works
  await frame.locator('.editor-menu > button').click();
  await frame.getByRole('menuitemradio', { name: 'Live Preview' }).click();
  await expect
    .poll(() => frame.locator('.foam-live-preview').count(), { timeout: 4000 })
    .toBe(1);
  await frame.locator('.foam-wikilink', { hasText: 'target' }).first().click();
  await expect
    .poll(() => vscode.page.getByRole('tab', { name: /target\.md/ }).count(), {
      timeout: 8000,
    })
    .toBeGreaterThanOrEqual(1);
});
