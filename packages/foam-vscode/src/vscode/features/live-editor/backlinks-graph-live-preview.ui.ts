import type { EditorView } from '@codemirror/view';
import type { Frame } from 'playwright-core';
import { expect, test } from 'vitest';
import { openVSCode, type VSCodeWindow } from '../../../test/ui/vscode-window';

const TOMATOES_DOC = [
  '# Tomatoes',
  '',
  ...Array.from({ length: 30 }, (_, i) => `Tomatoes filler line ${i + 1}.`),
  '',
  'Curling leaves: check the [[watering]].',
  '',
  'Bottom note line.',
].join('\n');

const FILES = {
  'watering.md': '# Watering\n\nWater in the morning.\n',
  'tomatoes.md': TOMATOES_DOC,
  'courgettes.md': '# Courgettes\n\nNeeds deep [[watering]] once a week.\n',
  'garlic.md': '# Garlic\n\nPlant single cloves in autumn.\n',
};

const DRAWN = { timeout: 15_000 };

async function findLivePreviewFrame(
  vscode: VSCodeWindow,
  textNeedle: string
): Promise<Frame | undefined> {
  for (const frame of vscode.page.frames()) {
    const matched = await frame
      .evaluate(needle => {
        const root = document.querySelector('.foam-live-preview');
        const content = document.querySelector('.cm-content') as
          | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
          | null;
        if (!root || !content) return false;
        const text = content.cmTile?.root?.view?.state.doc.toString() ?? '';
        return text.includes(needle);
      }, textNeedle)
      .catch(() => false);
    if (matched) return frame;
  }
  return undefined;
}

