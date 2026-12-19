import { deepEqual, equal, ok, rejects, throws } from 'node:assert/strict';
import { test } from 'node:test';
import {
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import { runScopeHandlers } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { PROTOCOL_VERSION, RPC_CHANNEL } from '../../shared/protocol';
import type {
  DocumentPatch,
  DocumentSnapshot,
  DocumentStatus,
  HostEvent,
  RpcRequest,
  TextChange,
} from '../../shared/protocol';
import { isHostToWebviewMessage } from '../../shared/protocol-validation';
import { applyOffsetChanges, toOffsetChanges } from '../../shared/text-changes';
import {
  createEditorHistory,
  createWebviewSync,
  isLocalChange,
  remoteTransaction,
} from '../../webview/document-sync';
import type { Draft, SyncStatus } from '../../webview/document-sync';
import { editorKeymap } from '../../webview/editor';
import { createDocumentSync } from '../document-sync';
import type { ApplyRequest } from '../document-sync';
import { createRpcRouter } from '../rpc-router';

const uri = 'file:///workspace/note.md';
const sessionId = 'session-1';
const clean: DocumentStatus = { dirty: false, eol: 'LF' };

const revision = (version: number, documentId = 'document-1') => ({
  documentId,
  version,
});

function edit(
  line: number,
  character: number,
  endLine: number,
  endCharacter: number,
  text: string
): TextChange {
  return {
    range: {
      start: { line, character },
      end: { line: endLine, character: endCharacter },
    },
    text,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function request(
  changes: TextChange[],
  base = revision(1),
  id = 'request-1'
): ApplyRequest {
  return {
    channel: RPC_CHANNEL,
    protocol: PROTOCOL_VERSION,
    sessionId,
    id,
    type: 'request',
    method: 'document.apply',
    params: { base, changes },
  };
}

function saveRequest(
  base = revision(1)
): Extract<RpcRequest, { method: 'document.save' }> {
  return {
    ...request([], base, 'save-1'),
    method: 'document.save',
    params: { base },
  };
}

function hostFixture(text = 'abc', status = clean, documentId = 'document-1') {
  const doc = { text, status, version: 1 };
  const events: HostEvent[] = [];
  const applied: (readonly TextChange[])[] = [];
  let saves = 0;
  const persist = async () => {
    doc.status = { ...doc.status, dirty: false };
    return true;
  };
  let performSave = persist;
  let perform = async (changes: readonly TextChange[]) => {
    const offsets = toOffsetChanges(doc.text, changes);
    ok(offsets);
    observe(
      applyOffsetChanges(doc.text, offsets),
      offsets.reverse().map(({ from, to, insert }) => ({
        rangeOffset: from,
        rangeLength: to - from,
        text: insert,
      }))
    );
    return true;
  };
  const sync = createDocumentSync(
    documentId,
    uri,
    () => ({ ...doc }),
    changes => {
      applied.push(changes);
      return perform(changes);
    },
    () => {
      saves++;
      return performSave();
    }
  );
  const session = sync.connect(sessionId, event => {
    const message = {
      ...event,
      channel: RPC_CHANNEL,
      protocol: PROTOCOL_VERSION,
      sessionId,
      type: 'event',
    } as const;
    ok(isHostToWebviewMessage(message));
    events.push(message);
  });

  function observe(
    next: string,
    changes: Parameters<typeof sync.observe>[0],
    version = doc.version + 1,
    nextStatus = { ...doc.status, dirty: true }
  ): void {
    Object.assign(doc, { text: next, version, status: nextStatus });
    sync.observe(changes);
  }

  function patches(): DocumentPatch[] {
    return events.flatMap(event =>
      event.event === 'document.changed' ? [event.payload] : []
    );
  }

  return {
    applied,
    doc,
    events,
    observe,
    patches,
    session,
    sync,
    persist,
    get saves() {
      return saves;
    },
    applyWith(callback: typeof perform): void {
      perform = callback;
    },
    saveWith(callback: typeof performSave): void {
      performSave = callback;
    },
  };
}

test('applies insert, delete, multiline replacement, and UTF-16 ranges on CRLF', async () => {
  const host = hostFixture('🙂 Việt\r\nxóa\r\nabc', { ...clean, eol: 'CRLF' });
  const edits = [
    edit(0, 2, 0, 2, '!'),
    edit(1, 0, 1, 3, ''),
    edit(2, 1, 2, 3, 'đ\nế'),
  ];
  deepEqual(await host.session.apply(request(edits)), {
    revision: revision(2),
    changed: true,
  });
  equal(host.doc.text, '🙂! Việt\r\n\r\nađ\r\nế');
  equal(host.applied[0][2].text, 'đ\r\nế');
  equal(host.session.getSnapshot().text, '🙂! Việt\n\nađ\nế');
  deepEqual(host.patches()[0].changes, edits);
  deepEqual(host.patches()[0].origin, {
    kind: 'editor',
    sessionId,
    requestId: 'request-1',
  });
});

test('replays shifted multi-cursor ranges in event order on the raw mirror', () => {
  const host = hostFixture('😀x\r\nViệt', { ...clean, eol: 'CRLF' });
  host.observe(
    '😀abcx\r\nViệt!',
    [
      { rangeOffset: 2, rangeLength: 0, text: 'abc' },
      { rangeOffset: 12, rangeLength: 0, text: '!' },
    ],
    9
  );
  deepEqual(host.patches()[0], {
    base: revision(1),
    next: revision(9),
    changes: [edit(0, 2, 0, 2, 'abc'), edit(1, 4, 1, 4, '!')],
    origin: { kind: 'external' },
    status: { eol: 'CRLF', dirty: true },
  });
});

test('uses a verified contiguous replacement for overlapping sequential changes', () => {
  const host = hostFixture('abc');
  host.observe('aZQc', [
    { rangeOffset: 1, rangeLength: 1, text: 'XY' },
    { rangeOffset: 1, rangeLength: 2, text: 'ZQ' },
  ]);
  deepEqual(host.patches()[0].changes, [edit(0, 1, 0, 2, 'ZQ')]);
});

test('halts when a change event cannot reconstruct the document', async () => {
  const host = hostFixture();
  host.observe('unrelated', [{ rangeOffset: 1, rangeLength: 0, text: '!' }]);
  equal(host.patches().length, 0);
  equal(host.events[0].event, 'document.status');
  throws(host.session.getSnapshot, { code: 'sync-conflict' });
  await rejects(host.session.apply(request([], revision(2))), {
    code: 'sync-conflict',
  });
  deepEqual(await host.session.reload(), {
    uri,
    revision: revision(2),
    text: 'unrelated',
    status: { ...clean, dirty: true },
  });
  equal(
    (await host.session.apply(request([edit(0, 9, 0, 9, '!')], revision(2))))
      .changed,
    true
  );
});

test('reports dirty-state, EOL-only version jumps, and save without changing LF text', () => {
  const host = hostFixture('a\nb');
  host.observe('a\nb', [], 1, { ...clean, dirty: true });
  host.observe('a\r\nb', [], 4, { eol: 'CRLF', dirty: true });
  host.observe('a\r\nb', [], 4, { eol: 'CRLF', dirty: false });
  deepEqual(
    host.events.map(event => event.event),
    [
      'document.status',
      'document.changed',
      'document.status',
      'document.status',
    ]
  );
  deepEqual(host.patches()[0].changes, []);
  deepEqual(host.patches()[0].next, revision(4));
  deepEqual(host.session.getSnapshot().status, { eol: 'CRLF', dirty: false });
});

test('attributes an event before applyEdit resolves and revalidates the queued base', async () => {
  const host = hostFixture();
  const applying = deferred<void>();
  const finish = deferred<boolean>();
  host.applyWith(() => {
    host.observe('abc!', [{ rangeOffset: 3, rangeLength: 0, text: '!' }], 5);
    applying.resolve();
    return finish.promise;
  });
  const first = host.session.apply(request([edit(0, 3, 0, 3, '!')]));
  const queued = host.session.apply(request([edit(0, 0, 0, 0, '?')]));
  await applying.promise;
  deepEqual(host.patches()[0].origin, {
    kind: 'editor',
    sessionId,
    requestId: 'request-1',
  });
  equal(host.applied.length, 1);
  finish.resolve(true);
  deepEqual(await first, { revision: revision(5), changed: true });
  await rejects(queued, { code: 'stale-revision' });
  equal(host.applied.length, 1);
});

test('reads the recovery snapshot after an already accepted mutation finishes', async () => {
  const host = hostFixture();
  const router = createRpcRouter(sessionId, host.session);
  await router.handle({ ...request([]), method: 'session.ready', params: {} });
  const applying = deferred<void>();
  const finish = deferred<void>();
  host.applyWith(async () => {
    applying.resolve();
    await finish.promise;
    host.observe('abc!', [{ rangeOffset: 3, rangeLength: 0, text: '!' }]);
    return true;
  });
  const mutation = router.handle(request([edit(0, 3, 0, 3, '!')]));
  await applying.promise;
  const recovery = router.handle({
    ...request([], revision(1), 'snapshot-1'),
    method: 'document.snapshot',
    params: {},
  });
  finish.resolve();
  equal((await mutation)?.ok, true);
  deepEqual((await recovery)?.result, {
    uri,
    revision: revision(2),
    text: 'abc!',
    status: { ...clean, dirty: true },
  });
});

test('treats intervening external content as external even if later text matches', async () => {
  const host = hostFixture();
  host.applyWith(async () => {
    host.observe('Xabc', [{ rangeOffset: 0, rangeLength: 0, text: 'X' }]);
    host.observe('abc!', [{ rangeOffset: 0, rangeLength: 4, text: 'abc!' }]);
    return true;
  });
  await rejects(host.session.apply(request([edit(0, 3, 0, 3, '!')])), {
    code: 'sync-conflict',
  });
  deepEqual(
    host.patches().map(patch => patch.origin),
    [{ kind: 'external' }, { kind: 'external' }]
  );
});

test('rejects stale, out-of-bounds, wrong-session, and wrong-document edits', async () => {
  const host = hostFixture();
  await rejects(host.session.apply(request([], revision(0))), {
    code: 'stale-revision',
  });
  await rejects(host.session.apply(request([], revision(1, 'other'))), {
    code: 'stale-revision',
  });
  for (const invalid of [edit(0, 4, 0, 4, 'x'), edit(1, 0, 1, 0, 'x')]) {
    await rejects(host.session.apply(request([invalid])), {
      code: 'invalid-range',
    });
  }
  await rejects(
    host.session.apply({ ...request([]), sessionId: 'other-session' }),
    { code: 'invalid-session' }
  );
  const otherDocument = hostFixture('other', clean, 'other');
  await rejects(otherDocument.session.apply(request([])), {
    code: 'stale-revision',
  });
  equal(host.applied.length, 0);
  equal(otherDocument.applied.length, 0);
});

test('reports no-op, false, and exception without retrying or leaking attribution', async () => {
  const host = hostFixture();
  deepEqual(await host.session.apply(request([edit(0, 0, 0, 3, 'abc')])), {
    revision: revision(1),
    changed: false,
  });
  equal(host.applied.length, 0);
  const append = request([edit(0, 3, 0, 3, '!')]);
  host.applyWith(async () => false);
  await rejects(host.session.apply(append), { code: 'apply-failed' });
  host.applyWith(async () => {
    throw new Error('WorkspaceEdit failed');
  });
  await rejects(host.session.apply(append), { code: 'apply-failed' });
  host.observe('abc!', [{ rangeOffset: 3, rangeLength: 0, text: '!' }]);
  deepEqual(host.patches()[0].origin, { kind: 'external' });
  equal(host.applied.length, 2);
});

test('keeps a single queue for two sessions and drops a disposed queued mutation', async () => {
  const host = hostFixture();
  const otherEvents: string[] = [];
  const other = host.sync.connect('other', event =>
    otherEvents.push(event.event)
  );
  const applying = deferred<void>();
  const finish = deferred<boolean>();
  host.applyWith(async () => {
    applying.resolve();
    await finish.promise;
    host.observe('abc!', [{ rangeOffset: 3, rangeLength: 0, text: '!' }]);
    return true;
  });
  const first = host.session.apply(request([edit(0, 3, 0, 3, '!')]));
  await applying.promise;
  const queued = other.apply({
    ...request([edit(0, 0, 0, 0, '?')]),
    sessionId: 'other',
  });
  other.dispose();
  finish.resolve(true);
  await first;
  await rejects(queued, { code: 'invalid-session' });
  equal(host.applied.length, 1);
  deepEqual(otherEvents, []);
});

test('validates the save base when it reaches the shared document queue', async () => {
  const host = hostFixture();
  const finish = deferred<void>();
  host.applyWith(async () => {
    await finish.promise;
    host.observe('abc!', [{ rangeOffset: 3, rangeLength: 0, text: '!' }]);
    return true;
  });
  const applying = host.session.apply(request([edit(0, 3, 0, 3, '!')]));
  const stale = host.session.save(saveRequest());
  const current = host.session.save(saveRequest(revision(2)));
  equal(host.saves, 0);
  finish.resolve();
  await applying;
  await rejects(stale, { code: 'stale-revision' });
  deepEqual(await current, { revision: revision(2), status: clean });
  equal(host.saves, 1);
  deepEqual(host.events.at(-1)?.payload, {
    revision: revision(2),
    status: clean,
  });
  await rejects(host.session.save(saveRequest(revision(2, 'different'))), {
    code: 'stale-revision',
  });
  await rejects(
    host.session.save({ ...saveRequest(revision(2)), sessionId: 'other' }),
    { code: 'invalid-session' }
  );
  equal(host.saves, 1);
});

test('keeps the queue usable when TextDocument.save returns false or throws', async () => {
  const host = hostFixture('abc', { ...clean, dirty: true });
  host.saveWith(async () => false);
  await rejects(host.session.save(saveRequest()), { code: 'save-failed' });
  equal(host.session.getSnapshot().status.dirty, true);
  host.saveWith(async () => {
    throw new Error('save failed');
  });
  await rejects(host.session.save(saveRequest()), { code: 'save-failed' });
  equal(host.session.getSnapshot().status.dirty, true);
  host.saveWith(host.persist);
  deepEqual(await host.session.save(saveRequest()), {
    revision: revision(1),
    status: clean,
  });
  equal(host.saves, 3);
});

for (const observed of [true, false]) {
  test(`returns the save participant's actual revision when its changes are ${
    observed ? 'observed' : 'read after save'
  }`, async () => {
    const host = hostFixture('abc', { ...clean, dirty: true });
    host.saveWith(async () => {
      if (observed) {
        host.observe('abc\n', [{ rangeOffset: 3, rangeLength: 0, text: '\n' }]);
      } else {
        Object.assign(host.doc, { text: 'abc\n', version: 2 });
      }
      return host.persist();
    });
    deepEqual(await host.session.save(saveRequest()), {
      revision: revision(2),
      status: clean,
    });
    deepEqual(host.patches(), [
      {
        base: revision(1),
        next: revision(2),
        origin: { kind: 'external' },
        changes: [edit(0, 3, 0, 3, '\n')],
        status: observed ? { ...clean, dirty: true } : clean,
      },
    ]);
    deepEqual(host.events.at(-1)?.payload, {
      revision: revision(2),
      status: clean,
    });
    equal(host.session.getSnapshot().text, 'abc\n');
  });
}

const snapshot: DocumentSnapshot = {
  status: clean,
  revision: revision(1),
  uri,
  text: '😀 Việt\nline',
};

function webviewFixture(restored?: Draft, initialize = true) {
  type Options = Parameters<typeof createWebviewSync>[0];
  type Result = Awaited<ReturnType<Options['apply']>>;
  const requests: {
    id: string;
    params: ApplyRequest['params'];
    result: ReturnType<typeof deferred<Result>>;
  }[] = [];
  const snapshots: ReturnType<typeof deferred<DocumentSnapshot>>[] = [];
  const saves: {
    base: DocumentSnapshot['revision'];
    result: ReturnType<typeof deferred<Awaited<ReturnType<Options['save']>>>>;
  }[] = [];
  const saveStarted = deferred<void>();
  const transactions: Transaction[] = [];
  const editing = new Compartment();
  const history = createEditorHistory();
  let editor = EditorState.create({
    doc: '',
    extensions: [history.extension, editing.of(EditorState.readOnly.of(true))],
  });
  let draft = restored;
  let status: SyncStatus = 'Loading';
  let detail: string | undefined;
  let echoTimeout: (() => void) | undefined;
  let nextRequestId = 0;
  const sync = createWebviewSync({
    sessionId,
    createRequestId: () => `request-${++nextRequestId}`,
    apply(id, params) {
      const result = deferred<Result>();
      requests.push({ id, params, result });
      return result.promise;
    },
    snapshot() {
      const result = deferred<DocumentSnapshot>();
      snapshots.push(result);
      return result.promise;
    },
    save(base) {
      const result = deferred<Awaited<ReturnType<Options['save']>>>();
      saves.push({ base, result });
      saveStarted.resolve();
      return result.promise;
    },
    getDoc: () => editor.doc,
    dispatchRemote: changes => dispatch(remoteTransaction(changes)),
    resetHistory: () => history.reset(dispatch),
    setStatus: (next, message) => {
      status = next;
      detail = message;
      editor = editor.update({
        effects: editing.reconfigure(EditorState.readOnly.of(!sync.canEdit)),
      }).state;
    },
    saveDraft: next => {
      draft = next;
    },
    scheduleEchoTimeout(callback) {
      echoTimeout = callback;
      return () => {
        echoTimeout = undefined;
      };
    },
  });
  function dispatch(spec: TransactionSpec): void {
    const transaction = editor.update(spec);
    editor = transaction.state;
    transactions.push(transaction);
    if (isLocalChange(transaction)) {
      sync.localChange(transaction.changes, transaction.newDoc);
    }
  }
  function echo(
    index: number,
    version: number,
    originSessionId = sessionId
  ): void {
    const { id, params } = requests[index];
    sync.receivePatch({
      base: params.base,
      next: revision(version),
      changes: params.changes,
      origin: { kind: 'editor', sessionId: originSessionId, requestId: id },
      status: { ...clean, dirty: true },
    });
  }
  async function acknowledge(index: number, version: number): Promise<void> {
    const { result } = requests[index];
    echo(index, version);
    result.resolve({ revision: revision(version), changed: true });
    await result.promise;
  }
  if (initialize) {
    sync.initialize(snapshot, restored);
  }
  return {
    sync,
    dispatch,
    echo,
    acknowledge,
    requests,
    snapshots,
    saves,
    saveStarted: saveStarted.promise,
    transactions,
    undo: () => undo({ state: editor, dispatch }),
    redo: () => redo({ state: editor, dispatch }),
    get undoDepth() {
      return undoDepth(editor);
    },
    get redoDepth() {
      return redoDepth(editor);
    },
    get text() {
      return editor.doc.toString();
    },
    get draft() {
      return draft;
    },
    get status() {
      return status;
    },
    get echoTimeout() {
      return echoTimeout;
    },
    get detail() {
      return detail;
    },
    expireEcho() {
      ok(echoTimeout);
      echoTimeout();
    },
  };
}

for (const ackFirst of [true, false]) {
  test(`composes pending keystrokes with ${
    ackFirst ? 'ACK before echo' : 'echo before ACK'
  }`, async () => {
    const webview = webviewFixture();
    webview.dispatch({ changes: { from: 2, insert: '!' } });
    webview.dispatch({ changes: { from: 9, to: 13, insert: 'cũ\nmới' } });
    webview.dispatch({ changes: { from: 12, insert: '🙂' } });
    const expected = '😀! Việt\ncũ\n🙂mới';
    equal(webview.text, expected);
    equal(webview.draft?.text, expected);
    equal(webview.requests.length, 1);
    deepEqual(webview.requests[0].params.changes, [edit(0, 2, 0, 2, '!')]);

    const ack = webview.requests[0].result;
    if (ackFirst) {
      ack.resolve({ revision: revision(4), changed: true });
      await ack.promise;
      equal(webview.requests.length, 1);
      webview.echo(0, 4);
    } else {
      webview.echo(0, 4);
      equal(webview.requests.length, 1);
      ack.resolve({ revision: revision(4), changed: true });
      await ack.promise;
    }

    equal(webview.requests.length, 2);
    deepEqual(
      webview.requests.map(({ id }) => id),
      ['request-1', 'request-2']
    );
    deepEqual(webview.requests[1].params, {
      base: revision(4),
      changes: [edit(1, 0, 1, 4, 'cũ\n🙂mới')],
    });
    webview.echo(1, 7);
    const second = webview.requests[1].result;
    second.resolve({ revision: revision(7), changed: true });
    await second.promise;
    equal(webview.status, 'Synced');
    equal(webview.text, expected);
    equal(webview.transactions.length, 4);
    equal(webview.draft, undefined);
    equal(webview.requests.length, 2);
  });
}

test('applies remote changes without history or an outgoing mutation', () => {
  const webview = webviewFixture();
  webview.sync.receivePatch({
    base: revision(1),
    next: revision(5),
    origin: {
      kind: 'editor',
      sessionId: 'other-session',
      requestId: 'other-edit',
    },
    changes: [edit(0, 2, 1, 0, '\nTừ\n')],
    status: { ...clean, dirty: true },
  });
  webview.sync.receiveStatus(revision(5), { ...clean, dirty: true });
  equal(webview.text, '😀\nTừ\nline');
  equal(webview.status, 'Synced');
  equal(webview.requests.length, 0);
  equal(webview.undoDepth, 0);
  equal(
    webview.transactions.at(-1)?.annotation(Transaction.addToHistory),
    false
  );
});

test('preserves pending text when another session edits during a local mutation', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 2, insert: '!' } });
  webview.dispatch({ changes: { from: 3, insert: '?' } });
  const draft = webview.draft;
  webview.echo(0, 2, 'other-session');
  const ack = webview.requests[0].result;
  ack.resolve({ revision: revision(2), changed: true });
  await ack.promise;
  equal(webview.status, 'Conflict');
  equal(webview.text, draft?.text);
  deepEqual(webview.draft, draft);
  equal(webview.requests.length, 1);
});

