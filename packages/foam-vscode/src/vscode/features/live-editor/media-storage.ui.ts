import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditorView } from '@codemirror/view';
import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

const MINI_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const MINI_PNG = Buffer.from(MINI_PNG_BASE64, 'base64');

function findWorkspaceDir(markerFile: string): string {
  const tmp = os.tmpdir();
  for (const entry of readdirSync(tmp)) {
    if (!entry.startsWith('foam-ui-')) continue;
    const candidate = path.join(tmp, entry, 'workspace');
    if (existsSync(path.join(candidate, markerFile))) {
      return candidate;
    }
  }
  throw new Error(`Could not locate UI test workspace for ${markerFile}`);
}

test('pastes a PNG into Live Preview, writes attachments/clip.png on disk, inserts Markdown, and renders blob image', async () => {
  const marker = 'p06-media-storage-note.md';
  const vscode = await openVSCode({
    files: {
      [marker]: '# Media Storage\n\nPaste below:\n\n',
    },
    settings: {},
  });

  const workspaceDir = findWorkspaceDir(marker);

  await vscode.openFile(marker);
  await vscode.runCommand('Foam: Open in Live Preview');
  const frame = await vscode.webview('.foam-live-preview');

  const content = frame.locator('.cm-content');
  await expect
    .poll(() => content.getAttribute('contenteditable'), { timeout: 10_000 })
    .toBe('true');

  await frame.locator('.cm-line').last().click();

  await frame.evaluate(base64 => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const file = new File([bytes], 'clip.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    document.querySelector('.cm-content')?.dispatchEvent(event);
  }, MINI_PNG_BASE64);

  const savedPath = path.join(workspaceDir, 'attachments', 'clip.png');
  await expect
    .poll(() => existsSync(savedPath), { timeout: 10_000 })
    .toBe(true);
  expect(readFileSync(savedPath)).toEqual(MINI_PNG);

  await expect
    .poll(
      () =>
        frame.evaluate(() => {
          const el = document.querySelector('.cm-content') as
            | (HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            | null;
          return el?.cmTile?.root?.view?.state.doc.toString() ?? '';
        }),
      { timeout: 10_000 }
    )
    .toContain('![](attachments/clip.png)');

  // Move selection off the inserted image line so Live Preview renders the <img> widget
  await vscode.page.keyboard.press('Enter');

  await expect
    .poll(
      () =>
        frame.evaluate(() => {
          const img = document.querySelector(
            '.foam-block-image img'
          ) as HTMLImageElement | null;
          return img
            ? {
                src: img.getAttribute('src') ?? '',
                complete: img.complete,
                naturalWidth: img.naturalWidth,
              }
            : null;
        }),
      { timeout: 10_000 }
    )
    .toMatchObject({
      src: expect.stringMatching(/^blob:/),
      complete: true,
      naturalWidth: 1,
    });
});
