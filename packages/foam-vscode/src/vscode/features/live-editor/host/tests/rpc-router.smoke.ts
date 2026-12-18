import { deepEqual, equal, fail } from 'node:assert/strict';
import { test } from 'node:test';
import { URI } from '@foam/core';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../../shared/protocol';
import type {
  DocumentSnapshot,
  RpcRequest,
  RpcResponse,
} from '../../shared/protocol';
import type { DocumentSyncSession } from '../document-sync';
import { createRpcRouter } from '../rpc-router';

const snapshot = {
  revision: { documentId: 'document-1', version: 1 },
  uri: 'file:///workspace/note.md',
  text: '# Note\n',
  status: { eol: 'CRLF', dirty: false },
} satisfies DocumentSnapshot;

const envelope = {
  channel: RPC_CHANNEL,
  protocol: PROTOCOL_VERSION,
  sessionId: 'session-1',
} as const;

const ready = {
  ...envelope,
  type: 'request',
  id: 'ready-1',
  method: 'session.ready',
  params: {},
} satisfies RpcRequest;

const readSnapshot = {
  ...ready,
  id: 'snapshot-1',
  method: 'document.snapshot',
} satisfies RpcRequest;

const apply = {
  ...ready,
  id: 'apply-1',
  method: 'document.apply',
  params: { base: snapshot.revision, changes: [] },
} satisfies RpcRequest;
const save = {
  ...ready,
  id: 'save-1',
  method: 'document.save',
  params: { base: snapshot.revision },
} satisfies RpcRequest;
const image = {
  ...ready,
  id: 'image-1',
  method: 'image.resolve',
  params: { destination: 'cat.png' },
} satisfies RpcRequest;

const media = {
  ...ready,
  id: 'media-1',
  method: 'media.resolve',
  params: { destination: 'clip.wav' },
} satisfies RpcRequest;

const cancelMedia = {
  ...ready,
  id: 'cancel-1',
  method: 'media.cancel',
  params: { requestId: media.id },
} satisfies RpcRequest;

function mediaRouter(
  resolve: NonNullable<Parameters<typeof createRpcRouter>[3]>,
  open?: NonNullable<Parameters<typeof createRpcRouter>[4]>
) {
  return createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    undefined,
    resolve,
    open
  );
}

type EmbedResult = {
  status: 'ok' | 'missing' | 'error';
  content: string;
  targetUri?: URI;
  displayTitle?: string;
  reason?: 'note' | 'read';
};

function noteEmbedRouter(
  resolve?: (destination: string) => Promise<EmbedResult>,
  sessionId: string = envelope.sessionId,
  open?: (uri: URI) => Promise<void>,
  track?: (id: string) => (uri?: URI) => void,
  untrack?: (id: string) => void
) {
  return createRpcRouter(
    sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected document mutation'),
      save: () => fail('Unexpected document mutation'),
      dispose: () => {},
    },
    undefined,
    undefined,
    undefined,
    resolve,
    open,
    track,
    untrack
  );
}

test('tracks the resolver target under an opaque ID only in the active session', async () => {
  const target = URI.file('/workspace/target.md').with({ fragment: '^block' });
  const tracked: Array<[string, URI | undefined]> = [];
  const router = noteEmbedRouter(
    async () => ({ status: 'ok', content: 'Body', targetUri: target }),
    envelope.sessionId,
    undefined,
    id => uri => tracked.push([id, uri])
  );
  const request = {
    ...embedRequest(),
    params: { destination: '![[target#^block]]', subscriptionId: 'embed-1' },
  };
  await router.handle(request);
  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'stale' }), undefined);
  const result = await router.handle(request);
  if (!isEmbedSuccess(result)) fail('expected note content');
  deepEqual(result.result, { status: 'ok', content: 'Body' });
  deepEqual(tracked, [['embed-1', target]]);
  router.dispose();
  equal(router.handle(request), undefined);
});