test('rejects a same-session echo with the wrong request or ACK revision', async () => {
  const wrongOrigin = webviewFixture();
  wrongOrigin.dispatch({ changes: { from: 2, insert: '!' } });
  wrongOrigin.sync.receivePatch({
    base: revision(1),
    next: revision(2),
    changes: wrongOrigin.requests[0].params.changes,
    origin: { kind: 'editor', sessionId, requestId: 'another-request' },
    status: clean,
  });
  equal(wrongOrigin.status, 'Conflict');

  const wrongRevision = webviewFixture();
  wrongRevision.dispatch({ changes: { from: 2, insert: '!' } });
  wrongRevision.echo(0, 2);
  const ack = wrongRevision.requests[0].result;
  ack.resolve({ revision: revision(3), changed: true });
  await ack.promise;
  equal(wrongRevision.status, 'Conflict');
  equal(wrongRevision.text, wrongRevision.draft?.text);
});

test('retains the draft after an RPC timeout or missing echo without retrying', async () => {
  for (const missingEcho of [false, true]) {
    const webview = webviewFixture();
    webview.dispatch({ changes: { from: 0, insert: 'draft ' } });
    const result = webview.requests[0].result;
    if (missingEcho) {
      result.resolve({ revision: revision(2), changed: true });
      await result.promise;
      webview.expireEcho();
    } else {
      result.reject(new Error('RPC request timed out'));
      await rejects(result.promise);
    }
    equal(webview.status, 'Error');
    equal(webview.requests.length, 1);
    deepEqual(webview.draft, { uri, text: `draft ${snapshot.text}` });
  }
});

