import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const SMALL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAIklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAA8G4wQAABiwCo9wAAAABJRU5ErkJggg==',
  'base64'
);
const WIDE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAABXgAAAEsCAIAAAD2OUySAAAE3ElEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwL8BPCkAAaHuxa4AAAAASUVORK5CYII=',
  'base64'
);
const TALL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAASwAAASwCAIAAADOg+C9AAAEL0lEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAODPAIBgAAHhD0H0AAAAAElFTkSuQmCC',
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

test('responsive widget layout holds at narrow, medium, and wide editor widths', async () => {
  const longNoteLines = [
    '# Long Embedded Target',
    '',
    'Key block paragraph for block fragment embed. ^key-block',
    '',
    '| Column Alpha | Column Beta | Column Gamma | Column Delta | Column Epsilon | Column Zeta | Column Eta |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| LongCellValueAlpha0001 | LongCellValueBeta0002 | LongCellValueGamma0003 | LongCellValueDelta0004 | LongCellValueEpsilon0005 | LongCellValueZeta0006 | LongCellValueEta0007 |',
    '',
    '```ts',
    'const veryLongLineOfCode = "abcdefghijklmnopqrstuvwxyz0123456789_abcdefghijklmnopqrstuvwxyz0123456789_abcdefghijklmnopqrstuvwxyz0123456789";',
    '```',
    '',
  ];
  for (let i = 1; i <= 24; i++) {
    longNoteLines.push(
      `Paragraph ${i}: Embedded note body text to force internal vertical scrolling above the 600px / 70vh height cap.`,
      ''
    );
  }
  longNoteLines.push(
    '## Summary',
    '',
    'Summary section content for heading fragment embed.'
  );

  const source = [
    'Full-width ordinary Markdown paragraph at the top of the document.',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '$$',
    'f(x) = a_0 + a_1 x + a_2 x^2 + a_3 x^3 + a_4 x^4 + a_5 x^5 + a_6 x^6 + a_7 x^7 + a_8 x^8 + a_9 x^9 + a_{10} x^{10} + a_{11} x^{11} + a_{12} x^{12} + a_{13} x^{13} + a_{14} x^{14}',
    '$$',
    '',
    '$$',
    '\\frac{\\frac{a + b}{c + d} + \\frac{e + f}{g + h}}{\\frac{i + j}{k + l} + \\frac{m + n}{p + q}}',
    '$$',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[Start] --> B[End]',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  N1[Node One] --> N2[Node Two] --> N3[Node Three] --> N4[Node Four] --> N5[Node Five] --> N6[Node Six] --> N7[Node Seven] --> N8[Node Eight] --> N9[Node Nine] --> N10[Node Ten]',
    '```',
    '',
    '![[long-target]]',
    '![[long-target#Summary]]',
    '![[long-target#^key-block]]',
    '',
    '![Small](small.png)',
    '',
    '![Wide](wide.png)',
    '',
    '![Tall](tall.png)',
    '',
    '![[sample.wav]]',
    '',
    'Bottom selectable text.',
  ].join('\n');

  const vscode = await openVSCode({
    files: {
      'source.md': source,
      'long-target.md': longNoteLines.join('\n'),
      'small.png': SMALL_PNG,
      'wide.png': WIDE_PNG,
      'tall.png': TALL_PNG,
      'sample.wav': makeSilentWav(),
    },
  });

  await vscode.openFile('source.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');

  // Wait for top-of-document widgets (KaTeX, Mermaid, first Note Embed)
  await expect
    .poll(() => frame.locator('.foam-math-display').count(), { timeout: 15000 })
    .toBe(3);
  await expect
    .poll(() => frame.locator('.foam-mermaid-diagram svg').count(), {
      timeout: 15000,
    })
    .toBe(2);
  await expect
    .poll(() => frame.locator('.foam-note-embed').count(), { timeout: 15000 })
    .toBeGreaterThanOrEqual(1);
  await expect
    .poll(() => frame.locator('.foam-note-embed-content').first().innerText(), {
      timeout: 15000,
    })
    .toContain('Paragraph 24');

  const widths = [
    { name: 'WIDE', width: 1320 },
    { name: 'MEDIUM', width: 820 },
    { name: 'NARROW', width: 420 },
  ];

  for (const { name, width } of widths) {
    // Resize the outer #editor width in the webview to simulate exact pane widths
    await frame.evaluate(targetWidth => {
      const editor = document.getElementById('editor') as HTMLElement;
      editor.style.width = `${targetWidth}px`;
      editor.style.maxWidth = `${targetWidth}px`;
      const scroller = document.querySelector('.cm-scroller') as HTMLElement;
      scroller.scrollTop = 0;
    }, width);
    await vscode.page.waitForTimeout(250);

    // Move pointer out of widgets so resting styles apply
    await vscode.page.mouse.move(10, 10);
    await vscode.page.waitForTimeout(100);

    const topMetrics = await frame.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller') as HTMLElement;
      const firstLine = document.querySelector('.cm-line') as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(firstLine);
      const textLeft = range.getClientRects()[0]?.left ?? 0;
      const leftDelta = (el: Element | null | undefined) =>
        el ? Math.round(el.getBoundingClientRect().left - textLeft) : null;

      const maths = Array.from(
        document.querySelectorAll<HTMLElement>('.foam-math-display')
      );
      const shortMath = maths[0];
      const longMath = maths[1];
      const longMathKatex =
        longMath?.querySelector<HTMLElement>('.katex-display');
      const mermaids = Array.from(
        document.querySelectorAll<HTMLElement>('.foam-mermaid')
      );
      const smallMermaidPanel = mermaids[0]?.querySelector<HTMLElement>(
        '.foam-mermaid-panel'
      );
      const wideMermaidDiagram = mermaids[1]?.querySelector<HTMLElement>(
        '.foam-mermaid-diagram'
      );
      const wideMermaidSvg = mermaids[1]?.querySelector<SVGSVGElement>('svg');
      const wideMermaidPanel = mermaids[1]?.querySelector<HTMLElement>(
        '.foam-mermaid-panel'
      );
      const longEmbed = document.querySelector<HTMLElement>('.foam-note-embed');
      const longEmbedHeader = longEmbed?.querySelector<HTMLElement>('header');
      const longEmbedBody = longEmbed?.querySelector<HTMLElement>(
        '.foam-note-embed-content'
      );
      const embedStyle = longEmbed ? getComputedStyle(longEmbed) : null;
      return {
        scrollerClientWidth: Math.round(scroller.clientWidth),
        scrollerScrollWidth: Math.round(scroller.scrollWidth),
        alignmentTop: {
          math: leftDelta(shortMath),
          mermaid: leftDelta(smallMermaidPanel),
          embed: leftDelta(longEmbed),
        },
        restingStyles: {
          mathBorder: shortMath
            ? getComputedStyle(shortMath).borderTopColor
            : null,
          mathBtnOpacity: shortMath
            ? getComputedStyle(
                shortMath.querySelector('.foam-math-source-button')!
              ).opacity
            : null,
          mermaidBorder: smallMermaidPanel
            ? getComputedStyle(smallMermaidPanel).borderTopColor
            : null,
          mermaidBtnOpacity: mermaids[0]
            ? getComputedStyle(
                mermaids[0].querySelector('.foam-mermaid-source-button')!
              ).opacity
            : null,
          embedBorderLeft: embedStyle
            ? parseFloat(embedStyle.borderLeftWidth)
            : 0,
          embedBorderTop: embedStyle
            ? parseFloat(embedStyle.borderTopWidth)
            : -1,
          embedBorderRight: embedStyle
            ? parseFloat(embedStyle.borderRightWidth)
            : -1,
          embedBorderBottom: embedStyle
            ? parseFloat(embedStyle.borderBottomWidth)
            : -1,
          embedBg: embedStyle?.backgroundColor ?? null,
        },
        longMath: longMath
          ? {
              clientWidth: Math.round(longMath.clientWidth),
              scrollWidth: Math.round(longMath.scrollWidth),
              overflowX: getComputedStyle(longMath).overflowX,
              katexLeftAtZero: longMathKatex
                ? Math.round(
                    longMathKatex.getBoundingClientRect().left -
                      longMath.getBoundingClientRect().left
                  )
                : null,
            }
          : null,
        wideMermaid: wideMermaidDiagram
          ? {
              panelWidth: wideMermaidPanel
                ? Math.round(wideMermaidPanel.getBoundingClientRect().width)
                : null,
              diagramClientWidth: Math.round(wideMermaidDiagram.clientWidth),
              diagramScrollWidth: Math.round(wideMermaidDiagram.scrollWidth),
              svgWidthAttr: wideMermaidSvg?.getAttribute('width'),
              svgStyleAttr: wideMermaidSvg?.getAttribute('style'),
              svgViewBox: wideMermaidSvg?.getAttribute('viewBox'),
              svgRectWidth: wideMermaidSvg
                ? Math.round(wideMermaidSvg.getBoundingClientRect().width)
                : null,
            }
          : null,
        longEmbed: longEmbed
          ? {
              cardWidth: Math.round(longEmbed.getBoundingClientRect().width),
              bodyHeight: longEmbedBody
                ? Math.round(longEmbedBody.getBoundingClientRect().height)
                : null,
              bodyScrollHeight: longEmbedBody?.scrollHeight ?? null,
              bodyClientHeight: longEmbedBody?.clientHeight ?? null,
              headerOutsideBody:
                !!longEmbedHeader &&
                !!longEmbedBody &&
                !longEmbedBody.contains(longEmbedHeader),
            }
          : null,
      };
    });

    // Scroll to bottom to measure images and audio
    await frame.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller') as HTMLElement;
      scroller.scrollTop = scroller.scrollHeight;
    });
    await vscode.page.waitForTimeout(300);
    await frame.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller') as HTMLElement;
      scroller.scrollTop = scroller.scrollHeight;
    });
    await expect
      .poll(
        () => frame.locator('.foam-block-image.foam-image-loaded').count(),
        {
          timeout: 10000,
        }
      )
      .toBeGreaterThanOrEqual(2);
    await expect
      .poll(() => frame.locator('.foam-audio-widget audio').count(), {
        timeout: 15000,
      })
      .toBe(1);
    await vscode.page.waitForTimeout(150);

    const bottomMetrics = await frame.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller') as HTMLElement;
      const lastLine = Array.from(
        document.querySelectorAll<HTMLElement>('.cm-line')
      ).at(-1)!;
      const range = document.createRange();
      range.selectNodeContents(lastLine);
      const textLeft = range.getClientRects()[0]?.left ?? 0;
      const imgs = Array.from(
        document.querySelectorAll<HTMLImageElement>('.foam-block-image img')
      );
      const audio = document.querySelector<HTMLAudioElement>(
        '.foam-audio-widget audio'
      );
      return {
        scrollerClientWidthBottom: Math.round(scroller.clientWidth),
        scrollerScrollWidthBottom: Math.round(scroller.scrollWidth),
        images: imgs.map(img => ({
          alt: img.alt,
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          rectW: Math.round(img.getBoundingClientRect().width),
          rectH: Math.round(img.getBoundingClientRect().height),
          leftDelta: Math.round(img.getBoundingClientRect().left - textLeft),
        })),
        audio: audio
          ? {
              rectW: Math.round(audio.getBoundingClientRect().width),
              leftDelta: Math.round(
                audio.getBoundingClientRect().left - textLeft
              ),
            }
          : null,
      };
    });

    const metrics = { ...topMetrics, ...bottomMetrics };

    // 1. No horizontal overflow on outer .cm-scroller
    expect(metrics.scrollerScrollWidth).toBeLessThanOrEqual(
      metrics.scrollerClientWidth + 2
    );
    expect(metrics.scrollerScrollWidthBottom).toBeLessThanOrEqual(
      metrics.scrollerClientWidthBottom + 2
    );

    // 2. Display KaTeX: long formula scrolls internally when wider than pane, left edge accessible at scrollLeft=0
    expect(metrics.longMath?.overflowX).toBe('auto');
    expect(metrics.longMath?.katexLeftAtZero).toBeGreaterThanOrEqual(0);
    expect(metrics.longMath!.scrollWidth > metrics.longMath!.clientWidth).toBe(
      name !== 'WIDE'
    );

    // 3. Wide Mermaid: card max-width <= 960px, wide diagram scrolls internally at all tested widths
    expect(metrics.wideMermaid!.panelWidth).toBeLessThanOrEqual(960);
    expect(metrics.wideMermaid!.diagramScrollWidth).toBeGreaterThan(
      metrics.wideMermaid!.diagramClientWidth
    );

    // 4. Note Embed: max-width <= 960px, body height capped <= 600px, scrolls internally, header outside body
    expect(metrics.longEmbed!.cardWidth).toBeLessThanOrEqual(960);
    expect(metrics.longEmbed!.bodyHeight).toBeLessThanOrEqual(602);
    expect(metrics.longEmbed!.bodyScrollHeight).toBeGreaterThan(
      metrics.longEmbed!.bodyClientHeight!
    );
    expect(metrics.longEmbed!.headerOutsideBody).toBe(true);

    // 5. Images: small not enlarged, tall capped at <= 720px / 70vh, wide fits pane
    const smallImg = metrics.images.find(i => i.alt === 'Small')!;
    const wideImg = metrics.images.find(i => i.alt === 'Wide')!;
    const tallImg = metrics.images.find(i => i.alt === 'Tall')!;
    expect(smallImg.rectW).toBeLessThanOrEqual(64);
    expect(wideImg.rectW).toBeLessThanOrEqual(
      metrics.scrollerClientWidthBottom
    );
    expect(tallImg.rectH).toBeLessThanOrEqual(720);

    // 6. Audio: max-width <= 560px, fits pane, left-aligned
    expect(metrics.audio!.rectW).toBeLessThanOrEqual(
      Math.min(560, metrics.scrollerClientWidthBottom)
    );
    expect(Math.abs(metrics.audio!.leftDelta)).toBeLessThanOrEqual(2);

    // 7. S7.5c Obsidian-style left alignment, borderless math/mermaid at rest, and left-accent note embed
    expect(Math.abs(metrics.alignmentTop.math!)).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics.alignmentTop.mermaid!)).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics.alignmentTop.embed!)).toBeLessThanOrEqual(2);
    expect(Math.abs(smallImg.leftDelta)).toBeLessThanOrEqual(2);
    expect(Math.abs(wideImg.leftDelta)).toBeLessThanOrEqual(2);
    expect(Math.abs(tallImg.leftDelta)).toBeLessThanOrEqual(2);

    expect(metrics.restingStyles.mathBorder).toBe('rgba(0, 0, 0, 0)');
    expect(metrics.restingStyles.mathBtnOpacity).toBe('0');
    expect(metrics.restingStyles.mermaidBorder).toBe('rgba(0, 0, 0, 0)');
    expect(metrics.restingStyles.mermaidBtnOpacity).toBe('0');
    expect(metrics.restingStyles.embedBorderLeft).toBeGreaterThan(0);
    expect(metrics.restingStyles.embedBorderTop).toBe(0);
    expect(metrics.restingStyles.embedBorderRight).toBe(0);
    expect(metrics.restingStyles.embedBorderBottom).toBe(0);
    expect(metrics.restingStyles.embedBg).toBe('rgba(0, 0, 0, 0)');
  }

  // 8. Verify hover reveals math & mermaid border + source button without geometry shift
  await frame.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller') as HTMLElement;
    scroller.scrollTop = 0;
  });
  await vscode.page.mouse.move(10, 10);
  await vscode.page.waitForTimeout(150);

  const mathLoc = frame.locator('.foam-math-display').first();
  const mathBefore = await mathLoc.boundingBox();
  await mathLoc.hover();
  await expect
    .poll(() =>
      frame.evaluate(
        () =>
          getComputedStyle(document.querySelector('.foam-math-source-button')!)
            .opacity
      )
    )
    .toBe('1');
  const mathAfter = await mathLoc.boundingBox();
  expect(mathAfter?.width).toBe(mathBefore?.width);
  expect(mathAfter?.height).toBe(mathBefore?.height);

  const mermaidLoc = frame.locator('.foam-mermaid').first();
  const mermaidBefore = await mermaidLoc.boundingBox();
  await mermaidLoc.hover();
  await expect
    .poll(() =>
      frame.evaluate(
        () =>
          getComputedStyle(
            document.querySelector('.foam-mermaid-source-button')!
          ).opacity
      )
    )
    .toBe('1');
  const mermaidAfter = await mermaidLoc.boundingBox();
  expect(mermaidAfter?.width).toBe(mermaidBefore?.width);
  expect(mermaidAfter?.height).toBe(mermaidBefore?.height);
});