test('embed.open opens only a resolved note after handshake and drops a disposed request', async () => {
  const targetUri = URI.file('/workspace/target.md').with({
    fragment: '^block',
  });
  const opened: URI[] = [];
  let finish!: (result: EmbedResult) => void;
  const router = noteEmbedRouter(
    destination =>
      destination === '![[pending]]'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve(
            destination === '![[missing]]'
              ? { status: 'missing', content: '', targetUri }
              : { status: 'ok', content: '', targetUri }
          ),
    envelope.sessionId,
    async uri => {
      opened.push(uri);
    }
  );
  const request = { ...embedRequest(), method: 'embed.open' };
  const early = await router.handle(request);
  equal(early?.ok, false);
  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'stale' }), undefined);
  const missing = await router.handle({
    ...request,
    params: { destination: '![[missing]]' },
  });
  if (missing?.ok !== true || missing.method !== 'embed.open')
    fail('expected open result');
  deepEqual(missing.result, { opened: false });
  const response = await router.handle(request);
  if (response?.ok !== true || response.method !== 'embed.open')
    fail('expected open result');
  deepEqual(response.result, { opened: true });
  deepEqual(opened, [targetUri.with({ fragment: '' })]);
  const pending = router.handle({
    ...request,
    params: { destination: '![[pending]]' },
  });
  router.dispose();
  finish({ status: 'ok', content: '', targetUri });
  equal(await pending, undefined);
  equal(opened.length, 1);
});

function isEmbedSuccess(
  response: RpcResponse | undefined
): response is Extract<RpcResponse, { method: 'embed.resolve'; ok: true }> {
  return response?.ok === true && response.method === 'embed.resolve';
}

function embedRequest(sessionId: string = envelope.sessionId) {
  return {
    ...ready,
    sessionId,
    method: 'embed.resolve',
    params: { destination: '![[target]]' },
  };
}

test('embed.unsubscribe is session-bound, ready-bound, and does not mutate the document', async () => {
  const removed: string[] = [];
  const router = noteEmbedRouter(
    undefined,
    envelope.sessionId,
    undefined,
    undefined,
    id => removed.push(id)
  );
  const request = {
    ...ready,
    id: 'unsubscribe-1',
    method: 'embed.unsubscribe',
    params: { subscriptionId: 'embed-1' },
  };

  const early = await router.handle(request);
  if (early?.ok !== false) fail('expected unavailable session');
  equal(early.error.code, 'INVALID_SESSION');
  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'stale-session' }), undefined);

  const response = await router.handle(request);
  if (response?.ok !== true || response.method !== 'embed.unsubscribe')
    fail('expected unsubscribe response');
  deepEqual(response.result, { unsubscribed: true });
  deepEqual(removed, ['embed-1']);
});

test('embed.resolve requires the active session and propagates resolver statuses', async () => {
  const destinations: string[] = [];
  const router = noteEmbedRouter(async destination => {
    destinations.push(destination);
    if (destination === '![[read-error]]') {
      return { status: 'error', content: '', reason: 'read' };
    }
    return {
      status: 'missing',
      content: '',
      targetUri: URI.file('/private/target.md'),
      reason: 'note',
    };
  });
  const request = embedRequest();

  const early = await router.handle(request);
  if (early?.ok !== false) fail('expected unavailable session');
  equal(early.error.code, 'INVALID_SESSION');
  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'stale-session' }), undefined);
  equal(
    router.handle({
      ...request,
      params: {
        destination: '![[target]]',
        sourceUri: 'file:///private/source.md',
      },
    }),
    undefined
  );

  const result = await router.handle(request);
  if (result?.ok !== true || result.method !== 'embed.resolve')
    fail('expected embed response');
  deepEqual(result.result, {
    status: 'missing',
    content: '',
    reason: 'note',
  });
  deepEqual(destinations, ['![[target]]']);

  const errored = await router.handle({
    ...request,
    id: 'embed-error-1',
    params: { destination: '![[read-error]]' },
  });
  if (errored?.ok !== true || errored.method !== 'embed.resolve')
    fail('expected embed status response');
  deepEqual(errored.result, {
    status: 'error',
    content: '',
    reason: 'read',
  });
  router.dispose();
});