test('holds restored drafts in conflict and clears a draft already confirmed by the host', () => {
  const restored = { uri, text: 'bản nháp' };
  const webview = webviewFixture(restored, false);
  equal(webview.status, 'Loading');
  webview.sync.initialize(snapshot, restored);
  equal(webview.draft?.text, restored.text);
  equal(webview.requests.length, 0);
  equal(webview.text, restored.text);
  equal(webview.status, 'Conflict');

  const matching = webviewFixture({ uri, text: snapshot.text });
  equal(matching.draft, undefined);
  equal(matching.status, 'Synced');
  equal(matching.requests.length, 0);
});

test('confirms a no-op ACK without an echo', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, to: 2, insert: '😀' } });
  const { result } = webview.requests[0];
  result.resolve({ revision: revision(1), changed: false });
  await result.promise;
  equal(webview.status, 'Synced');
  equal(webview.draft, undefined);
});

test('fails closed on a status revision advance without a verified patch', () => {
  const webview = webviewFixture();
  webview.sync.receiveStatus(revision(8), clean);
  equal(webview.status, 'Conflict');
  equal(webview.text, snapshot.text);
  equal(webview.requests.length, 0);
});

test('disposes with a request in flight and preserves the latest pending draft', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 2, insert: '!' } });
  webview.dispatch({ changes: { from: 3, insert: '?' } });
  webview.sync.dispose();
  webview.echo(0, 2);
  const { result } = webview.requests[0];
  result.resolve({ revision: revision(2), changed: true });
  await result.promise;
  equal(webview.requests.length, 1);
  equal(webview.draft?.text, '😀!? Việt\nline');
});

