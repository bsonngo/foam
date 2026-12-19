import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const SOURCE_DOC = [
  '# P05-S1b-A Desktop Acceptance — Start Here',
  '',
  '## A — Heading by exact name',
  '- [[target#Cài đặt]] — should open target.md at heading Cài đặt.',
  '',
  '## C — Self heading',
  '- [[#Self Target]] — should scroll to Self Target near the end of THIS file.',
  '',
  '## L — Regression',
  '- [[target]] — single-click navigation.',
  '',
  ...Array.from({ length: 24 }, (_, i) => `Filler line ${i + 1}\n`),
  '## Self Target',
  '',
  'This heading is the destination for self-heading links and wraps cleanly across multiple visual lines when the viewport is narrow enough to test wrapped per-line highlighting.',
  '- First self list item',
  '',
  '### Self Nested',
  '',
  'Nested self paragraph.',
  '',
  '## Sibling After Self',
  '',
  'Must not be highlighted.',
].join('\n');

const TARGET_DOC = [
  '# Target Note',
  '',
  ...Array.from({ length: 20 }, (_, i) => `Intro filler ${i + 1}\n`),
  '## Cài đặt',
  '',
  'Installation paragraph one.',
  '- Step one',
  '',
  '### Cài đặt nâng cao',
  '',
  'Advanced installation details.',
  '',
  '## Tính năng',
  '',
  'Next sibling section must not be highlighted.',
  '',
  ...Array.from({ length: 20 }, (_, i) => `Bottom filler ${i + 1}\n`),
].join('\n');

async function readHighlightState(
  frame: Awaited<ReturnType<Awaited<ReturnType<typeof openVSCode>>['webview']>>
) {
  return frame.evaluate(() => {
    const marks = Array.from(
      document.querySelectorAll<HTMLElement>('.foam-reveal-highlight')
    );
    const texts = marks.map(el => el.textContent ?? '');
    const widths = marks.map(el => {
      const line = el.closest('.cm-line');
      return {
        text: el.textContent ?? '',
        markWidth: el.getBoundingClientRect().width,
        lineWidth: line ? line.getBoundingClientRect().width : 0,
      };
    });
    const content = document.querySelector('.cm-content') as
      | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
      | null;
    const view = content?.cmTile?.root?.view;
    return {
      count: marks.length,
      joined: texts.join('\n'),
      allNonEmpty: texts.every(t => t.trim().length > 0),
      hasInlineTightMark: widths.some(
        w =>
          w.lineWidth > 0 && w.markWidth > 0 && w.markWidth < w.lineWidth - 20
      ),
      scrollTop: view?.scrollDOM.scrollTop ?? 0,
    };
  });
}

