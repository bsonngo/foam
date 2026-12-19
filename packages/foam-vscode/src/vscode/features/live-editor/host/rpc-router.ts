import type { URI } from '@foam/core';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import type {
  CompletionProvideResult,
  HoverProvideResult,
  LinkOpenStatus,
  MediaResult,
  MediaSaveParams,
  MediaSaveResult,
  NoteEmbedRpcResult,
  RpcError,
  RpcRequest,
  RpcResponse,
  TextPosition,
} from '../shared/protocol';
import { isWebviewToHostMessage } from '../shared/protocol-validation';
import { sameRevision } from '../shared/text-changes';
import { DocumentSyncError } from './document-sync';
import type { DocumentSyncSession } from './document-sync';
import { ImageResolveError } from './image-resolver';
import { MediaResolveError } from './media-errors';
import type { NoteEmbedResult } from './note-embed-resolver';

function toRpcError(error: unknown): RpcError {
  return error instanceof ImageResolveError
    ? { code: error.code, message: error.message }
    : error instanceof DocumentSyncError
    ? { code: error.code, message: error.message }
    : {
        code: 'sync-error',
        message: 'The document could not be synchronized.',
      };
}

export function createRpcRouter(
  sessionId: string,
  document: DocumentSyncSession,
  resolveImage?: (
    destination: string
  ) => Promise<
    Extract<RpcResponse, { method: 'image.resolve'; ok: true }>['result']
  >,
  resolveMedia?: (
    destination: string,
    signal: AbortSignal
  ) => Promise<MediaResult>,
  openMedia?: (destination: string, signal: AbortSignal) => Promise<void>,
  resolveEmbed?: (destination: string) => Promise<NoteEmbedResult>,
  openEmbedTarget?: (uri: URI) => Promise<void>,
  trackEmbed?: (id: string) => (target?: URI) => void,
  untrackEmbed?: (id: string) => void,
  openLink?: (position: TextPosition) => Promise<LinkOpenStatus>,
  provideCompletion?: (
    position: TextPosition
  ) => Promise<CompletionProvideResult>,
  provideHover?: (position: TextPosition) => Promise<HoverProvideResult>,
  saveMedia?: (params: MediaSaveParams) => Promise<MediaSaveResult>
) {
  let disposed = false;
  let ready = false;
  let activeMedia: { id: string; controller: AbortController } | undefined;

  return {
    get ready(): boolean {
      return ready && !disposed;
    },

    handle(message: unknown): Promise<RpcResponse | undefined> | undefined {
      if (
        disposed ||
        !isWebviewToHostMessage(message) ||
        message.sessionId !== sessionId
      ) {
        return;
      }

      const response = {
        channel: RPC_CHANNEL,
        protocol: PROTOCOL_VERSION,
        type: 'response',
        sessionId,
        id: message.id,
      } as const;
      const failure = (error: RpcError): RpcResponse => ({
        ...response,
        method: message.method,
        ok: false,
        error,
      });

      async function route(request: RpcRequest): Promise<RpcResponse> {
        try {
          const { method } = request;
          if (
            (method === 'document.apply' || method === 'document.save') &&
            !ready
          ) {
            return failure({
              code: 'session-not-ready',
              message: 'The editor session has not completed its handshake.',
            });
          }
          if (method === 'image.resolve' && !ready) {
            return failure({
              code: 'INVALID_SESSION',
              message: 'The editor session is unavailable.',
            });
          }
          if (
            (method === 'media.resolve' ||
              method === 'media.cancel' ||
              method === 'media.open' ||
              method === 'media.save') &&
            !ready
          ) {
            return failure({
              code: 'INVALID_SESSION',
              message: 'The editor session is unavailable.',
            });
          }
          if (
            (method === 'embed.resolve' ||
              method === 'embed.open' ||
              method === 'embed.unsubscribe' ||
              method === 'link.open' ||
              method === 'completion.provide' ||
              method === 'hover.provide') &&
            !ready
          ) {
            return failure({
              code: 'INVALID_SESSION',
              message: 'The editor session is unavailable.',
            });
          }
          switch (method) {
            case 'document.apply':
              return {
                ...response,
                method,
                ok: true,
                result: await document.apply(request),
              };
            case 'document.save':
              return {
                ...response,
                method,
                ok: true,
                result: await document.save(request),
              };
            case 'document.snapshot':
              return {
                ...response,
                method,
                ok: true,
                result: await document.reload(),
              };
            case 'session.ready': {
              const result = document.getSnapshot();
              ready = true;
              return { ...response, method, ok: true, result };
            }
            case 'image.resolve':
              if (!resolveImage) {
                return failure({
                  code: 'HOST_READ_FAILURE',
                  message: 'The image could not be read.',
                });
              }
              return {
                ...response,
                method,
                ok: true,
                result: await resolveImage(request.params.destination),
              };
            case 'media.resolve': {
              if (!resolveMedia)
                throw new MediaResolveError('UNSUPPORTED_ENVIRONMENT');
              if (activeMedia)
                return failure({
                  code: 'MEDIA_BUSY',
                  message: 'Another media file is being read.',
                });
              const controller = new AbortController();
              activeMedia = { id: request.id, controller };
              try {
                const result = await resolveMedia(
                  request.params.destination,
                  controller.signal
                );
                if (controller.signal.aborted)
                  throw new MediaResolveError('CANCELLED');
                return { ...response, method, ok: true, result };
              } catch (error) {
                if (controller.signal.aborted)
                  throw new MediaResolveError('CANCELLED');
                throw error;
              } finally {
                activeMedia = undefined;
              }
            }
            case 'media.cancel': {
              const active = activeMedia;
              const cancelled =
                active !== undefined && active.id === request.params.requestId;
              if (cancelled) active.controller.abort();
              return { ...response, method, ok: true, result: { cancelled } };
            }
            case 'media.open': {
              if (!openMedia)
                throw new MediaResolveError('UNSUPPORTED_ENVIRONMENT');
              if (activeMedia)
                return failure({
                  code: 'MEDIA_BUSY',
                  message: 'Another media file is being read.',
                });
              const controller = new AbortController();
              activeMedia = { id: request.id, controller };
              try {
                await openMedia(request.params.destination, controller.signal);
                if (disposed || controller.signal.aborted)
                  throw new MediaResolveError('CANCELLED');
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { opened: true },
                };
              } finally {
                activeMedia = undefined;
              }
            }
            case 'media.save':
              if (!saveMedia) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: {
                    ok: false,
                    code: 'write-failed',
                    message: 'Media storage is unavailable.',
                  },
                };
              }
              return {
                ...response,
                method,
                ok: true,
                result: await saveMedia(request.params),
              };
            case 'embed.open':
            case 'embed.resolve': {
              if (!resolveEmbed) {
                return failure({
                  code: 'EMBED_UNAVAILABLE',
                  message: 'Note embeds are unavailable.',
                });
              }
              const finishTracking =
                request.method === 'embed.resolve' &&
                request.params.subscriptionId
                  ? trackEmbed?.(request.params.subscriptionId)
                  : undefined;
              let resolved: NoteEmbedResult | undefined;
              try {
                resolved = await resolveEmbed(request.params.destination);
              } finally {
                finishTracking?.(resolved?.targetUri);
              }
              if (method === 'embed.open') {
                const target = resolved.targetUri;
                const opened =
                  !disposed &&
                  !!openEmbedTarget &&
                  !!target &&
                  (resolved.status === 'ok' || resolved.status === 'truncated');
                if (opened) {
                  await openEmbedTarget(target.with({ fragment: '' }));
                }
                return { ...response, method, ok: true, result: { opened } };
              }
              const result: NoteEmbedRpcResult = {
                status: resolved.status,
                content: resolved.content,
                ...(resolved.displayTitle === undefined
                  ? {}
                  : { displayTitle: resolved.displayTitle }),
                ...(resolved.reason === undefined
                  ? {}
                  : { reason: resolved.reason }),
              };
              return { ...response, method, ok: true, result };
            }
            case 'embed.unsubscribe':
              untrackEmbed?.(request.params.subscriptionId);
              return {
                ...response,
                method,
                ok: true,
                result: { unsubscribed: true },
              };
            case 'link.open': {
              let currentRevision;
              try {
                currentRevision = document.getSnapshot().revision;
              } catch {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!sameRevision(request.params.revision, currentRevision)) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!openLink) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'error' },
                };
              }
              const status = await openLink(request.params.position);
              return {
                ...response,
                method,
                ok: true,
                result: { status: disposed ? 'stale' : status },
              };
            }
            case 'completion.provide': {
              let currentRevision;
              try {
                currentRevision = document.getSnapshot().revision;
              } catch {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!sameRevision(request.params.revision, currentRevision)) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!provideCompletion) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'error' },
                };
              }
              const result = await provideCompletion(request.params.position);
              return {
                ...response,
                method,
                ok: true,
                result: disposed ? { status: 'stale' } : result,
              };
            }
            case 'hover.provide': {
              let currentRevision;
              try {
                currentRevision = document.getSnapshot().revision;
              } catch {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!sameRevision(request.params.revision, currentRevision)) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              if (!provideHover) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'error' },
                };
              }
              const result = await provideHover(request.params.position);
              if (disposed) {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              try {
                const afterRevision = document.getSnapshot().revision;
                if (!sameRevision(request.params.revision, afterRevision)) {
                  return {
                    ...response,
                    method,
                    ok: true,
                    result: { status: 'stale' },
                  };
                }
              } catch {
                return {
                  ...response,
                  method,
                  ok: true,
                  result: { status: 'stale' },
                };
              }
              return {
                ...response,
                method,
                ok: true,
                result,
              };
            }
          }
        } catch (error) {
          if (
            request.method === 'media.resolve' ||
            request.method === 'media.open'
          ) {
            const safe =
              error instanceof MediaResolveError
                ? error
                : new MediaResolveError('HOST_READ_FAILURE');
            return failure({ code: safe.code, message: safe.message });
          }
          if (request.method === 'media.save') {
            return {
              ...response,
              method: 'media.save',
              ok: true,
              result: {
                ok: false,
                code: 'write-failed',
                message: 'Could not save the media file.',
              },
            };
          }
          if (
            request.method === 'image.resolve' &&
            !(error instanceof ImageResolveError)
          ) {
            return failure({
              code: 'HOST_READ_FAILURE',
              message: 'The image could not be read.',
            });
          }
          if (
            request.method === 'embed.resolve' ||
            request.method === 'embed.open'
          ) {
            return failure({
              code: 'EMBED_RESOLVE_FAILURE',
              message: 'The note embed could not be resolved.',
            });
          }
          if (request.method === 'link.open') {
            return {
              ...response,
              method: 'link.open',
              ok: true,
              result: { status: 'error' },
            };
          }
          if (request.method === 'completion.provide') {
            return {
              ...response,
              method: 'completion.provide',
              ok: true,
              result: { status: 'error' },
            };
          }
          if (request.method === 'hover.provide') {
            return {
              ...response,
              method: 'hover.provide',
              ok: true,
              result: { status: 'error' },
            };
          }
          return failure(toRpcError(error));
        }
      }
      return route(message).then(result => (disposed ? undefined : result));
    },

    dispose(): void {
      disposed = true;
      activeMedia?.controller.abort();
      document.dispose();
    },
  };
}