test('synchronizes undo and redo as edits while earlier mutations are in flight', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, insert: '!' } });
  equal(webview.undo(), true);
  equal(webview.text, snapshot.text);
  equal(webview.requests.length, 1);
  await webview.acknowledge(0, 2);
  deepEqual(webview.requests[1].params.changes, [edit(0, 0, 0, 1, '')]);
  equal(webview.redo(), true);
  equal(webview.text, `!${snapshot.text}`);
  equal(webview.requests.length, 2);
  await webview.acknowledge(1, 3);
  deepEqual(webview.requests[2].params.changes, [edit(0, 0, 0, 0, '!')]);
  await webview.acknowledge(2, 4);
  equal(webview.status, 'Synced');
  equal(webview.draft, undefined);
});

test('consumes undo, both redo shortcuts, and save before they bubble to VS Code', () => {
  let saves = 0;
  let dispatches = 0;
  const editing = new Compartment();
  let state = EditorState.create({
    extensions: [
      createEditorHistory().extension,
      editing.of(EditorState.readOnly.of(false)),
      editorKeymap(async () => {
        saves++;
      }),
    ],
  });
  // CodeMirror's keymap and history commands only need state and dispatch.
  const view = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction) {
      dispatches++;
      state = transaction.state;
    },
  } as EditorView;
  function press(key: string, shiftKey = false, mod = true) {
    const mac = process.platform === 'darwin';
    const event = Object.assign(new Event('keydown', { bubbles: true }), {
      key: shiftKey ? key.toUpperCase() : key,
      keyCode: key.toUpperCase().charCodeAt(0),
      ctrlKey: mod && !mac,
      metaKey: mod && mac,
      altKey: false,
      shiftKey,
    });
    const handled = runScopeHandlers(
      view,
      event as Parameters<typeof runScopeHandlers>[1],
      'editor'
    );
    return { handled, stopped: event.cancelBubble };
  }

  const consumed = { handled: true, stopped: true };
  for (const [key, shift] of [
    ['z', false],
    ['y', false],
    ['z', true],
  ] as const) {
    deepEqual(press(key, shift), consumed);
  }
  equal(dispatches, 0);
  deepEqual(press('s'), consumed);
  equal(saves, 1);
  deepEqual(press('a', false, false), { handled: false, stopped: false });

  for (const insert of ['a', 'b']) {
    state = state.update({
      changes: { from: state.doc.length, insert },
      annotations: isolateHistory.of('full'),
    }).state;
  }
  deepEqual(press('z'), consumed);
  equal(state.doc.toString(), 'a');
  deepEqual(press('y'), consumed);
  equal(state.doc.toString(), 'ab');
  deepEqual(press('z'), consumed);
  deepEqual(press('z', true), consumed);
  equal(state.doc.toString(), 'ab');
  equal(dispatches, 4);

  deepEqual(press('z'), consumed);
  equal(undoDepth(state), 1);
  equal(redoDepth(state), 1);
  state = state.update({
    effects: editing.reconfigure(EditorState.readOnly.of(true)),
  }).state;
  for (const [key, shift] of [
    ['z', false],
    ['y', false],
    ['z', true],
  ] as const) {
    deepEqual(press(key, shift), consumed);
  }
  equal(state.doc.toString(), 'a');
  equal(dispatches, 5);
});

