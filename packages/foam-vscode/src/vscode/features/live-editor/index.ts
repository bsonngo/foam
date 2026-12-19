import * as vscode from 'vscode';
import { fromVsCodeUri, toVsCodeUri } from '../../utils/vsc-utils';
import { Config, Location, Range } from '@foam/core';
import type { Foam, Resource, URI } from '@foam/core';
import {
  LivePreviewEditorProvider,
  openMediaViewerPanel,
  resolveMediaResource,
} from './host/provider';
import { createRevealCoordinator } from './host/editor-reveal';
import {
  LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
  LIVE_PREVIEW_VIEW_TYPE,
  isMarkdownUri,
  openInLivePreview,
  registerLivePreviewNavigation,
} from './host/live-preview-bridge';
import type { TextRange } from './shared/protocol';
import { createLinkNavigator } from './host/link-navigator';
import { createCompletionProvider } from './host/completion-provider';
import { createHoverProvider } from './host/hover-provider';
import { MediaResolveError } from './host/media-errors';
import {
  createAmbiguousLinkPicker,
  type AmbiguousLinkPickItem,
} from './host/ambiguous-link-picker';
import { createMissingNoteCreator } from './host/missing-note-creator';
import { createNoteEmbedResolver } from './host/note-embed-resolver';
import { saveMediaAttachment } from './host/media-storage';
import {
  isCanonicalPathWithinRoots,
  readBoundedMarkdown,
} from './host/bounded-markdown-reader';

const MEDIA_VIEWER_EXTENSIONS = new Set(['.mp4', '.mp3', '.wav', '.ogg']);

function isValidTextPosition(pos: unknown): pos is TextRange['start'] {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite((pos as TextRange['start']).line) &&
    Number.isFinite((pos as TextRange['start']).character)
  );
}

function isValidTextRange(range: unknown): range is TextRange {
  return (
    !!range &&
    typeof range === 'object' &&
    isValidTextPosition((range as TextRange).start) &&
    isValidTextPosition((range as TextRange).end)
  );
}

