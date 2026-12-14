import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import type { RpcError, RpcRequest, RpcResponse } from '../shared/protocol';
import { isWebviewToHostMessage } from '../shared/protocol-validation';
import { DocumentSyncError } from './document-sync';
import type { DocumentSyncSession } from './document-sync';

function toRpcError(error: unknown): RpcError {
  return error instanceof DocumentSyncError
    ? { code: error.code, message: error.message }
    : {
        code: 'sync-error',
        message: 'The document could not be synchronized.',
      };
}

export function createRpcRouter(
  sessionId: string,
  document: DocumentSyncSession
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
          }
        } catch (error) {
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