test('keeps history for local edits across a remote change', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, insert: '!' } });
  await webview.acknowledge(0, 2);
  webview.sync.receivePatch({
    base: revision(2),
    next: revision(3),
    origin: { kind: 'external' },
    changes: [edit(1, 4, 1, 4, '?')],
    status: { ...clean, dirty: true },
  });
  equal(webview.undoDepth, 1);
  equal(webview.undo(), true);
  equal(webview.text, `${snapshot.text}?`);
  deepEqual(webview.requests[1].params.changes, [edit(0, 0, 0, 1, '')]);
});

test('locks undo and redo during recovery and resets both stacks on success', async () => {
  const webview = webviewFixture();
  for (const insert of ['a', 'b']) {
    webview.dispatch({
      changes: { from: 0, insert },
      annotations: isolateHistory.of('full'),
    });
  }
  equal(webview.undo(), true);
  equal(webview.undoDepth, 1);
  equal(webview.redoDepth, 1);
  webview.sync.receiveStatus(revision(2), clean);
  const draft = webview.draft;
  equal(webview.undo(), false);
  equal(webview.redo(), false);
  const recovery = webview.sync.recover();
  equal(webview.status, 'Recovering');
  equal(webview.undo(), false);
  equal(webview.redo(), false);
  deepEqual(webview.draft, draft);
  webview.snapshots[0].resolve({
    ...snapshot,
    revision: revision(2),
    text: 'Host text',
  });
  await recovery;
  equal(webview.text, 'Host text');
  equal(webview.undoDepth, 0);
  equal(webview.redoDepth, 0);
  equal(webview.draft, undefined);
  equal(webview.status, 'Synced');
  equal(webview.requests.length, 1);
  equal(
    webview.transactions.at(-3)?.annotation(Transaction.addToHistory),
    false
  );
});