test.each([true, false])(
  'highlights sections across navigation (Markdown association: %s)',
  async associateMarkdown => {
    const vscode = await openVSCode({
      files: {
        'P05-S1b-A-START-HERE.md': SOURCE_DOC,
        'target.md': TARGET_DOC,
      },
      settings: associateMarkdown
        ? {
            'workbench.editorAssociations': {
              '*.md': 'foam.livePreviewEditor',
            },
          }
        : {},
    });

    await vscode.openFile('P05-S1b-A-START-HERE.md');
    if (!associateMarkdown) {
      await vscode.runCommand('View: Reopen Editor With...');
      await vscode.page
        .getByRole('option', { name: /Foam Live Preview/ })
        .click();
    }
    const frame = await vscode.webview('.foam-live-preview');
    await expect
      .poll(() => frame.locator('.foam-wikilink').count())
      .toBeGreaterThanOrEqual(3);

    // 1. Same-document [[#Self Target]] — full section per-line highlight, no raw '## ', sibling excluded
    const selfLink = frame.locator('.foam-wikilink', {
      hasText: '#Self Target',
    });
    const selfBox = await selfLink.boundingBox();
    expect(selfBox).not.toBeNull();
    await vscode.page.mouse.click(
      selfBox!.x + selfBox!.width / 2,
      selfBox!.y + selfBox!.height / 2
    );

    await expect
      .poll(() => readHighlightState(frame), { timeout: 5000 })
      .toMatchObject({
        allNonEmpty: true,
        hasInlineTightMark: true,
      });
    const selfState = await readHighlightState(frame);
    expect(selfState.joined).toContain('Self Target');
    expect(selfState.joined).toContain('First self list item');
    expect(selfState.joined).toContain('Self Nested');
    expect(selfState.joined).toContain('Nested self paragraph.');
    expect(selfState.joined).not.toContain('## Self Target');
    expect(selfState.joined).not.toContain('Sibling After Self');

    // Clicking elsewhere clears the transient highlight
    await frame.locator('.cm-line').first().click();
    await expect
      .poll(async () => (await readHighlightState(frame)).count, {
        timeout: 3000,
      })
      .toBe(0);

    // Scroll back to top so [[target#Cài đặt]] is visible
    await frame.evaluate(() => {
      const content = document.querySelector('.cm-content') as HTMLElement & {
        cmTile: { root: { view: EditorView } };
      };
      const view = content.cmTile.root.view;
      view.scrollDOM.scrollTop = 0;
    });

    // 2. Cross-document [[target#Cài đặt]] when target.md is newly opened
    const headingLink = frame.locator('.foam-wikilink', {
      hasText: 'target#Cài đặt',
    });
    const headingBox = await headingLink.boundingBox();
    expect(headingBox).not.toBeNull();
    await vscode.page.mouse.click(
      headingBox!.x + headingBox!.width / 2,
      headingBox!.y + headingBox!.height / 2
    );

    await expect
      .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
        timeout: 5000,
      })
      .toContain('target.md');

    const targetFrame1 = await vscode.webview('.foam-live-preview');
    await expect
      .poll(() => readHighlightState(targetFrame1), { timeout: 5000 })
      .toMatchObject({
        allNonEmpty: true,
        hasInlineTightMark: true,
      });
    const targetState1 = await readHighlightState(targetFrame1);
    expect(targetState1.joined).toContain('Cài đặt');
    expect(targetState1.joined).toContain('Installation paragraph one.');
    expect(targetState1.joined).toContain('Step one');
    expect(targetState1.joined).toContain('Cài đặt nâng cao');
    expect(targetState1.joined).toContain('Advanced installation details.');
    expect(targetState1.joined).not.toContain('Tính năng');

    // 3. Switch back so target.md is an already-open background tab, then click [[target#Cài đặt]] again
    await vscode.page
      .locator('.tab', { hasText: 'P05-S1b-A-START-HERE.md' })
      .click();
    const sourceFrame2 = await vscode.webview('.foam-live-preview');
    await expect
      .poll(() =>
        sourceFrame2
          .locator('.foam-wikilink', { hasText: 'target#Cài đặt' })
          .count()
      )
      .toBe(1);

    const headingBox2 = await sourceFrame2
      .locator('.foam-wikilink', { hasText: 'target#Cài đặt' })
      .boundingBox();
    expect(headingBox2).not.toBeNull();
    await vscode.page.mouse.click(
      headingBox2!.x + headingBox2!.width / 2,
      headingBox2!.y + headingBox2!.height / 2
    );

    await expect
      .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
        timeout: 5000,
      })
      .toContain('target.md');

    const targetFrame2 = await vscode.webview('.foam-live-preview');
    await expect
      .poll(() => readHighlightState(targetFrame2), { timeout: 5000 })
      .toMatchObject({
        allNonEmpty: true,
        hasInlineTightMark: true,
      });
    const targetState2 = await readHighlightState(targetFrame2);
    expect(targetState2.joined).toContain('Cài đặt');
    expect(targetState2.joined).toContain('Advanced installation details.');
    expect(targetState2.joined).not.toContain('Tính năng');
    expect(targetState2.joined).not.toContain('## ');

    // Keep the target visible in another group, then navigate from the source.
    await vscode.runCommand('View: Move Editor into Next Group');
    await vscode.page
      .locator('.tab', { hasText: 'P05-S1b-A-START-HERE.md' })
      .click();
    const visibleSource = await vscode.webview('.foam-wikilink');
    await visibleSource
      .locator('.foam-wikilink', { hasText: /target#/ })
      .click();
    const visibleTarget = await vscode.webview('.foam-reveal-highlight');
    await expect
      .poll(async () => (await readHighlightState(visibleTarget)).joined)
      .toContain('Advanced installation details.');

    // A non-blue theme token must still produce blue; retain readable opacity.
    for (const token of [
      'rgba(38, 100, 180, 0.35)',
      'rgba(220, 40, 20, 0.4)',
      'rgba(240, 200, 20, 0.2)',
    ]) {
      const pixel = await visibleTarget.evaluate(token => {
        document.body.style.setProperty(
          '--vscode-editor-selectionBackground',
          token
        );
        const mark = document.querySelector<HTMLElement>(
          '.foam-reveal-highlight'
        )!;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        context.fillStyle = getComputedStyle(mark).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      }, token);
      expect(pixel[2]).toBeGreaterThan(pixel[0]);
      expect(pixel[2]).toBeGreaterThan(pixel[1]);
      expect(pixel[3]).toBeGreaterThanOrEqual(76);
      expect(pixel[3]).toBeLessThanOrEqual(128);
    }
    await visibleTarget
      .locator('.cm-line')
      .filter({ hasText: 'Installation paragraph one.' })
      .click();
    await expect
      .poll(async () => (await readHighlightState(visibleTarget)).count)
      .toBe(0);
  }
);
