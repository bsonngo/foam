import type { RpcResponse } from '../shared/protocol';
import { isImageResult } from '../shared/protocol-validation';

type ImageResult = Extract<
  RpcResponse,
  { method: 'image.resolve'; ok: true }
>['result'];

interface ImageRpc {
  request(
    method: 'image.resolve',
    params: { destination: string }
  ): Promise<unknown>;
}

export interface ImageResourceHandle {
  readonly url: string;
  readonly mime: ImageResult['mime'];
  release(): void;
}

function cancelled(): DOMException {
  return new DOMException('The image request was cancelled.', 'AbortError');
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error('Invalid image response.');
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function createImageResourceClient(rpc: ImageRpc) {
  const lifetime = new AbortController();
  const urls = new Set<string>();

  return {
    async load(
      destination: string,
      signal?: AbortSignal
    ): Promise<ImageResourceHandle> {
      if (lifetime.signal.aborted || signal?.aborted) throw cancelled();

      const result = await new Promise<unknown>((resolve, reject) => {
        const cleanup = () => {
          lifetime.signal.removeEventListener('abort', abort);
          signal?.removeEventListener('abort', abort);
        };
        const abort = () => {
          cleanup();
          reject(cancelled());
        };
        lifetime.signal.addEventListener('abort', abort, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
        try {
          rpc.request('image.resolve', { destination }).then(
            value => {
              cleanup();
              resolve(value);
            },
            error => {
              cleanup();
              reject(error);
            }
          );
        } catch (error) {
          cleanup();
          reject(error);
        }
      });

      if (lifetime.signal.aborted || signal?.aborted) throw cancelled();
      if (!isImageResult(result)) throw new Error('Invalid image response.');
      const bytes = decodeBase64(result.base64);
      if (lifetime.signal.aborted || signal?.aborted) throw cancelled();

      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
      urls.add(url);
      return {
        url,
        mime: result.mime,
        release() {
          if (urls.delete(url)) URL.revokeObjectURL(url);
        },
      };
    },

    dispose(): void {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
