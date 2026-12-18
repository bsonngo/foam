import * as vscode from 'vscode';
import { fromVsCodeUri } from '../../utils/vsc-utils';
import type { Foam } from '@foam/core';
import { LivePreviewEditorProvider } from './host/provider';
import { createNoteEmbedResolver } from './host/note-embed-resolver';
import { readBoundedMarkdown } from './host/bounded-markdown-reader';

export default async function liveEditor(
  context: vscode.ExtensionContext,
  foamPromise: Promise<Foam>
) {
  let resolverState:
    | Promise<{
        foam: Foam;
        resolve: ReturnType<typeof createNoteEmbedResolver>;
      }>
    | undefined;
  const getResolverState = () =>
    (resolverState ??= foamPromise.then(foam => ({
      foam,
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
    }
  );

  context.subscriptions.push(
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
