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

interface Consumer {
  resolve(handle: ImageResourceHandle): void;
  reject(error: unknown): void;
  signal?: AbortSignal;
  abort(): void;
}

interface ImageEntry {
  destination: string;
  consumers: Set<Consumer>;
  references: number;
  url?: string;
  mime?: ImageResult['mime'];
}

const DEFAULT_MAX_IMAGE_CACHE = 32;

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

export function createImageResourceClient(
  rpc: ImageRpc,
  maxEntries = DEFAULT_MAX_IMAGE_CACHE
) {
  const lifetime = new AbortController();
  const entries = new Map<string, ImageEntry>();

  function touch(entry: ImageEntry): void {
    if (entries.get(entry.destination) === entry) {
      entries.delete(entry.destination);
      entries.set(entry.destination, entry);
    }
  }

  function remove(entry: ImageEntry): void {
    if (entries.get(entry.destination) === entry) {
      entries.delete(entry.destination);
    }
    if (entry.url) {
      URL.revokeObjectURL(entry.url);
      entry.url = undefined;
    }
  }

  function evictIfNeeded(): void {
    if (entries.size <= maxEntries) {
      return;
    }
    for (const candidate of entries.values()) {
      if (entries.size <= maxEntries) {
        break;
      }
      if (candidate.references === 0 && candidate.consumers.size === 0) {
        remove(candidate);
      }
    }
  }

  function createHandle(entry: ImageEntry): ImageResourceHandle {
    entry.references++;
    let released = false;
    return {
      url: entry.url!,
      mime: entry.mime!,
      release() {
        if (released) {
          return;
        }
        released = true;
        entry.references--;
        if (entry.references === 0 && entry.consumers.size === 0) {
          evictIfNeeded();
        }
      },
    };
  }

  function settle(entry: ImageEntry, error?: unknown): void {
    for (const consumer of entry.consumers) {
      consumer.signal?.removeEventListener('abort', consumer.abort);
      if (error !== undefined) {
        consumer.reject(error);
      } else {
        consumer.resolve(createHandle(entry));
      }
    }
    entry.consumers.clear();
    if (error !== undefined) {
      remove(entry);
    } else {
      evictIfNeeded();
    }
  }

  return {
    async load(
      destination: string,
      signal?: AbortSignal
    ): Promise<ImageResourceHandle> {
      if (lifetime.signal.aborted || signal?.aborted) {
        throw cancelled();
      }

      const cached = entries.get(destination);
      if (cached?.url) {
        touch(cached);
        return createHandle(cached);
      }

      const entry: ImageEntry = cached ?? {
        destination,
        consumers: new Set(),
        references: 0,
      };
      const isNewRequest = !cached;
      if (isNewRequest) {
        entries.set(destination, entry);
      }

      const handlePromise = new Promise<ImageResourceHandle>(
        (resolve, reject) => {
          const consumer: Consumer = {
            resolve,
            reject,
            signal,
            abort() {
              signal?.removeEventListener('abort', consumer.abort);
              entry.consumers.delete(consumer);
              if (
                entry.consumers.size === 0 &&
                entry.references === 0 &&
                !entry.url
              ) {
                remove(entry);
              }
              reject(cancelled());
            },
          };
          entry.consumers.add(consumer);
          signal?.addEventListener('abort', consumer.abort, { once: true });
        }
      );

      if (isNewRequest) {
        let requestPromise: Promise<unknown>;
        try {
          requestPromise = rpc.request('image.resolve', { destination });
        } catch (error) {
          settle(entry, error);
          return handlePromise;
        }
        void requestPromise.then(
          result => {
            if (lifetime.signal.aborted || entry.consumers.size === 0) {
              remove(entry);
              return;
            }
            if (!isImageResult(result)) {
              settle(entry, new Error('Invalid image response.'));
              return;
            }
            const bytes = decodeBase64(result.base64);
            if (lifetime.signal.aborted || entry.consumers.size === 0) {
              remove(entry);
              return;
            }
            entry.mime = result.mime;
            entry.url = URL.createObjectURL(
              new Blob([bytes], { type: result.mime })
            );
            settle(entry);
          },
          error => {
            settle(entry, error);
          }
        );
      }

      return handlePromise;
    },

    dispose(): void {
      if (lifetime.signal.aborted) {
        return;
      }
      lifetime.abort();
      for (const entry of Array.from(entries.values())) {
        for (const consumer of entry.consumers) {
          consumer.signal?.removeEventListener('abort', consumer.abort);
          consumer.reject(cancelled());
        }
        entry.consumers.clear();
        remove(entry);
      }
      entries.clear();
    },
  };
}
