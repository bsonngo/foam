import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const SAMPLE_PNG_256 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAA1UlEQVR4nO3BMQEAAADCoPVP7WULoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAGwEtAAHMpTgHAAAAAElFTkSuQmCC',
  'base64'
);

function makeSilentWav(): Uint8Array {
  const sampleRate = 8000;
  const dataSize = 800;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++)
      view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).fill(128);
  return new Uint8Array(buffer);
}

test('preserves forward and reverse drag selection across mixed block previews', async () => {
  const source = [
    'Top selectable text',
    '',
    '$$',
    'x^2 + y^2',
    '$$',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '![[target]]',
    '![[target]]',
    '',
    'Bottom selectable text',
  ].join('\n');
  const vscode = await openVSCode({
    files: {
      'source.md': source,
      'target.md': '# Embedded target\nTarget body',
    },
  });
  await vscode.openFile('source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect.poll(() => frame.locator('.foam-math-display').count()).toBe(1);
  await expect.poll(() => frame.locator('.foam-mermaid').count()).toBe(1);
  await expect.poll(() => frame.locator('.foam-note-embed').count()).toBe(2);
  await expect
    .poll(() => frame.locator('.foam-note-embed-content').first().innerText())
    .toContain('Target body');

  for (const [index, reverse] of [false, true].entries()) {
    if (index > 0) await frame.getByText('Top selectable text').click();
    const first = await frame.locator('.cm-line').first().boundingBox();
    const last = await frame.locator('.cm-line').last().boundingBox();
    if (!first || !last) throw new Error('Editor lines are not drawn');
    const start = reverse ? last : first;
    const end = reverse ? first : last;

    await vscode.page.mouse.move(start.x + 2, start.y + start.height / 2);
    await vscode.page.mouse.down();
    await vscode.page.mouse.move(
      end.x + end.width - 2,
      end.y + end.height / 2,
      {
        steps: 18,
      }
    );
    await vscode.page.mouse.up();

    const result = await frame.evaluate(() => {
      const content = document.querySelector('.cm-content') as HTMLElement & {
        cmTile: { root: { view: EditorView } };
      };
      const view = content.cmTile.root.view;
      const selection = view.state.selection.main;
      return {
        anchor: selection.anchor,
        head: selection.head,
        text: view.state.doc.sliceString(selection.from, selection.to),
        document: view.state.doc.toString(),
      };
    });
    expect(reverse ? result.anchor : result.head).toBeGreaterThan(
      reverse ? result.head : result.anchor
    );
    expect(result.text).toContain('$$\nx^2 + y^2\n$$');
    expect(result.text).toContain('```mermaid');
    expect(result.text).toContain('![[target]]');
    expect(result.document).toBe(source);
  }
});

test('reverse drag across tall scrollable mixed widgets reaches top without scroll oscillation', async () => {
  const iconPng = SAMPLE_PNG_256;
  const audioWav = makeSilentWav();

  const source = [
    'Top selectable text line one',
    '',
    '![Foam Icon](icon.png)',
    '',
    '![[sample.wav]]',
    '',
    '$$',
    '\\begin{aligned}',
    'a_1 &= b_1 + c_1 \\\\',
    'a_2 &= b_2 + c_2 \\\\',
    'a_3 &= b_3 + c_3 \\\\',
    'a_4 &= b_4 + c_4',
    '\\end{aligned}',
    '$$',
    '',
    '```mermaid',
    'flowchart TD',
    '  A[Step 1] --> B[Step 2]',
    '  B --> C[Step 3]',
    '  C --> D[Step 4]',
    '  D --> E[Step 5]',
    '  E --> F[Step 6]',
    '  F --> G[Step 7]',
    '```',
    '',
    '![[target]]',
    '',
    '![[target#Summary]]',
    '',
    'Bottom selectable text line final',
  ].join('\n');

  const targetNote = [
    '# Embedded Target Note',
    '',
    'First paragraph of embedded target note with enough text to occupy vertical space in the live preview card.',
    '',
    'Second paragraph of embedded target note to make the embed card noticeably tall inside the editor viewport.',
    '',
    'Third paragraph of embedded target note for realistic scroll geometry.',
    '',
    '## Summary',
    '',
    'Summary bullet one with details.',
    'Summary bullet two with more details.',
    'Summary bullet three with final details.',
  ].join('\n');

  const vscode = await openVSCode({
    files: {
      'source.md': source,
      'target.md': targetNote,
      'icon.png': iconPng,
      'sample.wav': audioWav,
    },
  });
  await vscode.openFile('source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.foam-block-image.foam-image-loaded').count(), {
      timeout: 15000,
    })
    .toBe(1);
  await expect
    .poll(() => frame.locator('.foam-audio-widget audio').count(), {
      timeout: 15000,
    })
    .toBe(1);
  await expect
    .poll(() => frame.locator('.foam-math-display').count(), { timeout: 15000 })
    .toBe(1);
  await expect
    .poll(() => frame.locator('.foam-mermaid-diagram svg').count(), {
      timeout: 15000,
    })
    .toBe(1);
  await expect
    .poll(() => frame.locator('.foam-note-embed').count(), { timeout: 15000 })
    .toBe(2);
  await expect
    .poll(() => frame.locator('.foam-note-embed-content').first().innerText(), {
      timeout: 15000,
    })
    .toContain('First paragraph');

  // Scroll to bottom and attach a bounded scroll/selection observer
  await frame.evaluate(() => {
    const content = document.querySelector('.cm-content') as HTMLElement & {
      cmTile: { root: { view: EditorView } };
    };
    const view = content.cmTile.root.view;
    view.dispatch({ selection: { anchor: 0 } });
    const scroller = document.querySelector('.cm-scroller') as HTMLElement;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await vscode.page.waitForTimeout(250);

  await frame.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller') as HTMLElement;
    const w = window as unknown as {
      __scrollStops?: number[];
      __scrollCleanup?: () => void;
    };
    w.__scrollCleanup?.();
    const stops: number[] = [Math.round(scroller.scrollTop)];
    w.__scrollStops = stops;
    const onScroll = () => {
      if (stops.length < 300) stops.push(Math.round(scroller.scrollTop));
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    w.__scrollCleanup = () => scroller.removeEventListener('scroll', onScroll);
  });

  const bottomLine = await frame
    .locator('.cm-line', { hasText: 'Bottom selectable text line final' })
    .boundingBox();
  const scrollerBox = await frame.locator('.cm-scroller').boundingBox();
  if (!bottomLine || !scrollerBox) {
    throw new Error('Missing bottomLine or scrollerBox');
  }

  const startX = bottomLine.x + bottomLine.width - 10;
  const startY = bottomLine.y + bottomLine.height / 2;
  const topEdgeY = scrollerBox.y + 1;

  await vscode.page.mouse.move(startX, startY);
  await vscode.page.mouse.down();

  const steps = 25;
  for (let i = 1; i <= steps; i++) {
    const y = startY + ((topEdgeY - startY) * i) / steps;
    await vscode.page.mouse.move(startX, y);
    await vscode.page.waitForTimeout(35);
  }
  // Hold near top edge until autoscroll reaches scrollTop = 0
  for (let i = 0; i < 140; i++) {
    await vscode.page.mouse.move(startX, topEdgeY + (i % 2 === 0 ? 0 : 1));
    await vscode.page.waitForTimeout(60);
    const topNow = await frame.evaluate(
      () => (document.querySelector('.cm-scroller') as HTMLElement).scrollTop
    );
    if (topNow <= 0) break;
  }

  await vscode.page.mouse.up();
  await vscode.page.waitForTimeout(200);

  const result = await frame.evaluate(() => {
    const w = window as unknown as {
      __scrollStops?: number[];
      __scrollCleanup?: () => void;
    };
    w.__scrollCleanup?.();
    const scroller = document.querySelector('.cm-scroller') as HTMLElement;
    const content = document.querySelector('.cm-content') as HTMLElement & {
      cmTile: { root: { view: EditorView } };
    };
    const view = content.cmTile.root.view;
    const sel = view.state.selection.main;
    const stops = w.__scrollStops ?? [];
    let reversals = 0;
    let lastDir = 0;
    for (let i = 1; i < stops.length; i++) {
      const delta = stops[i] - stops[i - 1];
      if (Math.abs(delta) >= 5) {
        const dir = delta > 0 ? 1 : -1;
        if (lastDir !== 0 && dir !== lastDir) reversals++;
        lastDir = dir;
      }
    }
    return {
      reversals,
      scrollTop: Math.round(scroller.scrollTop),
      anchor: sel.anchor,
      head: sel.head,
      selected: view.state.doc.sliceString(sel.from, sel.to),
      document: view.state.doc.toString(),
    };
  });

  expect(result.reversals).toBe(0);
  expect(result.scrollTop).toBe(0);
  expect(result.anchor).toBeGreaterThan(result.head);
  expect(result.head).toBeLessThanOrEqual(
    'Top selectable text line one'.length
  );
  expect(result.selected).toContain('![Foam Icon](icon.png)');
  expect(result.selected).toContain('![[sample.wav]]');
  expect(result.selected).toContain('\\begin{aligned}');
  expect(result.selected).toContain('```mermaid');
  expect(result.selected).toContain('![[target]]');
  expect(result.selected).toContain('![[target#Summary]]');
  expect(result.document).toBe(source);
});