test('rejects a restored draft that belongs to another URI', () => {
  const draft = { uri: 'file:///other.md', text: 'other draft' };
  const webview = webviewFixture(draft);
  equal(webview.text, snapshot.text);
  deepEqual(webview.draft, draft);
  equal(webview.status, 'Synced');
  equal(webview.requests.length, 0);
});

for (const code of ['sync-conflict', 'rpc-timeout', 'sync-error']) {
  test(`offers the stored draft for copying after handshake ${code}`, () => {
    const draft = { uri, text: 'Unsaved draft' };
    const webview = webviewFixture(draft, false);
    webview.sync.failHandshake({ code }, draft);
    equal(webview.status, code === 'sync-conflict' ? 'Conflict' : 'Error');
    equal(webview.sync.canEdit, false);
    equal(webview.sync.canRecover, true);
    deepEqual(webview.sync.draftForCopy, draft);
    deepEqual(webview.draft, draft);
    equal(webview.text, '');
    equal(webview.requests.length, 0);
  });
}

test('keeps a handshake draft through reload timeout and discards it after verified reload', async () => {
  const draft = { uri, text: 'Unsaved draft' };
  const webview = webviewFixture(draft, false);
  webview.sync.failHandshake({ code: 'rpc-timeout' }, draft);
  let recovery = webview.sync.recover();
  deepEqual(webview.draft, draft);
  webview.snapshots[0].reject(new Error('snapshot timed out'));
  await recovery;
  deepEqual(webview.sync.draftForCopy, draft);
  deepEqual(webview.draft, draft);
  equal(webview.sync.canEdit, false);

  recovery = webview.sync.recover();
  webview.sync.initialize({ ...snapshot, text: 'Late handshake' }, draft);
  equal(webview.status, 'Recovering');
  deepEqual(webview.draft, draft);
  webview.snapshots[1].resolve(snapshot);
  await recovery;
  equal(webview.text, snapshot.text);
  equal(webview.draft, undefined);
  equal(webview.sync.canEdit, true);
  equal(webview.requests.length, 0);
});

test('keeps a copyable handshake draft out of a different document', async () => {
  const draft = { uri: 'file:///other.md', text: 'Other draft' };
  const webview = webviewFixture(draft, false);
  webview.sync.failHandshake({ code: 'sync-conflict' }, draft);
  const recovery = webview.sync.recover();
  webview.snapshots[0].resolve(snapshot);
  await recovery;
  equal(webview.text, '');
  deepEqual(webview.sync.draftForCopy, draft);
  deepEqual(webview.draft, draft);
  equal(webview.sync.canEdit, false);
  equal(webview.requests.length, 0);
});

