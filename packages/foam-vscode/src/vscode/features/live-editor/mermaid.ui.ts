import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('maps visual lines below valid and invalid Mermaid blocks to their Markdown lines', async () => {
  const vscode = await openVSCode({
    files: {
      'mermaid.md': [
        'Before diagrams',
        '',
        '```mermaid',
        'flowchart TD',
        'A --> B',
        '```',
        'After valid diagram',
        'Second line after valid diagram',
        '',
        '```mermaid',
        'flowchart TD',
        'A --> -->',
        '```',
        'After invalid diagram',
        'Second line after invalid diagram',
      ].join('\n'),
    },
  });

  await vscode.openFile('mermaid.md');
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();

  const frame = await vscode.webview('.foam-live-preview');
  await frame.locator('.foam-mermaid-diagram svg').waitFor();
  await frame.locator('.foam-mermaid-error').waitFor();

  for (const text of ['After valid diagram', 'After invalid diagram']) {
    const line = frame.getByText(text, { exact: true });
    await line.scrollIntoViewIfNeeded();
    const { offset, expected, mapped } = await line.evaluate(element => {
      // The webview bundle owns the EditorView instance for this DOM tile.
      const content = element.closest('.cm-content') as HTMLElement & {
        cmTile: { root: { view: EditorView } };
      };
      const view = content.cmTile.root.view;
      const from = view.posAtDOM(element);
      const rect = element.getBoundingClientRect();
      const pos = view.posAtCoords({
        x: rect.left + 12,
        y: rect.top + rect.height * 0.75,
      });
      return {
        offset: rect.top - view.documentTop - view.lineBlockAt(from).top,
        expected: view.state.doc.lineAt(from).number,
        mapped: pos === null ? null : view.state.doc.lineAt(pos).number,
      };
    });
    expect({ text, mapped }).toEqual({ text, mapped: expected });
    expect(Math.abs(offset)).toBeLessThan(1);
  }
});