test('integrates Connections and Foam Graph with Live Preview without global Markdown association', async () => {
  const vscode = await openVSCode({
    files: FILES,
    settings: {},
  });

  // 1. Open watering.md in Live Preview (without global *.md association)
  await vscode.openFile('watering.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  let wateringFrame: Frame | undefined;
  await expect
    .poll(async () => {
      wateringFrame = await findLivePreviewFrame(vscode, '# Watering');
      return !!wateringFrame;
    }, DRAWN)
    .toBe(true);

  // 2. Connections lists Tomatoes and Courgettes backlinks
  await vscode.page.getByRole('button', { name: /^Connections/ }).click();
  const connections = vscode.page.getByRole('tree', { name: 'Connections' });
  const rows = () =>
    connections
      .getByRole('treeitem')
      .evaluateAll(items => items.map(i => i.getAttribute('aria-label')));
  await expect
    .poll(rows, { ...DRAWN, message: 'Connections lists backlinks' })
    .toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Courgettes/),
        expect.stringMatching(/^Tomatoes/),
      ])
    );

  // 3. Click backlink occurrence under Tomatoes -> opens in Live Preview & reveals + highlights line
  await connections
    .getByRole('treeitem', { name: /check the \[\[watering\]\]/ })
    .click();

  await expect
    .poll(
      () =>
        vscode.page
          .getByRole('main')
          .getByRole('tab', { name: /^tomatoes\.md/ })
          .getAttribute('aria-selected'),
      { ...DRAWN, message: 'tomatoes.md tab is selected' }
    )
    .toBe('true');

  let tomatoesFrame: Frame | undefined;
  await expect
    .poll(
      async () => {
        tomatoesFrame = await findLivePreviewFrame(vscode, '# Tomatoes');
        return !!tomatoesFrame;
      },
      {
        ...DRAWN,
        message: 'tomatoes.md opened in Live Preview (not TextEditor)',
      }
    )
    .toBe(true);

  await expect
    .poll(
      async () =>
        tomatoesFrame!.evaluate(() => {
          const marks = Array.from(
            document.querySelectorAll<HTMLElement>('.foam-reveal-highlight')
          );
          const content = document.querySelector('.cm-content') as
            | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            | null;
          const scrollTop =
            content?.cmTile?.root?.view?.scrollDOM.scrollTop ?? 0;
          return {
            joined: marks.map(m => m.textContent ?? '').join('\n'),
            scrollTop,
          };
        }),
      { ...DRAWN, message: 'tomatoes.md reveals and highlights backlink line' }
    )
    .toMatchObject({
      joined: expect.stringContaining('Curling leaves: check the watering.'),
      scrollTop: expect.any(Number),
    });
  const scrollAfterReveal = await tomatoesFrame!.evaluate(() => {
    const content = document.querySelector('.cm-content') as
      | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
      | null;
    return content?.cmTile?.root?.view?.scrollDOM.scrollTop ?? 0;
  });
  expect(scrollAfterReveal).toBeGreaterThan(0);

  // 4. Show Graph while tomatoes.md is active in Live Preview -> initially selects tomatoes.md
  await vscode.runCommand('Foam: Show Graph');
  const graph = await vscode.webview('foam-graph');
  await expect
    .poll(
      () =>
        graph.evaluate(() => {
          const el = document.querySelector('foam-graph') as any;
          const ids = el?.selectedNodeIds
            ? Array.from(el.selectedNodeIds as Set<string>)
            : [];
          return ids;
        }),
      { ...DRAWN, message: 'Graph initially selects active Live Preview note' }
    )
    .toEqual([expect.stringMatching(/tomatoes\.md$/i)]);

  // 5. Switch back to watering.md Live Preview tab -> Graph selection updates
  await vscode.page
    .getByRole('main')
    .getByRole('tab', { name: /^watering\.md/ })
    .click();
  await expect
    .poll(
      () =>
        graph.evaluate(() => {
          const el = document.querySelector('foam-graph') as any;
          const ids = el?.selectedNodeIds
            ? Array.from(el.selectedNodeIds as Set<string>)
            : [];
          return ids;
        }),
      { ...DRAWN, message: 'Graph selection follows Live Preview tab switch' }
    )
    .toEqual([expect.stringMatching(/watering\.md$/i)]);

  // 6. Edit watering.md in Live Preview to link [[garlic]] + save -> Connections & Graph update
  await expect
    .poll(async () => {
      wateringFrame = await findLivePreviewFrame(vscode, '# Watering');
      return !!wateringFrame;
    }, DRAWN)
    .toBe(true);
  await wateringFrame!.locator('.cm-line').last().click();
  await vscode.page.keyboard.type('Also see [[garlic]].');
  // Escape any autocomplete popup before saving
  await vscode.page.keyboard.press('Escape');
  await vscode.page.keyboard.press('ControlOrMeta+s');

  await expect
    .poll(rows, {
      ...DRAWN,
      message: 'Connections updates with garlic after save',
    })
    .toEqual(expect.arrayContaining([expect.stringMatching(/^Garlic/)]));

  await expect
    .poll(
      () =>
        graph.evaluate(() => {
          const el = document.querySelector('foam-graph') as any;
          const links: Array<{ source: string; target: string }> =
            el?.graphData?.links ?? [];
          return links.some(
            l =>
              /watering\.md$/i.test(l.source) && /garlic\.md$/i.test(l.target)
          );
        }),
      { ...DRAWN, message: 'Graph data updates with new link after save' }
    )
    .toBe(true);

  // 7. Click garlic.md node in Graph -> opens garlic.md in Live Preview in column 1, Graph stays open
  await graph.evaluate(() => {
    const el = document.querySelector('foam-graph') as any;
    const nodeIds = Object.keys(el?.graphData?.nodeInfo ?? {});
    const garlicId = nodeIds.find(id => /garlic\.md$/i.test(id));
    if (!garlicId) throw new Error('garlic.md node not found in graphData');
    el.dispatchEvent(
      new CustomEvent('node-click', {
        detail: garlicId,
        bubbles: true,
        composed: true,
      })
    );
  });

  await expect
    .poll(
      () =>
        vscode.page
          .getByRole('main')
          .getByRole('tab', { name: /^garlic\.md/ })
          .getAttribute('aria-selected'),
      { ...DRAWN, message: 'garlic.md tab opened & selected from Graph click' }
    )
    .toBe('true');

  await expect
    .poll(async () => !!(await findLivePreviewFrame(vscode, '# Garlic')), {
      ...DRAWN,
      message: 'garlic.md opened in Live Preview (not TextEditor)',
    })
    .toBe(true);

  // Graph tab still open
  expect(
    await vscode.page
      .getByRole('main')
      .getByRole('tab', { name: /^Foam Graph/ })
      .isVisible()
  ).toBe(true);
});
