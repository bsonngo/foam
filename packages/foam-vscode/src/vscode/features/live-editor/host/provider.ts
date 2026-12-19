import * as vscode from 'vscode';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import type {
  CompletionProvideResult,
  HoverProvideResult,
  LinkOpenStatus,
  MediaResult,
  MediaSaveParams,
  MediaSaveResult,
  TextPosition,
  TextRange,
} from '../shared/protocol';
import { createDocumentSync } from './document-sync';
import type { RevealCoordinator, RevealSessionHandle } from './editor-reveal';
import { createRpcRouter } from './rpc-router';
import { getWebviewHtml } from './webview-html';
import { resolveImageResource } from './image-resolver';
import { resolveMediaResource } from './media-resolver';
export { resolveMediaResource };
import type { NoteEmbedResult } from './note-embed-resolver';
import { fromVsCodeUri, toVsCodeUri } from '../../../utils/vsc-utils';
import type { URI } from '@foam/core';
import { createEmbedInvalidation } from './embed-invalidation';

let nextId = 0;

type ResolveEmbed = (
  document: vscode.TextDocument,
  destination: string
) => Promise<NoteEmbedResult>;

type OpenLink = (
  document: vscode.TextDocument,
  position: TextPosition,
  session?: { sessionId: string; signal: AbortSignal }
) => Promise<LinkOpenStatus>;

type ProvideCompletion = (
  document: vscode.TextDocument,
  position: TextPosition
) => Promise<CompletionProvideResult>;

type ProvideHover = (
  document: vscode.TextDocument,
  position: TextPosition
) => Promise<HoverProvideResult>;

type SaveMedia = (
  document: vscode.TextDocument,
  params: MediaSaveParams
) => Promise<MediaSaveResult>;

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

