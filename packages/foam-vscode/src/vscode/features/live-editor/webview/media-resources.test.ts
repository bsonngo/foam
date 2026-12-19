import { expect, test, vi } from 'vitest';
import { MAX_MEDIA_BYTES } from '../shared/protocol';
import { createMediaResourceClient } from './media-resources';

function bytes(value = 1): ArrayBuffer {
  return Uint8Array.of(value).buffer;
}

test.each(['video/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg'] as const)(
  'creates and revokes a %s Blob URL',
  async mime => {
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:media');
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    try {
      const calls: unknown[] = [];
      const client = createMediaResourceClient({
        request(
          method: 'media.resolve' | 'media.cancel',
          params: { destination: string } | { requestId: string },
          id?: string
        ) {
          calls.push({ method, params, id });
          return Promise.resolve({ mime, bytes: bytes() });
        },
      });
      const first = await client.load('./clip');
      const second = await client.load('./clip');
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        method: 'media.resolve',
        params: { destination: './clip' },
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect((create.mock.calls[0][0] as Blob).type).toBe(mime);
      first.release();
      expect(revoke).not.toHaveBeenCalled();
      second.release();
      second.release();
      expect(revoke).toHaveBeenCalledOnce();
      client.dispose();
    } finally {
      create.mockRestore();
      revoke.mockRestore();
    }
  }
);

test('rejects malformed binary and unsupported MIME before URL creation', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:media');
  try {
    for (const result of [
      { mime: 'video/mp4', bytes: new Uint8Array([1]) },
      { mime: 'video/webm', bytes: bytes() },
      { mime: 'video/mp4', bytes: new ArrayBuffer(MAX_MEDIA_BYTES + 1) },
    ]) {
      const client = createMediaResourceClient({
        request: () => Promise.resolve(result),
      });
      await expect(client.load('clip.mp4')).rejects.toThrow(
        'Invalid media response'
      );
      client.dispose();
    }
    expect(create).not.toHaveBeenCalled();
  } finally {
    create.mockRestore();
  }
});

test('cancellation rejects promptly, cancels the active Host read and ignores late bytes', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:media');
  try {
    let reply!: (value: unknown) => void;
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = createMediaResourceClient({
      request(method, params) {
        calls.push({ method, params });
        return method === 'media.cancel'
          ? Promise.resolve({ cancelled: true })
          : new Promise(resolve => {
              reply = resolve;
            });
      },
    });
    const abort = new AbortController();
    const pending = client.load('clip.mp4', abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.map(call => call.method)).toEqual([
      'media.resolve',
      'media.cancel',
    ]);
    reply({ mime: 'video/mp4', bytes: bytes() });
    await Promise.resolve();
    expect(create).not.toHaveBeenCalled();
    client.dispose();
  } finally {
    create.mockRestore();
  }
});

test('concurrent consumers share one read and dispose revokes their shared URL', async () => {
  const create = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:shared');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    let reply!: (value: unknown) => void;
    let reads = 0;
    const client = createMediaResourceClient({
      request(method) {
        if (method === 'media.cancel')
          return Promise.resolve({ cancelled: true });
        reads++;
        return new Promise(resolve => {
          reply = resolve;
        });
      },
    });
    const first = client.load('same.mp4');
    const second = client.load('same.mp4');
    expect(reads).toBe(1);
    reply({ mime: 'video/mp4', bytes: bytes() });
    const handles = await Promise.all([first, second]);
    expect(handles[0].url).toBe(handles[1].url);
    client.dispose();
    handles.forEach(handle => handle.release());
    expect(create).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledOnce();
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});

test('serializes Host reads and bounds the number of pending resources', async () => {
  const replies: Array<(value: unknown) => void> = [];
  const calls: string[] = [];
  const client = createMediaResourceClient({
    request(method, params) {
      if (method === 'media.cancel')
        return Promise.resolve({ cancelled: true });
      if ('destination' in params) calls.push(params.destination);
      return new Promise(resolve => {
        replies.push(resolve);
      });
    },
  });
  const aborts = Array.from({ length: 8 }, () => new AbortController());
  const pending = aborts.map((abort, index) =>
    client.load(`clip-${index}.mp4`, abort.signal)
  );
  expect(calls).toEqual(['clip-0.mp4']);
  await expect(client.load('ninth.mp4')).rejects.toMatchObject({
    code: 'MEDIA_BUSY',
  });
  aborts.forEach(abort => abort.abort());
  await Promise.all(
    pending.map(result =>
      expect(result).rejects.toMatchObject({ name: 'AbortError' })
    )
  );
  replies[0]({ mime: 'video/mp4', bytes: bytes() });
  client.dispose();
});
