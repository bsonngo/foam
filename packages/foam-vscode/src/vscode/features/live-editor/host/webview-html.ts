import * as vscode from 'vscode';

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  sessionId: string
): string {
  const runtime = globalThis as typeof globalThis & {
    readonly crypto?: {
      getRandomValues(bytes: Uint8Array): Uint8Array;
    };
  };

  const crypto = runtime.crypto;

  if (!crypto || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Web Crypto API is unavailable.');
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const assetRoot = vscode.Uri.joinPath(extensionUri, 'out', 'live-editor');
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(assetRoot, 'main.js')
  );
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(assetRoot, 'styles.css')
  );
  const katexStyleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(assetRoot, 'katex', 'katex.min.css')
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${
    webview.cspSource
  } 'unsafe-inline'; font-src ${
    webview.cspSource
  }; script-src 'nonce-${nonce}'; img-src blob:; media-src blob:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Foam Live Preview</title>
  <link rel="stylesheet" href="${escapeAttribute(katexStyleUri.toString())}">
  <link rel="stylesheet" href="${escapeAttribute(styleUri.toString())}">
</head>
<body>
  <div id="editor" data-session-id="${escapeAttribute(sessionId)}"></div>
  <script nonce="${nonce}" src="${escapeAttribute(
    scriptUri.toString()
  )}"></script>
</body>
</html>`;
}
