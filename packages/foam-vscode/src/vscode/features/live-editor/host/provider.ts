import * as vscode from 'vscode';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import { createDocumentSync } from './document-sync';
import { createRpcRouter } from './rpc-router';
import { getWebviewHtml } from './webview-html';
import { resolveImageResource } from './image-resolver';

let nextId = 0;

function trackDocument(document: vscode.TextDocument) {
  const sync = createDocumentSync(
    `document-${++nextId}`,
    document.uri.toString(),
    () => ({
      version: document.version,
      text: document.getText(),
      status: {
        dirty: document.isDirty,
        eol: document.eol === vscode.EndOfLine.CRLF ? 'CRLF' : 'LF',
      },
    }),
    changes => {
      const edit = new vscode.WorkspaceEdit();
      for (const {
        range: { start, end },
        text,
      } of changes) {
        edit.replace(
          document.uri,
          new vscode.Range(
            start.line,
            start.character,
            end.line,
            end.character
          ),
          text
        );
      }
      return vscode.workspace.applyEdit(edit);
    },
    () => document.save()
  );
  return { sync, sessions: 0, listeners: new Array<vscode.Disposable>() };
}

export class LivePreviewEditorProvider
  implements vscode.CustomTextEditorProvider
{
  private readonly documents = new WeakMap<
    vscode.TextDocument,
    ReturnType<typeof trackDocument>
  >();

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): void {
    const { webview } = webviewPanel;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'out', 'live-editor'),
      ],
    };

    const sessionId = `session-${++nextId}`;
    const html = getWebviewHtml(webview, this.extensionUri, sessionId);
    const tracked = this.documents.get(document) ?? trackDocument(document);
    this.documents.set(document, tracked);
    const session = tracked.sync.connect(sessionId, event => {
      if (router.ready) {
        void webview.postMessage({
          ...event,
          type: 'event',
          channel: RPC_CHANNEL,
          protocol: PROTOCOL_VERSION,
          sessionId,
        });
      }
    });
    const router = createRpcRouter(sessionId, session, destination =>
      resolveImageResource(
        document.uri,
        vscode.workspace.getWorkspaceFolder(document.uri),
        destination
      )
    );
    if (tracked.sessions++ === 0) {
      tracked.listeners.push(
        vscode.workspace.onDidChangeTextDocument(event => {
          if (event.document === document) {
            tracked.sync.observe(event.contentChanges);
          }
        }),
        vscode.workspace.onDidSaveTextDocument(saved => {
          if (saved === document) {
            tracked.sync.observe();
          }
        })
      );
    }

    const messages = webview.onDidReceiveMessage((message: unknown) => {
      void router.handle(message)?.then(response => {
        if (response) {
          void webview.postMessage(response);
        }
      });
    });
    const panelDisposal = webviewPanel.onDidDispose(() => {
      router.dispose();
      messages.dispose();
      panelDisposal.dispose();
      if (--tracked.sessions === 0) {
        for (const listener of tracked.listeners.splice(0)) {
          listener.dispose();
        }
      }
    });

    webview.html = html;
  }
}
