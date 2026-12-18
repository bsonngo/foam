import { expect, test } from 'vitest';
import { openVSCode } from '../../../test/ui/vscode-window';

async function openLivePreview(
  vscode: Awaited<ReturnType<typeof openVSCode>>,
  file: string
) {
  await vscode.openFile(file);
  await vscode.runCommand('View: Reopen Editor With...');
  await vscode.page.getByRole('option', { name: /Foam Live Preview/ }).click();
  return vscode.webview('.foam-live-preview');
}

async function clickLink(
  vscode: Awaited<ReturnType<typeof openVSCode>>,
  frame: Awaited<ReturnType<Awaited<ReturnType<typeof openVSCode>>['webview']>>,
  selector: string,
  exactText: string
) {
  const link = frame
    .locator(selector)
    .filter({
      hasText: new RegExp(
        `^${exactText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
      ),
    })
    .first();
  await link.waitFor({ timeout: 10_000 });
  const box = await link.boundingBox();
  expect(box).not.toBeNull();
  await vscode.page.mouse.click(
    box!.x + box!.width / 2,
    box!.y + box!.height / 2
  );
}

test('confirms and creates a missing fragment/alias wikilink in Live Preview (>10s modal) without Native TextEditor', async () => {
  const vscode = await openVSCode({
    files: {
      'source.md': '# Source\n\n[[p05-s1b-b-new#Start|New Alias]]\n',
    },
    settings: {
      'window.dialogStyle': 'custom',
    },
  });

  const source = await openLivePreview(vscode, 'source.md');
  await clickLink(vscode, source, '.foam-wikilink', 'New Alias');

  const confirmation = vscode.page.getByRole('dialog');
  await confirmation.waitFor({ timeout: 10_000 });
  await expect
    .poll(() => confirmation.innerText(), { timeout: 5_000 })
    .toContain('p05-s1b-b-new');

  // Must survive past the 10-second RPC timeout without dropping creation.
  await vscode.page.waitForTimeout(10_500);
  await confirmation.getByRole('button', { name: 'Create Note' }).click();

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 15_000,
    })
    .toContain('p05-s1b-b-new.md');

  // Opened directly in foam.livePreviewEditor, not Native TextEditor.
  const destination = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => destination.locator('.cm-content').innerText(), {
      timeout: 10_000,
    })
    .toContain('p05-s1b-b-new');
  await expect
    .poll(() => destination.locator('.foam-reveal-highlight').count())
    .toBe(0);
});

test('cancellation leaves target uncreated and relative nested Markdown link creates directory & note in Live Preview', async () => {
  const vscode = await openVSCode({
    files: {
      'notes/source.md':
        '# Source\n\n- [[p05-s1b-b-cancel]]\n- [Nested](./sub/p05-s1b-b-nested.md#^intro)\n',
    },
    settings: {
      'window.dialogStyle': 'custom',
    },
  });

  const source = await openLivePreview(vscode, 'notes/source.md');

  // 1. Cancel keeps target missing so clicking again prompts again.
  await clickLink(vscode, source, '.foam-wikilink', 'p05-s1b-b-cancel');
  const firstDialog = vscode.page.getByRole('dialog');
  await firstDialog.waitFor({ timeout: 10_000 });
  await expect
    .poll(() => firstDialog.innerText())
    .toContain('p05-s1b-b-cancel');
  await firstDialog.getByRole('button', { name: /cancel/i }).click();
  await firstDialog.waitFor({ state: 'detached', timeout: 5_000 });

  await clickLink(vscode, source, '.foam-wikilink', 'p05-s1b-b-cancel');
  const secondDialog = vscode.page.getByRole('dialog');
  await secondDialog.waitFor({ timeout: 10_000 });
  await expect
    .poll(() => secondDialog.innerText())
    .toContain('p05-s1b-b-cancel');
  await secondDialog.getByRole('button', { name: /cancel/i }).click();
  await secondDialog.waitFor({ state: 'detached', timeout: 5_000 });

  // 2. Relative nested Markdown link creates parent dir and opens in Live Preview.
  await clickLink(vscode, source, '.foam-link', 'Nested');
  const nestedDialog = vscode.page.getByRole('dialog');
  await nestedDialog.waitFor({ timeout: 10_000 });
  await expect
    .poll(() => nestedDialog.innerText())
    .toContain('sub/p05-s1b-b-nested.md');
  await nestedDialog.getByRole('button', { name: 'Create Note' }).click();

  await expect
    .poll(() => vscode.page.locator('.tab.active').first().innerText(), {
      timeout: 15_000,
    })
    .toContain('p05-s1b-b-nested.md');

  const destination = await vscode.webview('.foam-live-preview');
  await expect
    .poll(() => destination.locator('.cm-content').innerText(), {
      timeout: 10_000,
    })
    .toContain('p05-s1b-b-nested');
  await expect
    .poll(() => destination.locator('.foam-reveal-highlight').count())
    .toBe(0);
});
