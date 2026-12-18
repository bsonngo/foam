import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('blocks Mermaid directive and frontmatter security overrides in the real webview DOM', async () => {
  const vscode = await openVSCode({
    files: {
      'mermaid-security.md': [
        'Before diagram',
        '',
        '```mermaid',
        '---',
        'config:',
        '  htmlLabels: true',
        '  flowchart:',
        '    htmlLabels: true',
        '  themeCSS: "body { background: rgb(1, 2, 3); }"',
        '---',
        '%%{init: {"htmlLabels": true, "flowchart": {"htmlLabels": true}, "themeCSS": "body { color: red; }"}}%%',
        'flowchart TD',
        '  A[Alpha] --> B[Beta]',
        '```',
      ].join('\n'),
    },
  });

  await vscode.openFile('mermaid-security.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => frame.locator('.foam-mermaid-diagram svg').count())
    .toBe(1);
  const result = await frame
    .locator('.foam-mermaid-diagram svg')
    .evaluate(svg => ({
      foreignObjects: svg.querySelectorAll('foreignObject').length,
      styles: Array.from(svg.querySelectorAll('style')).map(
        style => style.textContent ?? ''
      ),
    }));

  expect(result.foreignObjects).toBe(0);
  expect(result.styles.join('\n')).not.toMatch(/(^|[{}])\s*body\s*\{/i);
});
