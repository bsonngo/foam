import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

function fixture(name: string): Buffer {
  return readFileSync(
    path.join(
      process.cwd(),
      'src/vscode/features/live-editor/test/fixtures',
      name
    )
  );
}

test('landscape and Unicode-path block images show their full height', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Before\n![Landscape](./images/landscape.png)\nBetween\n![Unicode](./images/ảnh%20Việt.png)\nAfter\n',
      'images/landscape.png': fixture('landscape.png'),
      'images/ảnh Việt.png': fixture('landscape.png'),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const images = frame.locator('.foam-block-image img');
  await expect.poll(() => images.count()).toBe(2);
  for (const image of await images.all()) {
    await expect
      .poll(() =>
        image.evaluate(node => (node as HTMLImageElement).naturalHeight)
      )
      .toBe(240);
    const layout = await image.evaluate(node => {
      const image = node as HTMLImageElement;
      const box = image.getBoundingClientRect();
      const container = image
        .closest('.foam-block-image')!
        .getBoundingClientRect();
      return {
        imageHeight: box.height,
        imageBottom: box.bottom,
        containerBottom: container.bottom,
      };
    });
    expect(layout.imageHeight).toBe(240);
    expect(layout.imageBottom).toBeLessThanOrEqual(layout.containerBottom + 1);
  }
});

test('portrait and small blocks retain aspect ratio without clipping', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Intro\n![Portrait](./portrait.png)\nText\n![Small](./small.png)\nEnd\n',
      'portrait.png': fixture('portrait.png'),
      'small.png': fixture('small.png'),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  for (const [alt, height] of [
    ['Portrait', 360],
    ['Small', 12],
  ] as const) {
    const image = frame.locator(`.foam-block-image img[alt="${alt}"]`);
    await image.waitFor();
    const layout = await image.evaluate(node => {
      const image = node as HTMLImageElement;
      return {
        height: image.getBoundingClientRect().height,
        bottom: image.getBoundingClientRect().bottom,
        containerBottom: image
          .closest('.foam-block-image')!
          .getBoundingClientRect().bottom,
      };
    });
    expect(layout.height).toBe(height);
    expect(layout.bottom).toBeLessThanOrEqual(layout.containerBottom + 1);
  }
});