test('each open editor session resolves only through its captured document', async () => {
  const requested: string[] = [];
  const routerA = noteEmbedRouter(async () => {
    requested.push('document-A');
    return { status: 'ok', content: '# A' };
  }, 'session-A');
  const routerB = noteEmbedRouter(async () => {
    requested.push('document-B');
    return { status: 'ok', content: '# B' };
  }, 'session-B');
  await routerA.handle({ ...ready, sessionId: 'session-A' });
  await routerB.handle({ ...ready, sessionId: 'session-B' });

  const responseA = await routerA.handle(embedRequest('session-A'));
  const responseB = await routerB.handle(embedRequest('session-B'));

  if (!isEmbedSuccess(responseA) || !isEmbedSuccess(responseB))
    fail('expected both session-bound embed responses');
  equal(responseA.result.content, '# A');
  equal(responseB.result.content, '# B');
  deepEqual(requested, ['document-A', 'document-B']);
  routerA.dispose();
  routerB.dispose();
});

test('embed.resolve reports Foam unavailability without exposing host paths', async () => {
  const router = noteEmbedRouter(async () => {
    throw new Error('Foam workspace unavailable at C:/private/workspace');
  });
  await router.handle(ready);

  const result = await router.handle(embedRequest());

  if (result?.ok !== false) fail('expected safe RPC failure');
  deepEqual(result.error, {
    code: 'EMBED_RESOLVE_FAILURE',
    message: 'The note embed could not be resolved.',
  });
  router.dispose();
});

test('embed.resolve hides resolver exception details', async () => {
  const router = noteEmbedRouter(async () => {
    throw new Error('C:/private/notes/target.md read failed');
  });
  await router.handle(ready);

  const result = await router.handle(embedRequest());

  if (result?.ok !== false) fail('expected safe RPC failure');
  equal(result.error.message.includes('private'), false);
  router.dispose();
});

test('embed.resolve drops a late response after session disposal', async () => {
  let finish: (result: EmbedResult) => void = () =>
    fail('no pending embed request');
  const router = noteEmbedRouter(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await router.handle(ready);
  const pending = router.handle(embedRequest());
  router.dispose();
  finish({ status: 'ok', content: '# Late note' });

  equal(await pending, undefined);
  equal(router.handle(embedRequest()), undefined);
});

test('media.open requires the active session and passes only the raw destination to the Host', async () => {
  const opened: string[] = [];
  const router = mediaRouter(
    async () => ({ mime: 'audio/wav', bytes: new ArrayBuffer(1) }),
    async destination => {
      opened.push(destination);
    }
  );
  const request = {
    ...media,
    method: 'media.open',
    params: { destination: './clip.wav' },
  } as const;
  const before = await router.handle(request);
  if (before?.ok !== false) fail('expected invalid session');
  equal(before.error.code, 'INVALID_SESSION');
  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'stale' }), undefined);
  const result = await router.handle(request);
  if (result?.ok !== true || result.method !== 'media.open')
    fail('expected open');
  deepEqual(result.result, { opened: true });
  deepEqual(opened, ['./clip.wav']);
  router.dispose();
  equal(router.handle(request), undefined);
});

test('media requires handshake, ignores stale sessions and returns binary bytes', async () => {
  const bytes = Uint8Array.of(0, 128, 255).buffer;
  let called = 0;
  const router = mediaRouter(async destination => {
    equal(destination, 'clip.wav');
    called++;
    return { mime: 'audio/wav', bytes };
  });
  const early = await router.handle(media);
  if (early?.ok !== false) fail('expected a failure');
  equal(early.error.code, 'INVALID_SESSION');
  await router.handle(ready);
  equal(router.handle({ ...media, sessionId: 'stale' }), undefined);
  equal(
    router.handle({
      ...media,
      params: { destination: 'clip.wav', root: 'other' },
    }),
    undefined
  );
  const result = await router.handle(media);
  if (result?.ok !== true || result.method !== 'media.resolve')
    fail('expected media');
  deepEqual(new Uint8Array(result.result.bytes), new Uint8Array(bytes));
  equal(called, 1);
});

