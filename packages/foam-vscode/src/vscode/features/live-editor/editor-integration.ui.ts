import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

test('switches editor types with a dirty shared document and opens note embeds in Live Preview', async () => {
  const vscode = await openVSCode({
    files: {
      'source.md': 'Original text\n\n![[target]]\n',
      'target.md': '# Embedded target\n\nTarget body\n',
    },
    settings: { 'files.autoSave': 'off' },
  });

  await vscode.openFile('source.md');
  await vscode.runCommand('Foam: Open in Live Preview');
  const preview = await vscode.webview('.foam-live-preview');
  const content = preview.locator('.cm-content');
  await content.locator('.cm-line', { hasText: 'Original text' }).click();
  await content.press('End');
  await vscode.page.keyboard.insertText(' unsaved edit');
  const dirtyTab = vscode.page.locator('.tab.active.dirty', {
    hasText: 'source.md',
  });
  await dirtyTab.waitFor();

  await vscode.runCommand('Foam: Open in Text Editor');
  await expect
    .poll(
      () => vscode.page.locator('.monaco-editor .view-line').allTextContents(),
      {
        timeout: 10_000,
      }
    )
    .toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Original\s+text\s+unsaved\s+edit$/),
      ])
    );
  await dirtyTab.waitFor();

  await vscode.runCommand('Foam: Open in Live Preview');
  const reopened = await vscode.webview('.foam-live-preview');
  await reopened
    .getByText('Original text unsaved edit', { exact: true })
    .waitFor();
  await dirtyTab.waitFor();

  await reopened.getByRole('button', { name: 'Open target note' }).click();
  await vscode.page.locator('.tab.active', { hasText: 'target.md' }).waitFor();
  const target = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => target.locator('.cm-content').textContent())
    .toContain('Target body');
});
