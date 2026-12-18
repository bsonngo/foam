import * as vscode from 'vscode';
import { fromVsCodeUri, toVsCodeUri } from '../../utils/vsc-utils';
import { Config } from '@foam/core';
import type { Foam } from '@foam/core';
import {
  LivePreviewEditorProvider,
  openMediaViewerPanel,
  resolveMediaResource,
} from './host/provider';
import { createRevealCoordinator } from './host/editor-reveal';
import { createLinkNavigator } from './host/link-navigator';
import { createCompletionProvider } from './host/completion-provider';
import { MediaResolveError } from './host/media-errors';
import {
  createAmbiguousLinkPicker,
  type AmbiguousLinkPickItem,
} from './host/ambiguous-link-picker';
import { createNoteEmbedResolver } from './host/note-embed-resolver';
import { readBoundedMarkdown } from './host/bounded-markdown-reader';

const MEDIA_VIEWER_EXTENSIONS = new Set(['.mp4', '.mp3', '.wav', '.ogg']);

export default async function liveEditor(
  context: vscode.ExtensionContext,
  foamPromise: Promise<Foam>
) {
  const revealCoordinator = createRevealCoordinator({
    openInVsCode: async uri => {
      await vscode.commands.executeCommand(
        'vscode.openWith',
        toVsCodeUri(uri),
        'foam.livePreviewEditor'
      );
    },
  });

  let resolverState:
    | Promise<{
        foam: Foam;
        resolve: ReturnType<typeof createNoteEmbedResolver>;
        openLink: ReturnType<typeof createLinkNavigator>;
        ambiguousPicker: ReturnType<typeof createAmbiguousLinkPicker>;
        provideCompletion: ReturnType<typeof createCompletionProvider>;
      }>
    | undefined;
  let activeAmbiguousPicker:
    | ReturnType<typeof createAmbiguousLinkPicker>
    | undefined;
  const getResolverState = () =>
    (resolverState ??= foamPromise.then(foam => {
      const ambiguousPicker = createAmbiguousLinkPicker({
        workspace: foam.workspace,
        showPicker: async (items, options, signal) => {
          if (signal.aborted) {
            return undefined;
          }
          const tokenSource = new vscode.CancellationTokenSource();
          const onAbort = () => tokenSource.cancel();
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            return await vscode.window.showQuickPick(
              items as AmbiguousLinkPickItem[],
              options,
              tokenSource.token
            );
          } finally {
            signal.removeEventListener('abort', onAbort);
            tokenSource.dispose();
          }
        },
      });
      activeAmbiguousPicker = ambiguousPicker;
      return {
        foam,
        ambiguousPicker,
        provideCompletion: createCompletionProvider({
          workspace: foam.workspace,
          graph: foam.graph,
          tags: foam.tags,
          parser: foam.services.parser,
          getOpenDocumentText: uri => {
            const open = vscode.workspace.textDocuments.find(document =>
              fromVsCodeUri(document.uri).isEqual(uri)
            );
            return open?.getText();
          },
          getOptions: () => ({
            labelStyle: Config.getCompletionLabel(),
            useAlias: Config.getCompletionUseAlias(),
            linkFormat: Config.getCompletionLinkFormat(),
            directoryMode: Config.getLinksDirectoryMode(),
          }),
        }),
        openLink: createLinkNavigator({
          workspace: foam.workspace,
          parser: foam.services.parser,
          getOpenDocumentText: uri => {
            const open = vscode.workspace.textDocuments.find(document =>
              fromVsCodeUri(document.uri).isEqual(uri)
            );
            return open?.getText();
          },
          exists: async uri => {
            try {
              await vscode.workspace.fs.stat(toVsCodeUri(uri));
              return true;
            } catch {
              return false;
            }
          },
          openUri: async (uri, range) => {
            const plain = uri.asPlain();
            if (plain.isMarkdown()) {
              await revealCoordinator.openAndReveal(plain, range);
              return;
            }
            const vsUri = toVsCodeUri(plain);
            if (
              MEDIA_VIEWER_EXTENSIONS.has(plain.getExtension().toLowerCase())
            ) {
              const folder = vscode.workspace.getWorkspaceFolder(vsUri);
              const otherFolders = (vscode.workspace.workspaceFolders ?? [])
                .filter(
                  other => other.uri.toString() !== folder?.uri.toString()
                )
                .map(other => other.uri);
              const destination = encodeURIComponent(plain.getBasename());
              try {
                const result = await resolveMediaResource(
                  vsUri,
                  folder?.uri,
                  otherFolders,
                  destination,
                  new AbortController().signal
                );
                openMediaViewerPanel(result, plain.getBasename());
                return;
              } catch (error) {
                if (
                  error instanceof MediaResolveError &&
                  error.code === 'FILE_TOO_LARGE' &&
                  folder &&
                  foam.workspace.find(plain)?.uri.asPlain().isEqual(plain)
                ) {
                  await vscode.workspace.fs.stat(vsUri);
                  await vscode.commands.executeCommand('vscode.open', vsUri);
                  return;
                }
                throw error;
              }
            }
            await vscode.commands.executeCommand('vscode.open', vsUri);
          },
        }),
        resolve: createNoteEmbedResolver({
          workspace: foam.workspace,
          readMarkdown: (uri, maxBytes) =>
            readBoundedMarkdown(uri, foam.workspace.roots, maxBytes),
          getOpenDocument: uri => {
            const document = vscode.workspace.textDocuments.find(open =>
              fromVsCodeUri(open.uri).isEqual(uri)
            );
            return document
              ? {
                  uri,
                  getText: () => document.getText(),
                  isWithinLimit: (maxBytes: number) => {
                    let length = 0;
                    for (let line = 0; line < document.lineCount; line++) {
                      length +=
                        document.lineAt(line).range.end.character +
                        (line ? 1 : 0);
                      if (length > maxBytes) return false;
                    }
                    return true;
                  },
                }
              : undefined;
          },
        }),
      };
    }));

  const provider = new LivePreviewEditorProvider(
    context.extensionUri,
    async (document, destination) => {
      const { foam, resolve } = await getResolverState();
      const sourceUri = fromVsCodeUri(document.uri);
      const source = foam.workspace.find(sourceUri);
      if (
        !source ||
        !source.uri.isEqual(sourceUri) ||
        !source.uri.isMarkdown()
      ) {
        return { status: 'unsafe', content: '' };
      }

      const parsed = foam.services.parser.parse(sourceUri, destination);
      const embeds = parsed.links.filter(
        link => link.type === 'wikilink' && link.rawText.startsWith('![[')
      );
      if (embeds.length !== 1 || embeds[0].rawText !== destination) {
        return { status: 'unsafe', content: '' };
      }
      return resolve(source, embeds[0]);
    },
    onChange => {
      let disposed = false;
      const listeners: vscode.Disposable[] = [];
      void foamPromise.then(
        ({ workspace }) => {
          if (disposed) return;
          listeners.push(
            workspace.onDidAdd(() => onChange()),
            workspace.onDidDelete(() => onChange()),
            workspace.onDidUpdate(({ new: resource }) => onChange(resource.uri))
          );
        },
        () => {}
      );
      return new vscode.Disposable(() => {
        disposed = true;
        for (const listener of listeners) listener.dispose();
      });
    },
    async (document, position, session) => {
      const { openLink, ambiguousPicker } = await getResolverState();
      const capturedVersion = document.version;
      const capturedUri = fromVsCodeUri(document.uri);
      return openLink(
        capturedUri,
        document.getText(),
        position,
        session
          ? ambiguousContext => {
              ambiguousPicker.schedule({
                sessionId: session.sessionId,
                sessionSignal: session.signal,
                sourceVersion: capturedVersion,
                isSourceValid: () =>
                  !document.isClosed && document.version === capturedVersion,
                watchSourceChange: onChange => {
                  const sub = vscode.workspace.onDidChangeTextDocument(
                    event => {
                      if (
                        event.document === document &&
                        event.contentChanges.length > 0
                      ) {
                        onChange();
                      }
                    }
                  );
                  return () => sub.dispose();
                },
                context: ambiguousContext,
              });
            }
          : undefined
      );
    },
    revealCoordinator,
    async (document, position) => {
      const { provideCompletion } = await getResolverState();
      return provideCompletion(
        fromVsCodeUri(document.uri),
        document.getText(),
        position
      );
    }
  );

  context.subscriptions.push(
    new vscode.Disposable(() => {
      activeAmbiguousPicker?.dispose();
      revealCoordinator.dispose();
    }),
    vscode.window.registerCustomEditorProvider(
      'foam.livePreviewEditor',
      provider,
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: false },
      }
    )
  );
}