test('media keeps one in-flight read through cancellation and disposal', async () => {
  let finish: () => void = () => fail('no pending read');
  let signal: AbortSignal | undefined;
  const router = mediaRouter((_destination, current) => {
    signal = current;
    return new Promise(resolve => {
      finish = () => resolve({ mime: 'audio/wav', bytes: new ArrayBuffer(1) });
    });
  });
  await router.handle(ready);
  const pending = router.handle(media);
  const noMatch = await router.handle({
    ...cancelMedia,
    params: { requestId: 'different' },
  });
  if (noMatch?.ok !== true || noMatch.method !== 'media.cancel')
    fail('expected cancel response');
  equal(noMatch.result.cancelled, false);
  equal(signal?.aborted, false);
  const cancelled = await router.handle(cancelMedia);
  if (cancelled?.ok !== true || cancelled.method !== 'media.cancel')
    fail('expected cancel response');
  equal(cancelled.result.cancelled, true);
  equal(signal?.aborted, true);
  const concurrent = await router.handle({ ...media, id: 'media-2' });
  if (concurrent?.ok !== false) fail('expected busy');
  equal(concurrent.error.code, 'MEDIA_BUSY');
  equal((await router.handle(readSnapshot))?.ok, true);
  finish();
  const late = await pending;
  if (late?.ok !== false) fail('expected cancelled');
  equal(late.error.code, 'CANCELLED');
  const disposed = router.handle({ ...media, id: 'media-3' });
  router.dispose();
  equal(signal?.aborted, true);
  finish();
  equal(await disposed, undefined);
  equal(router.handle(media), undefined);
});

test('media hides unexpected host error details', async () => {
  const router = mediaRouter(async () => {
    throw new Error('C:/private/file.wav');
  });
  await router.handle(ready);
  const reply = await router.handle(media);
  if (reply?.ok !== false) fail('expected failure');
  deepEqual(reply.error, {
    code: 'HOST_READ_FAILURE',
    message: 'The media file could not be read.',
  });
});

function createRouter(
  getSnapshot: DocumentSyncSession['getSnapshot'],
  applyEdit: DocumentSyncSession['apply'] = () => fail('Unexpected edit'),
  dispose = () => {},
  saveDocument: DocumentSyncSession['save'] = () => fail('Unexpected save')
) {
  return createRpcRouter(envelope.sessionId, {
    getSnapshot,
    reload: async () => getSnapshot(),
    apply: applyEdit,
    save: saveDocument,
    dispose,
  });
}

test('returns the document snapshot during a valid handshake', async () => {
  const router = createRouter(() => snapshot);

  deepEqual(await router.handle(ready), {
    ...envelope,
    type: 'response',
    id: ready.id,
    method: ready.method,
    ok: true,
    result: snapshot,
  });
});

test('reads the latest text and revision for each snapshot request', async () => {
  let current: DocumentSnapshot = snapshot;
  const router = createRouter(() => current);
  deepEqual((await router.handle(readSnapshot))?.result, snapshot);

  current = {
    ...snapshot,
    revision: { ...snapshot.revision, version: 2 },
    text: '# Updated\n',
    status: { ...snapshot.status, dirty: true },
  };

  deepEqual((await router.handle(readSnapshot))?.result, current);
});

test('ignores every method from a different session', () => {
  const router = createRouter(() =>
    fail('A request from another session must not read the document.')
  );

  for (const request of [ready, readSnapshot, apply, save]) {
    equal(
      router.handle({ ...request, sessionId: 'another-session' }),
      undefined
    );
  }
});

test('ignores malformed messages before reading the document', () => {
  const router = createRouter(() =>
    fail('A malformed request must not read the document.')
  );

  for (const message of [
    null,
    { ...ready, protocol: 0 },
    { ...ready, id: '' },
    { ...ready, params: { unexpected: true } },
    { ...readSnapshot, params: [] },
    { ...apply, params: {} },
    { ...save, params: { base: { documentId: '', version: 1 } } },
  ]) {
    equal(router.handle(message), undefined);
  }
});

test('preserves the ID, method and session in every response', async () => {
  const router = createRouter(
    () => snapshot,
    async () => ({ revision: snapshot.revision, changed: false })
  );

  for (const request of [ready, readSnapshot, apply]) {
    const response = await router.handle(request);
    equal(response?.id, request.id);
    equal(response?.method, request.method);
    equal(response?.sessionId, request.sessionId);
  }
});

test('requires a handshake before applying edits or saving', async () => {
  const router = createRouter(() =>
    fail('The snapshot must not be read before the handshake.')
  );

  for (const request of [apply, save]) {
    const response = await router.handle(request);
    equal(response?.ok, false);
    equal(response?.error?.code, 'session-not-ready');
  }
});

