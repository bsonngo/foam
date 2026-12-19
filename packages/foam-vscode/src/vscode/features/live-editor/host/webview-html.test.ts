import * as vscode from 'vscode';
import { expect, test } from 'vitest';
import { LivePreviewEditorProvider } from './provider';
import { getWebviewHtml } from './webview-html';

test('live editor CSP allows only Blob images and keeps script restrictions', () => {
  const extensionUri = vscode.Uri.file('/extension');
  const webview = {
    cspSource: 'vscode-webview-resource:',
    asWebviewUri: (uri: vscode.Uri) => uri,
  } as vscode.Webview;
  const html = getWebviewHtml(webview, extensionUri, 'session-1');
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)?.[1];
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("style-src vscode-webview-resource: 'unsafe-inline'");
  expect(csp).toContain('font-src vscode-webview-resource:');
  expect(csp).toMatch(/script-src 'nonce-[^']+'/);
  expect(csp).toContain('img-src blob:');
  expect(csp).toContain('media-src blob:');
  expect(csp).not.toMatch(/font-src[^;]*(?:\*|https:|file:|data:)/);
  expect(csp).not.toMatch(/media-src[^;]*(?:\*|https:|file:|data:)/);
  expect(csp).not.toMatch(/img-src[^;]*(?:\*|https:|file:|data:)/);
  expect(csp).not.toContain('unsafe-eval');
  expect(html).toContain('katex/katex.min.css');
});

test('custom editor keeps localResourceRoots limited to its bundled assets', () => {
  const extensionUri = vscode.Uri.file('/extension');
  const documentUri = vscode.Uri.file('/workspace/note.md');
  const document = {
    uri: documentUri,
    version: 1,
    isDirty: false,
    eol: vscode.EndOfLine.LF,
    getText: () => '# Note',
    save: async () => true,
  } as unknown as vscode.TextDocument;
  const webview = {
    cspSource: 'vscode-webview-resource:',
    asWebviewUri: (uri: vscode.Uri) => uri,
    onDidReceiveMessage: () => ({ dispose() {} }),
    options: {},
    html: '',
  } as unknown as vscode.Webview;
  let disposePanel = () => {};
  const panel = {
    webview,
    onDidDispose(callback: () => void) {
      disposePanel = callback;
      return { dispose() {} };
    },
  } as vscode.WebviewPanel;
  const provider = new LivePreviewEditorProvider(extensionUri);
  const workspace = vscode.workspace as unknown as Record<string, unknown>;
  const originalSaveEvent = workspace.onDidSaveTextDocument;
  workspace.onDidSaveTextDocument = () => ({ dispose() {} });
  try {
    provider.resolveCustomTextEditor(
      document,
      panel,
      {} as vscode.CancellationToken
    );
    expect(
      webview.options.localResourceRoots?.map(uri => uri.toString())
    ).toEqual([
      vscode.Uri.joinPath(extensionUri, 'out', 'live-editor').toString(),
    ]);
  } finally {
    disposePanel();
    if (originalSaveEvent === undefined) {
      delete workspace.onDidSaveTextDocument;
    } else {
      workspace.onDidSaveTextDocument = originalSaveEvent;
    }
  }
});