test('inline image aligns text at its bottom and images scale in a narrow editor', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md':
        'Before ![Inline](./photo.png) after\n![Block](./photo.png)\nEnd\n',
      'photo.png': fixture('landscape.png'),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  await frame.locator('.foam-inline-image.foam-image-loaded img').waitFor();
  await frame.locator('.foam-block-image img').waitFor();
  const flow = await frame
    .locator('.cm-line')
    .first()
    .evaluate(node => {
      const widget = node.querySelector('.foam-inline-image')!;
      const img = widget.querySelector('img')!;
      const image = img.getBoundingClientRect();
      const box = widget.getBoundingClientRect();
      const line = node.getBoundingClientRect();
      const toolbar = widget.querySelector('.foam-image-toolbar')!;
      const controls = toolbar.getBoundingClientRect();
      const text = [node.firstChild!, node.lastChild!].map(child => {
        const range = document.createRange();
        range.selectNode(child);
        const rect = range.getBoundingClientRect();
        return {
          value: child.textContent,
          bottomOffset: rect.bottom - image.bottom,
          centerOffset: (rect.top + rect.bottom - image.top - image.bottom) / 2,
          left: rect.left,
          right: rect.right,
        };
      });
      return {
        text,
        lineDisplay: getComputedStyle(node).display,
        widgetDisplay: getComputedStyle(widget).display,
        widgetAlign: getComputedStyle(widget).verticalAlign,
        imageDisplay: getComputedStyle(img).display,
        toolbarPosition: getComputedStyle(toolbar).position,
        toolbarTop: controls.top - image.top,
        toolbarRight: image.right - controls.right,
        wrapper: widget.tagName,
        directChild: widget.parentElement === node,
        insertedBreaks: node.querySelectorAll('div, br').length,
        image: {
          width: image.width,
          height: image.height,
          left: image.left,
          right: image.right,
        },
        fullyContained: [box, line].every(
          bounds =>
            bounds.top <= image.top + 1 && bounds.bottom >= image.bottom - 1
        ),
      };
    });
  console.info('Inline image geometry', flow);
  const [before, after] = flow.text;
  expect(before.value).toBe('Before ');
  expect(after.value).toBe(' after');
  expect(before.right).toBeLessThanOrEqual(flow.image.left + 1);
  expect(flow.image.right).toBeLessThanOrEqual(after.left + 1);
  expect(flow.image).toMatchObject({ width: 480, height: 240 });
  expect(flow.fullyContained).toBe(true);
  expect(Math.abs(before.bottomOffset - after.bottomOffset)).toBeLessThan(1);
  for (const text of flow.text) {
    expect(Math.abs(text.bottomOffset)).toBeLessThan(8);
    expect(text.centerOffset).toBeGreaterThan(flow.image.height / 3);
  }
  expect(flow).toMatchObject({
    lineDisplay: 'block',
    widgetDisplay: 'inline-block',
    widgetAlign: 'text-bottom',
    imageDisplay: 'block',
    toolbarPosition: 'absolute',
    wrapper: 'SPAN',
    directChild: true,
    insertedBreaks: 0,
  });
  for (const inset of [flow.toolbarTop, flow.toolbarRight]) {
    expect(inset).toBeGreaterThanOrEqual(0);
    expect(inset).toBeLessThan(12);
  }
  await frame.locator('.cm-editor').evaluate(node => {
    (node as HTMLElement).style.width = '300px';
  });
  for (const selector of ['.foam-inline-image img', '.foam-block-image img']) {
    const image = frame.locator(selector);
    const dimensions = await image.evaluate(node => {
      const image = node as HTMLImageElement;
      const rect = image.getBoundingClientRect();
      const bounds = node.closest('.cm-content')!.getBoundingClientRect();
      return {
        width: rect.width,
        height: rect.height,
        fits: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1,
      };
    });
    expect(dimensions.width).toBeLessThanOrEqual(300);
    expect(dimensions.width / dimensions.height).toBeCloseTo(2, 1);
    expect(dimensions.fits).toBe(true);
  }
});

test('missing and rejected images show distinct compact fallbacks', async () => {
  const vscode = await openVSCode({
    files: {
      'note.md': [
        'Intro',
        '![Missing](./images/not-found.png)',
        '![Outside](../outside.png)',
        '![Scheme](https://example.com/photo.png)',
        '![Type](./image.svg)',
        '![Large](./large.png)',
      ].join('\n'),
      'image.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'large.png': Buffer.alloc(1024 * 1024 + 1),
    },
  });
  await vscode.openFile('note.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  const frame = await vscode.webview('.foam-live-preview');
  const errors = frame.locator('.foam-block-image.foam-image-error');
  await expect.poll(() => errors.count()).toBe(5);
  expect(await errors.allTextContents()).toEqual([
    '"./images/not-found.png" could not be found.',
    'Image is outside this workspace.',
    'Image source is not supported.',
    'Image format is not supported.',
    'Image exceeds the 1 MiB limit.',
  ]);
  expect(await frame.locator('.foam-block-image img').count()).toBe(0);
  const heights = await errors.evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().height)
  );
  expect(heights.every(height => height < 100)).toBe(true);
  for (const width of ['100%', '220px']) {
    await frame.locator('.cm-editor').evaluate((node, width) => {
      (node as HTMLElement).style.width = width;
    }, width);
    const layout = await errors.first().evaluate(node => {
      const style = getComputedStyle(node);
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return {
        background: style.backgroundColor,
        color: style.color,
        editorColor: getComputedStyle(node.closest('.cm-editor')!).color,
        x: (text.left + text.right - box.left - box.right) / 2,
        y: (text.top + text.bottom - box.top - box.bottom) / 2,
      };
    });
    expect(layout.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(layout.color).toBe(layout.editorColor);
    expect(Math.abs(layout.x)).toBeLessThan(2);
    expect(Math.abs(layout.y)).toBeLessThan(2);
  }
});