test('routes a save result with the matching session and request ID', async () => {
  const result = { revision: snapshot.revision, status: snapshot.status };
  const router = createRouter(
    () => snapshot,
    undefined,
    undefined,
    async request => {
      deepEqual(request, save);
      return result;
    }
  );
  await router.handle(ready);
  deepEqual(await router.handle(save), {
    ...envelope,
    type: 'response',
    id: save.id,
    method: save.method,
    ok: true,
    result,
  });
});

test('passes a validated edit to the document session after the handshake', async () => {
  const result = { revision: snapshot.revision, changed: false };
  const router = createRouter(
    () => snapshot,
    async request => {
      deepEqual(request, apply);
      return result;
    }
  );
  await router.handle(ready);
  deepEqual(await router.handle(apply), {
    ...envelope,
    type: 'response',
    id: apply.id,
    method: apply.method,
    ok: true,
    result,
  });
});

test('accepts a repeated handshake and returns a fresh snapshot', async () => {
  let version = 1;
  const router = createRouter(() => ({
    ...snapshot,
    revision: { ...snapshot.revision, version },
  }));

  deepEqual((await router.handle(ready))?.result, {
    ...snapshot,
    revision: { ...snapshot.revision, version: 1 },
  });
  version = 2;
  deepEqual((await router.handle({ ...ready, id: 'ready-2' }))?.result, {
    ...snapshot,
    revision: { ...snapshot.revision, version: 2 },
  });
});

test('ignores requests after disposal', () => {
  const router = createRouter(() =>
    fail('A disposed router must not read the document.')
  );
  router.dispose();

  for (const request of [ready, readSnapshot, apply, save]) {
    equal(router.handle(request), undefined);
  }
});

test('disposes the document session and drops a pending response', async () => {
  type Result = {
    revision: DocumentSnapshot['revision'];
    changed: boolean;
  };
  let finish!: (result: Result) => void;
  const edit = new Promise<Result>(resolve => {
    finish = resolve;
  });
  let disposed = false;
  const router = createRouter(
    () => snapshot,
    () => edit,
    () => {
      disposed = true;
    }
  );
  await router.handle(ready);
  const response = router.handle(apply);
  router.dispose();
  finish({ revision: snapshot.revision, changed: false });
  equal(await response, undefined);
  equal(disposed, true);
});

test('resolves an image only for a ready active session', async () => {
  const requested: string[] = [];
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    async destination => {
      requested.push(destination);
      return { mime: 'image/png', base64: 'iVBORw0KGgo=' };
    }
  );
  equal((await router.handle(image))?.error?.code, 'INVALID_SESSION');
  await router.handle(ready);
  deepEqual((await router.handle(image))?.result, {
    mime: 'image/png',
    base64: 'iVBORw0KGgo=',
  });
  deepEqual(requested, ['cat.png']);
  equal(router.handle({ ...image, sessionId: 'stale-session' }), undefined);
  router.dispose();
  equal(router.handle(image), undefined);
});

test('drops an image response when its session is disposed while reading', async () => {
  let finish!: (value: { mime: 'image/png'; base64: string }) => void;
  const pending = new Promise<{ mime: 'image/png'; base64: string }>(
    resolve => {
      finish = resolve;
    }
  );
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    () => pending
  );
  await router.handle(ready);
  const response = router.handle(image);
  router.dispose();
  finish({ mime: 'image/png', base64: 'iVBORw0KGgo=' });
  equal(await response, undefined);
});

test('does not reveal host exception details from image resolution', async () => {
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    async () => {
      throw new Error('C:\\private\\secret.png');
    }
  );
  await router.handle(ready);
  deepEqual((await router.handle(image))?.error, {
    code: 'HOST_READ_FAILURE',
    message: 'The image could not be read.',
  });
});

test('link.open requires handshake, validates revision and session, and hides host errors', async () => {
  const received: Array<{ line: number; character: number }> = [];
  let currentVersion = snapshot.revision.version;
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => ({
        ...snapshot,
        revision: { ...snapshot.revision, version: currentVersion },
      }),
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async position => {
      received.push(position);
      return 'opened';
    }
  );
  const request = {
    ...envelope,
    type: 'request',
    id: 'link-1',
    method: 'link.open',
    params: {
      revision: snapshot.revision,
      position: { line: 0, character: 4 },
    },
  } as const;

  const before = await router.handle(request);
  if (before?.ok !== false) fail('expected invalid session before handshake');
  equal(before.error.code, 'INVALID_SESSION');

  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'other' }), undefined);

  const ok = await router.handle(request);
  if (ok?.ok !== true || ok.method !== 'link.open') fail('expected link.open');
  deepEqual(ok.result, { status: 'opened' });
  deepEqual(received, [{ line: 0, character: 4 }]);

  currentVersion++;
  const stale = await router.handle(request);
  if (stale?.ok !== true || stale.method !== 'link.open')
    fail('expected stale response');
  deepEqual(stale.result, { status: 'stale' });
  equal(received.length, 1);

  router.dispose();
  equal(router.handle(request), undefined);
});