export function openMediaViewerPanel(
  result: MediaResult,
  title = 'Media'
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(
    'foam.mediaViewer',
    title,
    vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [] }
  );
  const nonce = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))
  );
  const tag = result.mime === 'video/mp4' ? 'video' : 'audio';
  const ready = panel.webview.onDidReceiveMessage(message => {
    if (message === 'ready') {
      ready.dispose();
      void panel.webview.postMessage(result);
    }
  });
  panel.onDidDispose(() => ready.dispose());
  panel.webview.html = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; media-src blob:; style-src 'nonce-${nonce}';"><meta name="viewport" content="width=device-width, initial-scale=1"><style nonce="${nonce}">video,audio{max-width:100%;width:${
    tag === 'video' ? '100%' : '480px'
  }}</style></head><body><${tag} controls preload="metadata" aria-label="Media"></${tag}><script nonce="${nonce}">const media=document.querySelector('${tag}');let url;window.addEventListener('message',event=>{const data=event.data;if(data&&data.mime&&data.bytes instanceof ArrayBuffer){url=URL.createObjectURL(new Blob([data.bytes],{type:data.mime}));media.src=url;}});window.addEventListener('pagehide',()=>{media.pause();media.removeAttribute('src');if(url)URL.revokeObjectURL(url)});acquireVsCodeApi().postMessage('ready');</script></body></html>`;
  return panel;
}

export class LivePreviewEditorProvider
  implements vscode.CustomTextEditorProvider
{
  private readonly documents = new WeakMap<
    vscode.TextDocument,
    ReturnType<typeof trackDocument>
  >();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly resolveEmbed?: ResolveEmbed,
    private readonly watchEmbedIndex?: (
      onChange: (uri?: URI) => void
    ) => vscode.Disposable,
    private readonly openLink?: OpenLink,
    private readonly revealCoordinator?: RevealCoordinator,
    private readonly provideCompletion?: ProvideCompletion,
    private readonly provideHover?: ProvideHover,
    private readonly openEmbedTarget?: (uri: URI) => Promise<void>,
    private readonly saveMedia?: SaveMedia
  ) {}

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
    const sessionAbort = new AbortController();
    const invalidation = createEmbedInvalidation(ids => {
      if (router.ready) {
        void webview.postMessage({
          type: 'event',
          channel: RPC_CHANNEL,
          protocol: PROTOCOL_VERSION,
          sessionId,
          event: 'embed.invalidated',
          payload: { ids },
        });
      }
    });
    const embedListeners = this.resolveEmbed
      ? [
          vscode.workspace.onDidChangeTextDocument(
            ({ document, contentChanges }) => {
              if (contentChanges.length)
                invalidation.changed(fromVsCodeUri(document.uri));
            }
          ),
          vscode.workspace.onDidSaveTextDocument(document =>
            invalidation.changed(fromVsCodeUri(document.uri))
          ),
          vscode.workspace.onDidCloseTextDocument(document =>
            invalidation.changed(fromVsCodeUri(document.uri))
          ),
          this.watchEmbedIndex?.(uri => {
            if (uri) invalidation.changed(uri);
            else invalidation.membershipChanged();
          }),
        ]
      : [];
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
    const router = createRpcRouter(
      sessionId,
      session,
      destination =>
        resolveImageResource(
          document.uri,
          vscode.workspace.getWorkspaceFolder(document.uri),
          destination
        ),
      (destination, signal) => {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const otherFolders = (vscode.workspace.workspaceFolders ?? [])
          .filter(other => other.uri.toString() !== folder?.uri.toString())
          .map(other => other.uri);
        return resolveMediaResource(
          document.uri,
          folder?.uri,
          otherFolders,
          destination,
          signal
        );
      },
      async (destination, signal) => {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const otherFolders = (vscode.workspace.workspaceFolders ?? [])
          .filter(other => other.uri.toString() !== folder?.uri.toString())
          .map(other => other.uri);
        const result = await resolveMediaResource(
          document.uri,
          folder?.uri,
          otherFolders,
          destination,
          signal
        );
        signal.throwIfAborted();
        openMediaViewerPanel(result);
      },
      this.resolveEmbed
        ? destination => this.resolveEmbed!(document, destination)
        : undefined,
      async uri => {
        if (this.openEmbedTarget && uri.isMarkdown()) {
          await this.openEmbedTarget(uri);
        } else {
          await vscode.window.showTextDocument(toVsCodeUri(uri));
        }
      },
      invalidation.track,
      invalidation.untrack,
      this.openLink
        ? position =>
            this.openLink!(document, position, {
              sessionId,
              signal: sessionAbort.signal,
            })
        : undefined,
      this.provideCompletion
        ? position => this.provideCompletion!(document, position)
        : undefined,
      this.provideHover
        ? position => this.provideHover!(document, position)
        : undefined,
      this.saveMedia ? params => this.saveMedia!(document, params) : undefined
    );
    const documentUri = fromVsCodeUri(document.uri);
    const revealHandle: RevealSessionHandle = {
      isReady: () => router.ready && webviewPanel.visible,
      revealPanel: () => {
        webviewPanel.reveal(webviewPanel.viewColumn, false);
      },
      sendReveal: (range: TextRange) => {
        if (!router.ready) {
          return false;
        }
        let revision;
        try {
          revision = session.getSnapshot().revision;
        } catch {
          return false;
        }
        void webview.postMessage({
          type: 'event',
          channel: RPC_CHANNEL,
          protocol: PROTOCOL_VERSION,
          sessionId,
          event: 'editor.reveal',
          payload: { revision, range },
        });
        return true;
      },
    };
    const unregisterReveal = this.revealCoordinator?.registerSession(
      documentUri,
      revealHandle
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
          if (response.ok && response.method === 'session.ready') {
            this.revealCoordinator?.onSessionReady(documentUri, revealHandle);
          }
        }
      });
    });
    const panelDisposal = webviewPanel.onDidDispose(() => {
      sessionAbort.abort();
      unregisterReveal?.();
      router.dispose();
      invalidation.dispose();
      for (const listener of embedListeners) listener?.dispose();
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