export default async function liveEditor(
  context: vscode.ExtensionContext,
  foamPromise: Promise<Foam>,
  getActiveTabUri: () => URI | undefined
) {
  function getSwitchTarget(uri?: vscode.Uri): URI | undefined {
    const editorUri = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (editorUri && typeof editorUri.path !== 'string') return;
    const target = editorUri ? fromVsCodeUri(editorUri) : getActiveTabUri();
    if (target?.scheme !== 'file') return;

    const extension = target.getExtension().toLowerCase();
    if (
      isMarkdownUri(target) ||
      extension === Config.getDefaultNoteExtension().toLowerCase()
    ) {
      return target;
    }
  }

  const revealCoordinator = createRevealCoordinator({
    openInVsCode: async (uri, _range, viewColumn) => {
      if (viewColumn !== undefined) {
        await vscode.commands.executeCommand(
          'vscode.openWith',
          toVsCodeUri(uri),
          LIVE_PREVIEW_VIEW_TYPE,
          viewColumn
        );
        return;
      }
      await vscode.commands.executeCommand(
        'vscode.openWith',
        toVsCodeUri(uri),
        LIVE_PREVIEW_VIEW_TYPE
      );
    },
  });

  let resolverState:
    | Promise<{
        foam: Foam;
        parseCache: Map<
          string,
          { version: number; text: string; resource: Resource }
        >;
        cachedParser: { parse(uri: URI, text: string): Resource };
        resolve: ReturnType<typeof createNoteEmbedResolver>;
        openLink: ReturnType<typeof createLinkNavigator>;
        ambiguousPicker: ReturnType<typeof createAmbiguousLinkPicker>;
        missingNoteCreator: ReturnType<typeof createMissingNoteCreator>;
        provideCompletion: ReturnType<typeof createCompletionProvider>;
        provideHover: ReturnType<typeof createHoverProvider>;
      }>
    | undefined;
  let activeAmbiguousPicker:
    | ReturnType<typeof createAmbiguousLinkPicker>
    | undefined;
  let activeMissingNoteCreator:
    | ReturnType<typeof createMissingNoteCreator>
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
      const missingNoteCreator = createMissingNoteCreator({
        confirmCreate: async displayName => {
          const choice = await vscode.window.showWarningMessage(
            `Create note "${displayName}"?`,
            { modal: true },
            'Create Note'
          );
          return choice === 'Create Note';
        },
        createNote: async (missingContext, isSourceValid) => {
          const defaultExtension = foam.workspace.defaultExtension || '.md';
          const rawTarget = missingContext.rawTarget;
          const hasDefaultExt = rawTarget
            .toLowerCase()
            .endsWith(defaultExtension.toLowerCase());
          const title = hasDefaultExt
            ? rawTarget.slice(0, -defaultExtension.length)
            : rawTarget;
          const notePath = hasDefaultExt
            ? rawTarget
            : rawTarget + defaultExtension;
          const isRelativeMarkdownLink =
            missingContext.linkType === 'link' && !rawTarget.startsWith('/');
          return vscode.commands.executeCommand<{
            didCreateFile: boolean;
            uri: URI | undefined;
          }>('foam-vscode.create-note', {
            title,
            notePath,
            sourceLink: Location.forObjectWithRange(
              missingContext.sourceUri,
              missingContext.link
            ),
            onFileExists: 'open',
            onRelativeNotePath: isRelativeMarkdownLink
              ? 'resolve-from-current-dir'
              : undefined,
            sourceContext: {
              directory: missingContext.sourceUri.getDirectory(),
              selectedText: '',
            },
            validateSourceLink: isSourceValid,
            exclusiveWrite: true,
          });
        },
        refreshWorkspace: async uri => {
          await foam.workspace.fetchAndSet(uri);
        },
        openNote: async uri => {
          await revealCoordinator.openAndReveal(uri.asPlain());
        },
        onError: error => {
          const message =
            error instanceof Error ? error.message : 'Unknown error';
          if (message.includes('User did not provide')) {
            return;
          }
          void vscode.window.showErrorMessage(
            `Foam could not create the linked note: ${message}`
          );
        },
      });
      activeMissingNoteCreator = missingNoteCreator;
      const getOpenDocument = (uri: URI) => {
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
                    document.lineAt(line).range.end.character + (line ? 1 : 0);
                  if (length > maxBytes) return false;
                }
                return true;
              },
            }
          : undefined;
      };
      const exists = async (uri: URI) => {
        try {
          await vscode.workspace.fs.stat(toVsCodeUri(uri));
          return true;
        } catch {
          return false;
        }
      };
      const MAX_PARSE_CACHE_ENTRIES = 16;
      const parseCache = new Map<
        string,
        { version: number; text: string; resource: Resource }
      >();
      const cachedParser = {
        parse(uri: URI, text: string): Resource {
          const openDoc = vscode.workspace.textDocuments.find(open =>
            fromVsCodeUri(open.uri).isEqual(uri)
          );
          if (!openDoc) {
            return foam.services.parser.parse(uri, text);
          }
          const key = uri.toString();
          const hit = parseCache.get(key);
          if (hit && hit.version === openDoc.version && hit.text === text) {
            parseCache.delete(key);
            parseCache.set(key, hit);
            return hit.resource;
          }
          const resource = foam.services.parser.parse(uri, text);
          parseCache.delete(key);
          parseCache.set(key, {
            version: openDoc.version,
            text,
            resource,
          });
          if (parseCache.size > MAX_PARSE_CACHE_ENTRIES) {
            const oldestKey = parseCache.keys().next().value;
            if (oldestKey !== undefined) {
              parseCache.delete(oldestKey);
            }
          }
          return resource;
        },
      };
      return {
        foam,
        parseCache,
        cachedParser,
        ambiguousPicker,
        missingNoteCreator,
        provideCompletion: createCompletionProvider({
          workspace: foam.workspace,
          graph: foam.graph,
          tags: foam.tags,
          parser: cachedParser,
          getOpenDocumentText: uri => getOpenDocument(uri)?.getText(),
          getOptions: () => ({
            labelStyle: Config.getCompletionLabel(),
            useAlias: Config.getCompletionUseAlias(),
            linkFormat: Config.getCompletionLinkFormat(),
            directoryMode: Config.getLinksDirectoryMode(),
          }),
        }),
        provideHover: createHoverProvider({
          workspace: foam.workspace,
          parser: cachedParser,
          isHoverEnabled: () => Config.getLinksHoverEnable(),
          readMarkdown: (uri, maxBytes) =>
            readBoundedMarkdown(uri, foam.workspace.roots, maxBytes),
          getOpenDocument,
          isCanonicalPathPermitted: uri =>
            isCanonicalPathWithinRoots(uri, foam.workspace.roots),
          exists,
        }),
        openLink: createLinkNavigator({
          workspace: foam.workspace,
          parser: cachedParser,
          getOpenDocumentText: uri => getOpenDocument(uri)?.getText(),
          exists,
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
          getOpenDocument,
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
      const { cachedParser, openLink, ambiguousPicker, missingNoteCreator } =
        await getResolverState();
      const capturedVersion = document.version;
      const capturedUri = fromVsCodeUri(document.uri);
      const watchSourceChange = (onChange: () => void) => {
        const sub = vscode.workspace.onDidChangeTextDocument(event => {
          if (event.document === document && event.contentChanges.length > 0) {
            onChange();
          }
        });
        return () => sub.dispose();
      };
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
                watchSourceChange,
                context: ambiguousContext,
              });
            }
          : undefined,
        session
          ? missingContext => {
              const isMissingSourceValid = () => {
                if (document.isClosed || document.version !== capturedVersion) {
                  return false;
                }
                const parsed = cachedParser.parse(
                  capturedUri,
                  document.getText()
                );
                const liveLink = parsed.links.find(
                  candidate =>
                    Range.containsPosition(candidate.range, position) &&
                    candidate.rawText === missingContext.link.rawText &&
                    candidate.range.start.line ===
                      missingContext.linkRange.start.line &&
                    candidate.range.start.character ===
                      missingContext.linkRange.start.character &&
                    candidate.range.end.line ===
                      missingContext.linkRange.end.line &&
                    candidate.range.end.character ===
                      missingContext.linkRange.end.character
                );
                return Boolean(liveLink);
              };
              const watchMissingSourceChange = (onChange: () => void) => {
                const sub = vscode.workspace.onDidChangeTextDocument(event => {
                  if (
                    event.document !== document ||
                    event.contentChanges.length === 0
                  ) {
                    return;
                  }
                  if (
                    missingContext.linkType === 'wikilink' &&
                    event.contentChanges.length === 1
                  ) {
                    const change = event.contentChanges[0];
                    const r = missingContext.linkRange;
                    if (
                      change.range &&
                      change.range.start.line === r.start.line &&
                      change.range.start.character === r.start.character &&
                      change.range.end.line === r.end.line &&
                      change.range.end.character === r.end.character &&
                      change.text.startsWith('[[') &&
                      change.text.endsWith(']]')
                    ) {
                      return;
                    }
                  }
                  onChange();
                });
                return () => sub.dispose();
              };
              missingNoteCreator.schedule({
                sessionId: session.sessionId,
                sessionSignal: session.signal,
                sourceVersion: capturedVersion,
                isSourceValid: isMissingSourceValid,
                watchSourceChange: watchMissingSourceChange,
                context: missingContext,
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
    },
    async (document, position) => {
      const { provideHover } = await getResolverState();
      return provideHover(
        fromVsCodeUri(document.uri),
        document.getText(),
        position
      );
    },
    uri => revealCoordinator.openAndReveal(uri),
    async (document, params) => {
      const attachmentFolder = vscode.workspace
        .getConfiguration('foam.livePreview', document.uri)
        .get<string>('attachmentFolder', 'attachments');
      const result = await saveMediaAttachment({
        documentUri: document.uri,
        workspaceFolder: vscode.workspace.getWorkspaceFolder(document.uri),
        isTrusted: vscode.workspace.isTrusted,
        attachmentFolder,
        params,
        onSaved: async savedPath => {
          const foam = await foamPromise;
          await foam.workspace.fetchAndSet(
            fromVsCodeUri(vscode.Uri.file(savedPath))
          );
        },
      });
      if (!result.ok) {
        void vscode.window.showWarningMessage(result.message);
      }
      return result;
    }
  );

  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument?.(document => {
      void resolverState?.then(state => {
        state.parseCache.delete(fromVsCodeUri(document.uri).toString());
      });
    }) ?? new vscode.Disposable(() => {}),
    new vscode.Disposable(() => {
      void resolverState?.then(state => state.parseCache.clear());
      activeAmbiguousPicker?.dispose();
      activeMissingNoteCreator?.dispose();
      revealCoordinator.dispose();
    }),
    registerLivePreviewNavigation({
      hasSession: uri => revealCoordinator.hasSession(uri),
      openAndReveal: (uri, range, viewColumn) =>
        revealCoordinator.openAndReveal(uri, range, viewColumn),
    }),
    vscode.commands.registerCommand(
      'foam-vscode.open-in-live-preview',
      async (uri?: vscode.Uri) => {
        const target = getSwitchTarget(uri);
        if (target) await openInLivePreview(target);
      }
    ),
    vscode.commands.registerCommand(
      'foam-vscode.open-in-text-editor',
      async (uri?: vscode.Uri) => {
        const target = getSwitchTarget(uri);
        if (target) {
          await vscode.commands.executeCommand(
            'vscode.openWith',
            toVsCodeUri(target.asPlain()),
            'default'
          );
        }
      }
    ),
    vscode.commands.registerCommand(
      LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
      async (uri: URI, range?: TextRange, viewColumn?: vscode.ViewColumn) => {
        if (!uri || typeof uri.asPlain !== 'function' || !isMarkdownUri(uri)) {
          return;
        }
        await openInLivePreview(
          uri,
          isValidTextRange(range) ? range : undefined,
          viewColumn
        );
      }
    ),
    vscode.window.registerCustomEditorProvider(
      LIVE_PREVIEW_VIEW_TYPE,
      provider,
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: false },
      }
    )
  );
}