test('completion.provide requires handshake, validates revision and session, drops disposed, and hides errors', async () => {
  const received: Array<{ line: number; character: number }> = [];
  let currentVersion = snapshot.revision.version;
  let resolvePending: ((value: { status: 'none' }) => void) | undefined;
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => ({
        ...snapshot,
        revision: { ...snapshot.revision, version: currentVersion },
      }),
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async position => {
      received.push(position);
      if (position.line === 9) {
        throw new Error('C:\\private\\secret-path');
      }
      if (position.line === 8) {
        return new Promise(resolve => {
          resolvePending = resolve;
        });
      }
      return {
        status: 'ok',
        from: { line: 0, character: 2 },
        to: position,
        truncated: false,
        items: [{ label: 'note', insertText: 'note', kind: 'note' }],
      };
    }
  );

  const request = {
    ...envelope,
    type: 'request',
    id: 'comp-1',
    method: 'completion.provide',
    params: {
      revision: snapshot.revision,
      position: { line: 0, character: 4 },
    },
  } as const;

  const early = await router.handle(request);
  if (early?.ok !== false) fail('expected INVALID_SESSION');
  equal(early.error.code, 'INVALID_SESSION');

  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'other' }), undefined);

  const ok = await router.handle(request);
  if (ok?.ok !== true || ok.method !== 'completion.provide')
    fail('expected completion.provide');
  equal(ok.result.status, 'ok');
  deepEqual(received, [{ line: 0, character: 4 }]);

  currentVersion++;
  const stale = await router.handle(request);
  if (stale?.ok !== true || stale.method !== 'completion.provide')
    fail('expected stale');
  deepEqual(stale.result, { status: 'stale' });
  equal(received.length, 1);

  const errored = await router.handle({
    ...request,
    id: 'comp-err',
    params: {
      revision: { ...snapshot.revision, version: currentVersion },
      position: { line: 9, character: 0 },
    },
  });
  if (errored?.ok !== true || errored.method !== 'completion.provide')
    fail('expected safe error status');
  deepEqual(errored.result, { status: 'error' });

  const inFlight = router.handle({
    ...request,
    id: 'comp-dispose',
    params: {
      revision: { ...snapshot.revision, version: currentVersion },
      position: { line: 8, character: 0 },
    },
  });
  router.dispose();
  resolvePending?.({ status: 'none' });
  equal(await inFlight, undefined);
  equal(router.handle(request), undefined);
});

