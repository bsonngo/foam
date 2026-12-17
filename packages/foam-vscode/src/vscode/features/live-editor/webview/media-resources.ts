import type { MediaMime } from '../shared/protocol';
import { isMediaResult } from '../shared/protocol-validation';

export interface MediaResourceHandle {
  readonly url: string;
  readonly mime: MediaMime;
  release(): void;
}

interface MediaRpc {
  request(
    method: 'media.resolve',
    params: { destination: string },
    id: string
  ): Promise<unknown>;
  request(
    method: 'media.cancel',
    params: { requestId: string }
  ): Promise<unknown>;
}

interface Consumer {
  resolve(handle: MediaResourceHandle): void;
  reject(error: unknown): void;
  signal?: AbortSignal;
  abort(): void;
}

interface Entry {
  destination: string;
  consumers: Set<Consumer>;
  references: number;
  requestId?: string;
  url?: string;
  mime?: MediaMime;
}

const maxResources = 8; // At most 40 MiB of validated media payloads.

function cancelled(): DOMException {
  return new DOMException('The media request was cancelled.', 'AbortError');
}

export function createMediaResourceClient(rpc: MediaRpc) {
  const entries = new Map<string, Entry>();
  const queue: Entry[] = [];
  let active: Entry | undefined;
  let disposed = false;

  function remove(entry: Entry, cancelRead = false): void {
    if (entries.get(entry.destination) === entry)
      entries.delete(entry.destination);
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.url = undefined;
    const index = queue.indexOf(entry);
    if (index >= 0) queue.splice(index, 1);
    if (cancelRead && active === entry && entry.requestId)
      void rpc
        .request('media.cancel', { requestId: entry.requestId })
        .catch(() => {});
  }

  function release(entry: Entry): void {
    entry.references--;
    if (entry.references === 0 && entry.consumers.size === 0) remove(entry);
  }

  function handle(entry: Entry): MediaResourceHandle {
    entry.references++;
    let released = false;
    return {
      url: entry.url!,
      mime: entry.mime!,
      release() {
        if (released) return;
        released = true;
        release(entry);
      },
    };
  }

  function settle(entry: Entry, error?: unknown): void {
    for (const consumer of entry.consumers) {
      consumer.signal?.removeEventListener('abort', consumer.abort);
      if (error) consumer.reject(error);
      else consumer.resolve(handle(entry));
    }
    entry.consumers.clear();
    if (error || entry.references === 0) remove(entry);
  }

  function pump(): void {
    if (active || disposed) return;
    const entry = queue.shift();
    if (!entry) return;
    active = entry;
    const id = crypto.randomUUID();
    entry.requestId = id;
    void rpc
      .request('media.resolve', { destination: entry.destination }, id)
      .then(result => {
        if (disposed || entries.get(entry.destination) !== entry) return;
        if (!isMediaResult(result)) throw new Error('Invalid media response.');
        entry.mime = result.mime;
        entry.url = URL.createObjectURL(
          new Blob([result.bytes], { type: result.mime })
        );
        settle(entry);
      })
      .catch(error => {
        if (entries.get(entry.destination) === entry) settle(entry, error);
      })
      .finally(() => {
        active = undefined;
        pump();
      });
  }

  return {
    load(
      destination: string,
      signal?: AbortSignal
    ): Promise<MediaResourceHandle> {
      if (disposed || signal?.aborted) return Promise.reject(cancelled());
      let entry = entries.get(destination);
      if (!entry) {
        if (entries.size >= maxResources)
          return Promise.reject({
            code: 'MEDIA_BUSY',
            message: 'Too many media files are open.',
          });
        entry = { destination, consumers: new Set(), references: 0 };
        entries.set(destination, entry);
        queue.push(entry);
      }
      if (entry.url) return Promise.resolve(handle(entry));
      const pending = entry;
      const result = new Promise<MediaResourceHandle>((resolve, reject) => {
        const consumer: Consumer = {
          resolve,
          reject,
          signal,
          abort() {
            pending.consumers.delete(consumer);
            signal?.removeEventListener('abort', consumer.abort);
            reject(cancelled());
            if (pending.consumers.size === 0 && pending.references === 0)
              remove(pending, true);
          },
        };
        pending.consumers.add(consumer);
        signal?.addEventListener('abort', consumer.abort, { once: true });
      });
      pump();
      return result;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (active?.requestId)
        void rpc
          .request('media.cancel', { requestId: active.requestId })
          .catch(() => {});
      for (const entry of entries.values()) settle(entry, cancelled());
      entries.clear();
      queue.length = 0;
    },
  };
}
