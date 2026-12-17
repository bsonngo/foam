import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import type { RpcError, RpcRequest, RpcResponse } from '../shared/protocol';
import { isWebviewToHostMessage } from '../shared/protocol-validation';
import { DocumentSyncError } from './document-sync';
import type { DocumentSyncSession } from './document-sync';
import { ImageResolveError } from './image-resolver';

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
  >
) {
  let disposed = false;
  let ready = false;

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
          }
        } catch (error) {
          if (
            request.method === 'image.resolve' &&
            !(error instanceof ImageResolveError)
          ) {
            return failure({
              code: 'HOST_READ_FAILURE',
              message: 'The image could not be read.',
            });
          }
          return failure(toRpcError(error));
        }
      }
      return route(message).then(result => (disposed ? undefined : result));
    },

    dispose(): void {
      disposed = true;
      document.dispose();
    },
  };
}