test('keeps the latest same-revision status over a dirty recovery snapshot and saves cleanly', async () => {
  const webview = webviewFixture({ uri, text: 'Unsaved draft' });
  const recovery = webview.sync.recover();
  const current = revision(3);
  const dirty = { ...clean, dirty: true };
  webview.snapshots[0].resolve({
    ...snapshot,
    revision: current,
    status: dirty,
  });
  webview.sync.receiveStatus(current, dirty);
  webview.sync.receiveStatus(current, clean);
  webview.sync.receiveStatus(revision(2), { dirty: true, eol: 'CRLF' });
  await recovery;
  equal(webview.status, 'Synced');
  equal(webview.draft, undefined);

  const saving = webview.sync.save();
  deepEqual(webview.saves[0].base, current);
  webview.saves[0].result.resolve({ revision: current, status: clean });
  await saving;
  equal(webview.status, 'Saved');
});

test('ignores status older than a patch applied during recovery', async () => {
  const webview = webviewFixture({ uri, text: 'Unsaved draft' });
  const recovery = webview.sync.recover();
  const current = revision(3);
  webview.sync.receivePatch({
    base: revision(1),
    next: current,
    origin: { kind: 'external' },
    changes: [],
    status: clean,
  });
  webview.sync.receiveStatus(revision(2), { dirty: true, eol: 'CRLF' });
  webview.snapshots[0].resolve(snapshot);
  await recovery;
  const saving = webview.sync.save();
  webview.saves[0].result.resolve({ revision: current, status: clean });
  await saving;
  equal(webview.status, 'Saved');
});

test('ignores a save callback from before recovery', async () => {
  const webview = webviewFixture();
  const oldSave = webview.sync.save();
  webview.sync.receiveStatus(revision(2), clean);
  const recovery = webview.sync.recover();
  webview.snapshots[0].resolve({ ...snapshot, revision: revision(2) });
  await recovery;

  const saving = webview.sync.save();
  webview.saves[0].result.reject(new Error('The old save failed'));
  await oldSave;
  equal(webview.status, 'Saving');
  equal(webview.draft, undefined);
  webview.saves[1].result.resolve({ revision: revision(2), status: clean });
  await saving;
  equal(webview.status, 'Saved');
});

test('keeps the draft after failed, mismatched, and stale recovery snapshots', async () => {
  const webview = webviewFixture({ uri, text: 'Unsaved draft' });
  const draft = webview.draft;
  let recovery = webview.sync.recover();
  webview.snapshots[0].reject(new Error('snapshot timed out'));
  await recovery;
  equal(webview.status, 'Conflict');
  deepEqual(webview.draft, draft);
  for (const candidate of [
    { ...snapshot, uri: 'file:///other.md' },
    { ...snapshot, revision: revision(1, 'other') },
    snapshot,
  ]) {
    recovery = webview.sync.recover();
    webview.sync.receiveStatus(revision(3), clean);
    webview.snapshots.at(-1)?.resolve(candidate);
    await recovery;
    equal(webview.status, 'Conflict');
    equal(webview.text, draft?.text);
    deepEqual(webview.draft, draft);
  }
});

test('replays a newer host patch during recovery and ignores the old ACK', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, insert: '!' } });
  webview.echo(0, 2, 'other-session');
  const recovery = webview.sync.recover();
  webview.sync.receivePatch({
    base: revision(2),
    next: revision(3),
    origin: { kind: 'external' },
    changes: [edit(1, 4, 1, 4, '?')],
    status: { ...clean, dirty: true },
  });
  webview.sync.receiveStatus(revision(3), clean);
  webview.snapshots[0].resolve({ ...snapshot, revision: revision(2) });
  await recovery;
  equal(webview.text, `${snapshot.text}?`);
  equal(webview.status, 'Synced');
  equal(webview.draft, undefined);
  equal(webview.requests.length, 1);
  webview.dispatch({ changes: { from: 0, insert: '+' } });
  const oldAck = webview.requests[0].result;
  oldAck.resolve({ revision: revision(2), changed: true });
  await oldAck.promise;
  equal(webview.status, 'Syncing');
  deepEqual(webview.requests[1].params.base, revision(3));
  await webview.acknowledge(1, 4);
  equal(webview.status, 'Synced');
});

test('ignores a queued echo timeout callback from before recovery', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, insert: '!' } });
  const { result } = webview.requests[0];
  result.resolve({ revision: revision(2), changed: true });
  await result.promise;
  const oldTimeout = webview.echoTimeout;
  ok(oldTimeout);
  webview.sync.receiveStatus(revision(2), clean);
  const recovery = webview.sync.recover();
  webview.snapshots[0].resolve({ ...snapshot, revision: revision(2) });
  await recovery;
  oldTimeout();
  equal(webview.status, 'Synced');
  equal(webview.draft, undefined);
});

test('saves a synchronized document and coalesces repeated save shortcuts', async () => {
  const webview = webviewFixture();
  const saving = webview.sync.save();
  equal(webview.status, 'Saving');
  equal(webview.sync.canEdit, false);
  await webview.sync.save();
  equal(webview.saves.length, 1);
  deepEqual(webview.saves[0].base, revision(1));
  webview.saves[0].result.resolve({ revision: revision(1), status: clean });
  await saving;
  equal(webview.status, 'Saved');
  equal(webview.sync.canEdit, true);
  webview.sync.receiveStatus(revision(1), { ...clean, dirty: true });
  equal(webview.status, 'Synced');
});

