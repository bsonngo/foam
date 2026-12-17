import { expect, test, vi } from 'vitest';
import { MAX_IMAGE_BYTES } from '../shared/protocol';
import { createImageResourceClient } from './image-resources';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

async function withBlobUrls(
  run: (created: Blob[], revoked: string[]) => Promise<void>
) {
  const created: Blob[] = [];
  const revoked: string[] = [];
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    created.push(blob as Blob);
    return `blob:foam-test-${created.length}`;
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => {
    revoked.push(url);
  });
  try {
    await run(created, revoked);
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
}

test.each([
  ['image/png', png],
  ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  ['image/gif', Buffer.from('GIF89a')],
  ['image/webp', Buffer.from('RIFF0000WEBP')],
] as const)(
  'decodes a validated %s response into a Blob handle',
  async (mime, bytes) => {
    await withBlobUrls(async (created, revoked) => {
      const calls: unknown[] = [];
      const client = createImageResourceClient({
        request(method, params) {
          calls.push({ method, params });
          return Promise.resolve({ mime, base64: bytes.toString('base64') });
        },
      });
      const handle = await client.load('raw image path');
      expect(calls).toEqual([
        { method: 'image.resolve', params: { destination: 'raw image path' } },
      ]);
      expect(handle).toMatchObject({ url: 'blob:foam-test-1', mime });
      expect(created).toHaveLength(1);
      expect(created[0].type).toBe(mime);
      expect(Buffer.from(await created[0].arrayBuffer())).toEqual(bytes);
      handle.release();
      handle.release();
      client.dispose();
      expect(revoked).toEqual(['blob:foam-test-1']);
    });
  }
);

test.each([
  { mime: 'image/png', base64: '%%%not-base64' },
  { mime: 'image/svg+xml', base64: png.toString('base64') },
  {
    mime: 'image/png',
    base64: Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64'),
  },
  { mime: 'image/png', base64: '' },
])(
  'rejects malformed or oversized response before creating a URL',
  async result => {
    await withBlobUrls(async (created, revoked) => {
      const client = createImageResourceClient({
        request: () => Promise.resolve(result),
      });
      await expect(client.load('cat.png')).rejects.toThrow(
        'Invalid image response'
      );
      expect(created).toHaveLength(0);
      client.dispose();
      expect(revoked).toHaveLength(0);
    });
  }
);

test.each([
  'NOT_FOUND',
  'UNSUPPORTED_TYPE',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_SCHEME',
  'OUTSIDE_WORKSPACE',
  'MALFORMED_DESTINATION',
  'INVALID_SESSION',
  'HOST_READ_FAILURE',
])('propagates Host error %s without creating a URL', async code => {
  await withBlobUrls(async (created, revoked) => {
    const error = { code, message: 'Host rejected the image.' };
    const client = createImageResourceClient({
      request: () => Promise.reject(error),
    });
    await expect(client.load('cat.png')).rejects.toBe(error);
    expect(created).toHaveLength(0);
    client.dispose();
    expect(revoked).toHaveLength(0);
  });
});

test('releases every URL exactly once when the client is disposed', async () => {
  await withBlobUrls(async (_created, revoked) => {
    const client = createImageResourceClient({
      request: () =>
        Promise.resolve({ mime: 'image/png', base64: png.toString('base64') }),
    });
    const first = await client.load('first.png');
    const second = await client.load('second.png');
    client.dispose();
    client.dispose();
    first.release();
    second.release();
    expect(revoked).toEqual(['blob:foam-test-1', 'blob:foam-test-2']);
    await expect(client.load('third.png')).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

test('aborting a consumer rejects promptly and ignores a late response', async () => {
  await withBlobUrls(async (created, revoked) => {
    let reply!: (value: unknown) => void;
    const pending = new Promise<unknown>(resolve => {
      reply = resolve;
    });
    const client = createImageResourceClient({ request: () => pending });
    const abort = new AbortController();
    const result = client.load('cat.png', abort.signal);
    abort.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    reply({ mime: 'image/png', base64: png.toString('base64') });
    await Promise.resolve();
    expect(created).toHaveLength(0);
    expect(revoked).toHaveLength(0);
    client.dispose();
  });
});

test('disposing during a pending request rejects promptly and ignores a late response', async () => {
  await withBlobUrls(async (created, revoked) => {
    let reply!: (value: unknown) => void;
    const pending = new Promise<unknown>(resolve => {
      reply = resolve;
    });
    const client = createImageResourceClient({ request: () => pending });
    const result = client.load('cat.png');
    client.dispose();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    reply({ mime: 'image/png', base64: png.toString('base64') });
    await Promise.resolve();
    expect(created).toHaveLength(0);
    expect(revoked).toHaveLength(0);
  });
});

test('propagates RPC failure and does not create a URL', async () => {
  await withBlobUrls(async (created, revoked) => {
    const error = new Error('Transport failed');
    const client = createImageResourceClient({
      request: () => Promise.reject(error),
    });
    await expect(client.load('cat.png')).rejects.toBe(error);
    expect(created).toHaveLength(0);
    expect(revoked).toHaveLength(0);
    client.dispose();
  });
});
