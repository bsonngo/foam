import { PROTOCOL_VERSION, RPC_CHANNEL } from '../shared/protocol';
import type {
  HostEvent,
  RpcError,
  RpcRequest,
  RpcResponse,
} from '../shared/protocol';
import { isHostToWebviewMessage } from '../shared/protocol-validation';

const requestTimeoutMs = 10_000;

type Method = RpcRequest['method'];
type RpcResultMap = {
  [K in Method]: Extract<RpcResponse, { method: K; ok: true }>['result'];
};
type RpcResult<M extends Method> = RpcResultMap[M];

interface PendingRequest {
  method: Method;
  timer: number;
  receive(response: RpcResponse): void;
  reject(reason: unknown): void;
}

export function createRpcClient(
  sessionId: string,
  transport: { postMessage(message: unknown): void },
  receiveEvent: (event: HostEvent) => void
) {
  const pending = new Map<string, PendingRequest>();
  let disposed = false;

  function onMessage(event: MessageEvent<unknown>): void {
    const message = event.data;
    if (!isHostToWebviewMessage(message) || message.sessionId !== sessionId) {
      return;
    }
    if (message.type === 'event') {
      receiveEvent(message);
      return;
    }

    const request = pending.get(message.id);
    if (!request || message.method !== request.method) {
      return;
    }

    window.clearTimeout(request.timer);
    pending.delete(message.id);
    request.receive(message);
  }

  window.addEventListener('message', onMessage);

  return {
    async request<M extends Method>(
      method: M,
      params: Extract<RpcRequest, { method: NoInfer<M> }>['params'],
      id: string = crypto.randomUUID()
    ): Promise<RpcResult<M>> {
      if (disposed) {
        throw new Error('The RPC client is disposed.');
      }

      return new Promise<RpcResult<M>>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pending.delete(id);
          reject({
            code: 'rpc-timeout',
            message: 'VS Code did not respond in time.',
          } satisfies RpcError);
        }, requestTimeoutMs);

        pending.set(id, {
          method,
          timer,
          receive(response) {
            if (response.ok) {
              // onMessage has validated the result and matched the method.
              resolve(response.result as RpcResult<M>);
            } else {
              reject(response.error);
            }
          },
          reject,
        });

        try {
          transport.postMessage({
            channel: RPC_CHANNEL,
            protocol: PROTOCOL_VERSION,
            type: 'request',
            sessionId,
            id,
            method,
            params,
          });
        } catch (error) {
          window.clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    },

    dispose(): void {
      disposed = true;
      window.removeEventListener('message', onMessage);
      const error = new Error('The RPC client is disposed.');
      for (const request of pending.values()) {
        window.clearTimeout(request.timer);
        request.reject(error);
      }
      pending.clear();
    },
  };
}