test('hover.provide requires handshake, validates revision before and after async work, drops disposed, and hides errors', async () => {
  const received: Array<{ line: number; character: number }> = [];
  let currentVersion = snapshot.revision.version;
  let resolvePending: ((value: { status: 'none' }) => void) | undefined;
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => ({
        ...snapshot,
        revision: { ...snapshot.revision, version: currentVersion },
      }),
      reload: async () => snapshot,
      apply: () => fail('Unexpected edit'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async position => {
      received.push(position);
      if (position.line === 9) {
        throw new Error('C:\\private\\secret-path');
      }
      if (position.line === 8) {
        return new Promise(resolve => {
          resolvePending = resolve;
        });
      }
      if (position.line === 7) {
        // Simulate document advancing while async hover resolution is in flight.
        currentVersion++;
      }
      return {
        status: 'ok',
        kind: 'note',
        range: {
          start: { line: 0, character: 2 },
          end: { line: 0, character: 10 },
        },
        title: 'Target',
        content: 'Preview content',
        truncated: false,
      };
    }
  );

  const request = {
    ...envelope,
    type: 'request',
    id: 'hover-1',
    method: 'hover.provide',
    params: {
      revision: snapshot.revision,
      position: { line: 0, character: 4 },
    },
  } as const;

  const early = await router.handle(request);
  if (early?.ok !== false) fail('expected INVALID_SESSION');
  equal(early.error.code, 'INVALID_SESSION');

  await router.handle(ready);
  equal(router.handle({ ...request, sessionId: 'other' }), undefined);

  const ok = await router.handle(request);
  if (ok?.ok !== true || ok.method !== 'hover.provide')
    fail('expected hover.provide');
  equal(ok.result.status, 'ok');
  deepEqual(received, [{ line: 0, character: 4 }]);

  currentVersion++;
  const staleBefore = await router.handle(request);
  if (staleBefore?.ok !== true || staleBefore.method !== 'hover.provide')
    fail('expected stale before');
  deepEqual(staleBefore.result, { status: 'stale' });
  equal(received.length, 1);

  const staleAfter = await router.handle({
    ...request,
    id: 'hover-stale-after',
    params: {
      revision: { ...snapshot.revision, version: currentVersion },
      position: { line: 7, character: 0 },
    },
  });
  if (staleAfter?.ok !== true || staleAfter.method !== 'hover.provide')
    fail('expected stale after');
  deepEqual(staleAfter.result, { status: 'stale' });

  const errored = await router.handle({
    ...request,
    id: 'hover-err',
    params: {
      revision: { ...snapshot.revision, version: currentVersion },
      position: { line: 9, character: 0 },
    },
  });
  if (errored?.ok !== true || errored.method !== 'hover.provide')
    fail('expected safe error status');
  deepEqual(errored.result, { status: 'error' });

  const inFlight = router.handle({
    ...request,
    id: 'hover-dispose',
    params: {
      revision: { ...snapshot.revision, version: currentVersion },
      position: { line: 8, character: 0 },
    },
  });
  router.dispose();
  resolvePending?.({ status: 'none' });
  equal(await inFlight, undefined);
  equal(router.handle(request), undefined);
});

test('routes media.save after handshake and fails safely when unavailable or throwing', async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
  const request = {
    ...envelope,
    type: 'request',
    id: 'media-save-1',
    method: 'media.save',
    params: {
      fileName: 'clip.png',
      mimeType: 'image/png',
      data: bytes,
    },
  } as const;

  const received: unknown[] = [];
  const router = createRpcRouter(
    envelope.sessionId,
    {
      getSnapshot: () => snapshot,
      reload: async () => snapshot,
      apply: () => fail('Unexpected apply'),
      save: () => fail('Unexpected save'),
      dispose: () => {},
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async params => {
      received.push(params);
      if (params.fileName === 'throw.png') {
        throw new Error('C:\\secret\\disk-error');
      }
      return {
        ok: true,
        relativePath: 'attachments/clip.png',
        markdown: '![](attachments/clip.png)',
      };
    }
  );

  const early = await router.handle(request);
  if (early?.ok !== false) fail('expected INVALID_SESSION');
  equal(early.error.code, 'INVALID_SESSION');

  await router.handle(ready);
  const ok = await router.handle(request);
  if (ok?.ok !== true || ok.method !== 'media.save') {
    fail('expected media.save response');
  }
  deepEqual(ok.result, {
    ok: true,
    relativePath: 'attachments/clip.png',
    markdown: '![](attachments/clip.png)',
  });
  equal(received.length, 1);

  const thrown = await router.handle({
    ...request,
    id: 'media-save-err',
    params: { fileName: 'throw.png', data: bytes },
  });
  if (thrown?.ok !== true || thrown.method !== 'media.save') {
    fail('expected safe write-failed result');
  }
  equal(thrown.result.ok, false);
  if (!thrown.result.ok) {
    equal(thrown.result.code, 'write-failed');
  }

  const noHandlerRouter = createRpcRouter(envelope.sessionId, {
    getSnapshot: () => snapshot,
    reload: async () => snapshot,
    apply: () => fail('Unexpected apply'),
    save: () => fail('Unexpected save'),
    dispose: () => {},
  });
  await noHandlerRouter.handle(ready);
  const unavailable = await noHandlerRouter.handle(request);
  if (unavailable?.ok !== true || unavailable.method !== 'media.save') {
    fail('expected safe write-failed when handler omitted');
  }
  equal(unavailable.result.ok, false);
  if (!unavailable.result.ok) {
    equal(unavailable.result.code, 'write-failed');
  }
});
