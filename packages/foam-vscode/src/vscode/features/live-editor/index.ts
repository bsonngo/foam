import * as vscode from 'vscode';
import { fromVsCodeUri, toVsCodeUri } from '../../utils/vsc-utils';
import type { Foam } from '@foam/core';
import { LivePreviewEditorProvider } from './host/provider';
import { createRevealCoordinator } from './host/editor-reveal';
import { createLinkNavigator } from './host/link-navigator';
import { createNoteEmbedResolver } from './host/note-embed-resolver';
import { readBoundedMarkdown } from './host/bounded-markdown-reader';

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
      }>
    | undefined;
  const getResolverState = () =>
    (resolverState ??= foamPromise.then(foam => ({
      foam,
      openLink: createLinkNavigator({
        workspace: foam.workspace,
        parser: foam.services.parser,
        getOpenDocumentText: uri => {
          const open = vscode.workspace.textDocuments.find(document =>
            fromVsCodeUri(document.uri).isEqual(uri)
          );
          return open?.getText();
        },
        openUri: (uri, range) => revealCoordinator.openAndReveal(uri, range),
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
    })));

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
    async (document, position) => {
      const { openLink } = await getResolverState();
      return openLink(
        fromVsCodeUri(document.uri),
        document.getText(),
        position
      );
    },
    revealCoordinator
  );

  context.subscriptions.push(
    new vscode.Disposable(() => revealCoordinator.dispose()),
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