test('waits for all pending edits and the final echo before sending save', async () => {
  const webview = webviewFixture();
  webview.dispatch({ changes: { from: 0, insert: 'a' } });
  webview.dispatch({ changes: { from: 0, insert: 'b' } });
  webview.dispatch({ changes: { from: 0, insert: 'c' } });
  const saving = webview.sync.save();
  equal(webview.status, 'Saving');
  equal(webview.undo(), false);
  await webview.sync.save();
  equal(webview.saves.length, 0);
  await webview.acknowledge(0, 2);
  equal(webview.saves.length, 0);
  const last = webview.requests[1];
  deepEqual(last.params.changes, [edit(0, 0, 0, 0, 'cb')]);
  last.result.resolve({ revision: revision(3), changed: true });
  await last.result.promise;
  equal(webview.status, 'Saving');
  equal(webview.saves.length, 0);
  webview.echo(1, 3);
  await webview.saveStarted;
  deepEqual(webview.saves[0].base, revision(3));
  webview.sync.receiveStatus(revision(3), clean);
  webview.saves[0].result.resolve({ revision: revision(3), status: clean });
  await saving;
  equal(webview.status, 'Saved');
  equal(webview.saves.length, 1);
});

for (const [code, message, status] of [
  ['stale-revision', 'The document revision has changed.', 'Conflict'],
  ['apply-failed', 'VS Code rejected the edit.', 'Error'],
  ['rpc-timeout', 'VS Code did not respond in time.', 'Error'],
] as const) {
  test(`blocks save and preserves the draft when apply reports ${code}`, async () => {
    const webview = webviewFixture();
    webview.dispatch({ changes: { from: 0, insert: 'draft ' } });
    const saving = webview.sync.save();
    webview.requests[0].result.reject(
      Object.assign(new Error(message), { code })
    );
    await saving;
    await webview.sync.save();
    equal(webview.status, status);
    equal(webview.sync.canRecover, true);
    equal(webview.saves.length, 0);
    deepEqual(webview.draft, { uri, text: `draft ${snapshot.text}` });
  });
}

test('does not report Saved after save failure or while the host is dirty', async () => {
  const webview = webviewFixture();
  webview.sync.receiveStatus(revision(1), { ...clean, dirty: true });
  const first = webview.sync.save();
  webview.saves[0].result.reject(
    Object.assign(new Error('VS Code could not save the document.'), {
      code: 'save-failed',
    })
  );
  await first;
  equal(webview.detail, 'VS Code could not save the document.');
  equal(webview.sync.canEdit, true);
  const second = webview.sync.save();
  webview.saves[1].result.resolve({
    revision: revision(1),
    status: { ...clean, dirty: true },
  });
  await second;
  equal(webview.detail, 'The document could not be confirmed as saved.');
});

test('applies a save participant patch before accepting its clean save result', async () => {
  const webview = webviewFixture();
  const saving = webview.sync.save();
  webview.sync.receivePatch({
    base: revision(1),
    next: revision(2),
    origin: { kind: 'external' },
    changes: [edit(1, 4, 1, 4, '\n')],
    status: { ...clean, dirty: true },
  });
  webview.sync.receiveStatus(revision(2), clean);
  webview.saves[0].result.resolve({ revision: revision(2), status: clean });
  await saving;
  equal(webview.text, `${snapshot.text}\n`);
  equal(webview.status, 'Saved');
  equal(webview.undoDepth, 0);
  equal(webview.requests.length, 0);
});

test('rejects a clean save response for an older revision already superseded by a patch', async () => {
  const webview = webviewFixture();
  const saving = webview.sync.save();
  webview.sync.receivePatch({
    base: revision(1),
    next: revision(2),
    origin: { kind: 'external' },
    changes: [edit(1, 4, 1, 4, '?')],
    status: { ...clean, dirty: true },
  });
  webview.saves[0].result.resolve({ revision: revision(1), status: clean });
  await saving;
  equal(webview.status, 'Synced');
  equal(webview.detail, 'The document changed during save.');
  equal(webview.text, `${snapshot.text}?`);
  equal(webview.draft, undefined);
});

test('waitForSyncedRevision resolves immediately when synced, waits for in-flight ack+echo, and handles abort/timeout/dispose/conflict', async () => {
  const webview = webviewFixture();
  const c1 = new AbortController();
  deepEqual(await webview.sync.waitForSyncedRevision(c1.signal), revision(1));

  // Wait during in-flight local edit until ack+echo settle
  webview.dispatch({ changes: { from: 0, insert: '[[' } });
  equal(webview.sync.currentRevision, undefined);
  const c2 = new AbortController();
  const waiting = webview.sync.waitForSyncedRevision(c2.signal);
  await webview.acknowledge(0, 2);
  deepEqual(await waiting, revision(2));

  // Abort resolves undefined immediately
  webview.dispatch({ changes: { from: 2, insert: 'a' } });
  const c3 = new AbortController();
  const abortedWait = webview.sync.waitForSyncedRevision(c3.signal);
  c3.abort();
  equal(await abortedWait, undefined);
  await webview.acknowledge(1, 3);

  // Timeout resolves undefined
  webview.dispatch({ changes: { from: 3, insert: 'b' } });
  const c4 = new AbortController();
  equal(await webview.sync.waitForSyncedRevision(c4.signal, 15), undefined);
  await webview.acknowledge(2, 4);

  // Conflict resolves undefined
  webview.dispatch({ changes: { from: 4, insert: 'c' } });
  const c5 = new AbortController();
  const conflictWait = webview.sync.waitForSyncedRevision(c5.signal, 2000);
  webview.requests[3].result.reject(
    Object.assign(new Error('conflict'), { code: 'sync-conflict' })
  );
  equal(await conflictWait, undefined);

  // Dispose resolves undefined
  const webview2 = webviewFixture();
  webview2.dispatch({ changes: { from: 0, insert: 'x' } });
  const c6 = new AbortController();
  const disposeWait = webview2.sync.waitForSyncedRevision(c6.signal, 2000);
  webview2.sync.dispose();
  equal(await disposeWait, undefined);
});
