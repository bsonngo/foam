import { describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => {
  let receiveHandler: ((msg: unknown) => void) | undefined;
  let disposeHandler: (() => void) | undefined;
  const postMessage = vi.fn();
  const readyDispose = vi.fn();
  const panel = {
    webview: {
      html: '',
      postMessage,
      onDidReceiveMessage: (cb: (msg: unknown) => void) => {
        receiveHandler = cb;
        return { dispose: readyDispose };
      },
    },
    onDidDispose: (cb: () => void) => {
      disposeHandler = cb;
      return { dispose: vi.fn() };
    },
  };
  return {
    panel,
    postMessage,
    readyDispose,
    createWebviewPanel: vi.fn(() => panel),
    fireMessage: (msg: unknown) => receiveHandler?.(msg),
    fireDispose: () => disposeHandler?.(),
  };
});

vi.mock('vscode', () => ({
  window: {
    createWebviewPanel: mocked.createWebviewPanel,
  },
  ViewColumn: { Active: 1 },
}));

import { openMediaViewerPanel } from '../provider';

describe('openMediaViewerPanel (P05-S2a follow-up)', () => {
  it('preserves foam.mediaViewer CSP, localResourceRoots, ready handshake, URL cleanup, and disposal', () => {
    mocked.createWebviewPanel.mockClear();
    mocked.postMessage.mockClear();
    mocked.readyDispose.mockClear();

    const result = {
      mime: 'video/mp4' as const,
      bytes: Uint8Array.of(1, 2, 3, 4).buffer,
    };

    const panel = openMediaViewerPanel(result, 'clip.mp4');
    expect(panel).toBe(mocked.panel);
    expect(mocked.createWebviewPanel).toHaveBeenCalledWith(
      'foam.mediaViewer',
      'clip.mp4',
      1,
      { enableScripts: true, localResourceRoots: [] }
    );

    const html = mocked.panel.webview.html;
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('media-src blob:');
    expect(html).toContain('<video controls preload="metadata"');
    expect(html).toContain('URL.revokeObjectURL');

    mocked.fireMessage('ready');
    expect(mocked.readyDispose).toHaveBeenCalledTimes(1);
    expect(mocked.postMessage).toHaveBeenCalledWith(result);

    mocked.fireDispose();
    expect(mocked.readyDispose).toHaveBeenCalledTimes(2);
  });
});
