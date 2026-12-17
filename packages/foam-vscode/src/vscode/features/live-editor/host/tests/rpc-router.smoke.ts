import { deepEqual, equal, fail } from 'node:assert/strict';
import { test } from 'node:test';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../../shared/protocol';
import type { DocumentSnapshot, RpcRequest } from '../../shared/protocol';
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
