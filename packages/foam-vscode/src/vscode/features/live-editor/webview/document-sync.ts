import { history } from '@codemirror/commands';
import {
  Annotation,
  ChangeSet,
  Compartment,
  Text,
  Transaction,
} from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import type {
  DocumentPatch,
  DocumentRevision,
  DocumentSnapshot,
  DocumentStatus,
  RpcRequest,
  RpcResponse,
  TextChange,
} from '../shared/protocol';
import { sameRevision, toOffsetChanges } from '../shared/text-changes';

type ApplyParams = Extract<RpcRequest, { method: 'document.apply' }>['params'];
type ApplyResult = Extract<
  RpcResponse,
  { method: 'document.apply'; ok: true }
>['result'];
type SaveResult = Extract<
  RpcResponse,
  { method: 'document.save'; ok: true }
>['result'];

export type SyncStatus =
  | 'Loading'
  | 'Synced'
  | 'Syncing'
  | 'Saving'
  | 'Saved'
  | 'Recovering'
  | 'Conflict'
  | 'Error';

export interface Draft {
  uri: string;
  text: string;
}

interface InFlight {
  id: string;
  expected: Text;
  ack?: ApplyResult;
  echo?: DocumentRevision;
  cancelEchoTimeout?: () => void;
}

interface SyncOptions {
  sessionId: string;
  createRequestId(): string;
  apply(id: string, params: ApplyParams): Promise<ApplyResult>;
  snapshot(needsHandshake: boolean): Promise<DocumentSnapshot>;
  save(base: DocumentRevision): Promise<SaveResult>;
  getDoc(): Text;
  dispatchRemote(changes: ChangeSet): void;
  resetHistory(): void;
  setStatus(status: SyncStatus, detail?: string): void;
  saveDraft(draft: Draft | undefined): void;
  scheduleEchoTimeout?(callback: () => void): () => void;
}

const remote = Annotation.define<boolean>();

export function remoteTransaction(changes: ChangeSet): TransactionSpec {
  return {
    changes,
    annotations: [remote.of(true), Transaction.addToHistory.of(false)],
  };
}

export function isLocalChange(transaction: Transaction): boolean {
  return transaction.docChanged && transaction.annotation(remote) !== true;
}

export function createEditorHistory() {
  const compartment = new Compartment();
  return {
    extension: compartment.of(history()),
    reset(dispatch: (spec: TransactionSpec) => void): void {
      dispatch({ effects: compartment.reconfigure([]) });
      dispatch({ effects: compartment.reconfigure(history()) });
    },
  };
}

function scheduleEchoTimeout(callback: () => void): () => void {
  const timer = setTimeout(callback, 10_000);
  return () => clearTimeout(timer);
}

function toTextChanges(doc: Text, changes: ChangeSet): TextChange[] {
  const positionAt = (offset: number) => {
    const line = doc.lineAt(offset);
    return { line: line.number - 1, character: offset - line.from };
  };
  const edits: TextChange[] = [];
  changes.iterChanges((from, to, _fromAfter, _toAfter, inserted) => {
    edits.push({
      range: { start: positionAt(from), end: positionAt(to) },
      text: inserted.toString(),
    });
  });
  return edits;
}

function errorMessage(error: unknown, fallback: string): string {
  return error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : fallback;
}

export function createWebviewSync(options: SyncOptions) {
  let status: SyncStatus = 'Loading';
  let disposed = false;
  let uri: string | undefined;
  let handshakeDraft: Draft | undefined;
  let baseDoc: Text;
  let baseRevision: DocumentRevision;
  let baseStatus: DocumentStatus;
  let observedVersion = 0;
  let inFlight: InFlight | undefined;
  let pending: ChangeSet | undefined;
  let recoveryEvents: (DocumentPatch | SaveResult)[] | undefined;
  let finishFlush: ((synced: boolean) => void) | undefined;
  let generation = 0;
  const revisionWaiters = new Set<
    (revision: DocumentRevision | undefined) => void
  >();

  function getCurrentRevision(): DocumentRevision | undefined {
    if (
      !disposed &&
      (status === 'Synced' || status === 'Saved') &&
      !inFlight &&
      !pending &&
      baseRevision &&
      baseDoc?.eq(options.getDoc())
    ) {
      return baseRevision;
    }
    return undefined;
  }

  function settleRevisionWaiters(): void {
    if (revisionWaiters.size === 0) {
      return;
    }
    const current = getCurrentRevision();
    const terminal =
      disposed ||
      status === 'Conflict' ||
      status === 'Error' ||
      status === 'Recovering';
    if (!current && !terminal) {
      return;
    }
    const value = current;
    const waiters = Array.from(revisionWaiters);
    revisionWaiters.clear();
    for (const resolve of waiters) {
      resolve(value);
    }
  }

  function setStatus(next: SyncStatus, detail?: string): void {
    status = next;
    options.setStatus(next, detail);
    settleRevisionWaiters();
  }

  function clearMutations(): void {
    generation++;
    inFlight?.cancelEchoTimeout?.();
    inFlight = undefined;
    pending = undefined;
    finishFlush?.(false);
    finishFlush = undefined;
  }

  function stop(next: 'Error' | 'Conflict', detail: string): void {
    clearMutations();
    if (uri !== undefined) {
      options.saveDraft({ uri, text: options.getDoc().toString() });
    }
    setStatus(next, detail);
  }

  function canEdit(): boolean {
    return (
      !disposed &&
      (status === 'Synced' || status === 'Syncing' || status === 'Saved')
    );
  }

  function canRecover(): boolean {
    return (
      !disposed &&
      (uri !== undefined || handshakeDraft !== undefined) &&
      (status === 'Conflict' || status === 'Error')
    );
  }

  function conflict(): void {
    stop('Conflict', 'The Markdown revision could not be confirmed.');
  }

  function errorCode(error: unknown): unknown {
    return error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined;
  }

  function replaceShownText(text: string): void {
    const shown = options.getDoc();
    if (text !== shown.toString()) {
      options.dispatchRemote(
        ChangeSet.of({ from: 0, to: shown.length, insert: text }, shown.length)
      );
    }
  }

  function confirm(mutation: InFlight): void {
    const { ack, echo } = mutation;
    if (!ack) {
      return;
    }
    if (ack.changed) {
      if (!echo) {
        return;
      }
      if (!sameRevision(ack.revision, echo)) {
        conflict();
        return;
      }
    } else if (
      echo ||
      !sameRevision(ack.revision, baseRevision) ||
      !mutation.expected.eq(baseDoc)
    ) {
      conflict();
      return;
    }

    mutation.cancelEchoTimeout?.();
    baseDoc = mutation.expected;
    baseRevision = ack.revision;
    inFlight = undefined;
    if (pending) {
      flush();
    } else if (baseDoc.eq(options.getDoc())) {
      options.saveDraft(undefined);
      if (status === 'Saving') {
        finishFlush?.(true);
        finishFlush = undefined;
      } else {
        setStatus('Synced');
      }
    } else {
      conflict();
    }
    settleRevisionWaiters();
  }

  function flush(): void {
    if (inFlight || !pending) {
      return;
    }
    const changes = pending;
    pending = undefined;
    const mutation: InFlight = {
      id: options.createRequestId(),
      expected: changes.apply(baseDoc),
    };
    inFlight = mutation;
    if (status !== 'Saving') {
      setStatus('Syncing');
    }
    void options
      .apply(mutation.id, {
        base: baseRevision,
        changes: toTextChanges(baseDoc, changes),
      })
      .then(
        ack => {
          if (inFlight !== mutation) {
            return;
          }
          if (
            ack.revision.documentId !== baseRevision.documentId ||
            (ack.changed && ack.revision.version <= baseRevision.version)
          ) {
            conflict();
            return;
          }
          mutation.ack = ack;
          if (ack.changed && !mutation.echo) {
            const schedule = options.scheduleEchoTimeout ?? scheduleEchoTimeout;
            mutation.cancelEchoTimeout = schedule(() => {
              if (inFlight === mutation) {
                stop(
                  'Error',
                  'Timed out waiting for VS Code to confirm the edit.'
                );
              }
            });
          }
          confirm(mutation);
        },
        (error: unknown) => {
          if (inFlight !== mutation) {
            return;
          }
          const code = errorCode(error);
          if (code === 'stale-revision' || code === 'sync-conflict') {
            conflict();
          } else {
            stop(
              'Error',
              errorMessage(error, 'The edit could not be confirmed.')
            );
          }
        }
      );
  }

  return {
    get canEdit(): boolean {
      return canEdit();
    },

    get canRecover(): boolean {
      return canRecover();
    },

    get draftForCopy(): Draft | undefined {
      if (canRecover()) {
        return uri === undefined
          ? handshakeDraft
          : { uri, text: options.getDoc().toString() };
      }
    },

    get currentRevision(): DocumentRevision | undefined {
      return getCurrentRevision();
    },

    waitForSyncedRevision(
      signal: AbortSignal,
      timeoutMs = 2000
    ): Promise<DocumentRevision | undefined> {
      const immediate = getCurrentRevision();
      if (immediate) {
        return Promise.resolve(immediate);
      }
      if (
        signal.aborted ||
        disposed ||
        status === 'Conflict' ||
        status === 'Error' ||
        status === 'Recovering'
      ) {
        return Promise.resolve(undefined);
      }
      return new Promise<DocumentRevision | undefined>(resolve => {
        let settled = false;
        const finish = (value: DocumentRevision | undefined) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          revisionWaiters.delete(finish);
          resolve(value);
        };
        const onAbort = () => finish(undefined);
        const timer = setTimeout(() => finish(undefined), timeoutMs);
        signal.addEventListener('abort', onAbort, { once: true });
        revisionWaiters.add(finish);
      });
    },

    initialize(snapshot: DocumentSnapshot, draft: Draft | undefined): void {
      if (disposed || status !== 'Loading') {
        return;
      }
      uri = snapshot.uri;
      baseRevision = snapshot.revision;
      baseStatus = snapshot.status;
      observedVersion = baseRevision.version;
      const restored = draft?.uri === uri && draft.text !== snapshot.text;
      replaceShownText(restored ? draft.text : snapshot.text);
      if (restored) {
        stop(
          'Conflict',
          'The recovered draft differs from the Markdown file. Copy the draft and reconcile it manually.'
        );
      } else {
        baseDoc = options.getDoc();
        if (draft?.uri === uri) {
          options.saveDraft(undefined);
        }
        setStatus('Synced');
      }
    },

    failHandshake(error: unknown, draft: Draft | undefined): void {
      if (disposed || status !== 'Loading') {
        return;
      }
      handshakeDraft = draft;
      const detail = errorMessage(
        error,
        'The editor could not load the Markdown document.'
      );
      stop(errorCode(error) === 'sync-conflict' ? 'Conflict' : 'Error', detail);
    },

    localChange(changes: ChangeSet, doc: Text): void {
      if (!canEdit() || uri === undefined) {
        return;
      }
      options.saveDraft({ uri, text: doc.toString() });
      pending = pending ? pending.compose(changes) : changes;
      flush();
    },

    receivePatch(patch: DocumentPatch): void {
      if (disposed) {
        return;
      }
      if (patch.next.documentId === baseRevision?.documentId) {
        observedVersion = Math.max(observedVersion, patch.next.version);
      }
      if (recoveryEvents) {
        recoveryEvents.push(patch);
        return;
      }
      if (!canEdit() && status !== 'Saving') {
        return;
      }
      if (
        patch.next.documentId === baseRevision.documentId &&
        patch.next.version <= baseRevision.version
      ) {
        return;
      }
      const { origin } = patch;
      const ownEcho =
        origin.kind === 'editor' && origin.sessionId === options.sessionId;
      if (
        !sameRevision(patch.base, baseRevision) ||
        patch.next.documentId !== baseRevision.documentId ||
        patch.next.version <= baseRevision.version ||
        (ownEcho
          ? !inFlight || origin.requestId !== inFlight.id || inFlight.echo
          : inFlight || pending)
      ) {
        conflict();
        return;
      }
      const offsets = toOffsetChanges(baseDoc.toString(), patch.changes);
      if (!offsets) {
        conflict();
        return;
      }
      const changes = ChangeSet.of(offsets, baseDoc.length);
      const nextDoc = changes.apply(baseDoc);
      if (ownEcho && inFlight) {
        if (!nextDoc.eq(inFlight.expected)) {
          conflict();
          return;
        }
        inFlight.echo = patch.next;
        baseStatus = patch.status;
        confirm(inFlight);
      } else {
        if (!changes.empty) {
          options.dispatchRemote(changes);
        }
        baseDoc = nextDoc;
        baseRevision = patch.next;
        baseStatus = patch.status;
        if (status === 'Saved') {
          setStatus('Synced');
        }
        settleRevisionWaiters();
      }
    },

    receiveStatus(
      revision: DocumentRevision,
      documentStatus: DocumentStatus
    ): void {
      if (disposed) {
        return;
      }
      if (revision.documentId === baseRevision?.documentId) {
        observedVersion = Math.max(observedVersion, revision.version);
      }
      if (recoveryEvents) {
        recoveryEvents.push({ revision, status: documentStatus });
        return;
      }
      if (!canEdit() && status !== 'Saving') {
        return;
      }
      const expected = inFlight?.echo ?? baseRevision;
      if (sameRevision(revision, expected)) {
        const changed =
          documentStatus.dirty !== baseStatus.dirty ||
          documentStatus.eol !== baseStatus.eol;
        baseStatus = documentStatus;
        if (changed && status === 'Saved') {
          setStatus('Synced');
        }
        settleRevisionWaiters();
      } else if (
        revision.documentId !== expected.documentId ||
        revision.version > expected.version
      ) {
        conflict();
      }
    },

    async recover(): Promise<void> {
      if (!canRecover()) {
        return;
      }
      const previousStatus = status;
      const events: (DocumentPatch | SaveResult)[] = [];
      recoveryEvents = events;
      setStatus('Recovering');
      try {
        const snapshot = await options.snapshot(uri === undefined);
        if (recoveryEvents !== events) {
          return;
        }
        if (
          snapshot.uri !== (uri ?? handshakeDraft?.uri) ||
          (baseRevision &&
            snapshot.revision.documentId !== baseRevision.documentId)
        ) {
          throw new Error('The snapshot belongs to a different document.');
        }
        let revision = snapshot.revision;
        let documentStatus = snapshot.status;
        let doc = Text.of(snapshot.text.split('\n'));
        for (const event of events) {
          const next = 'next' in event ? event.next : event.revision;
          if (next.documentId !== revision.documentId) {
            throw new Error('A change belongs to a different document.');
          }
          if (next.version < revision.version) {
            continue;
          }
          if ('next' in event) {
            if (next.version === revision.version) {
              continue;
            }
            const offsets =
              sameRevision(event.base, revision) &&
              toOffsetChanges(doc.toString(), event.changes);
            if (!offsets) {
              throw new Error('A newer document change could not be verified.');
            }
            doc = ChangeSet.of(offsets, doc.length).apply(doc);
            revision = next;
            documentStatus = event.status;
          } else if (sameRevision(next, revision)) {
            documentStatus = event.status;
          } else if (next.version > revision.version) {
            throw new Error('A newer document revision is missing its change.');
          }
        }
        if (revision.version < observedVersion) {
          throw new Error(
            'The snapshot was older than the latest observed change.'
          );
        }
        replaceShownText(doc.toString());
        options.resetHistory();
        uri = snapshot.uri;
        baseDoc = options.getDoc();
        baseRevision = revision;
        baseStatus = documentStatus;
        observedVersion = revision.version;
        handshakeDraft = undefined;
        options.saveDraft(undefined);
        setStatus('Synced');
      } catch (error) {
        if (recoveryEvents === events) {
          const detail = errorMessage(
            error,
            'Could not load a snapshot from VS Code.'
          );
          setStatus(
            previousStatus,
            `Reload failed. ${detail} Your draft is still available.`
          );
        }
      } finally {
        if (recoveryEvents === events) {
          recoveryEvents = undefined;
        }
      }
    },

    async save(): Promise<void> {
      if (!canEdit()) {
        return;
      }
      const saving = generation;
      setStatus('Saving');
      if (inFlight || pending) {
        const flushed = await new Promise<boolean>(resolve => {
          finishFlush = resolve;
        });
        if (!flushed || saving !== generation) {
          return;
        }
      }
      try {
        const result = await options.save(baseRevision);
        if (saving !== generation) {
          return;
        }
        if (
          result.revision.documentId !== baseRevision.documentId ||
          result.revision.version > baseRevision.version
        ) {
          conflict();
        } else if (!sameRevision(result.revision, baseRevision)) {
          setStatus('Synced', 'The document changed during save.');
        } else if (
          !result.status.dirty &&
          !baseStatus.dirty &&
          result.status.eol === baseStatus.eol
        ) {
          setStatus('Saved');
        } else {
          setStatus('Synced', 'The document could not be confirmed as saved.');
        }
      } catch (error) {
        if (saving !== generation) {
          return;
        }
        const code = errorCode(error);
        if (code === 'stale-revision' || code === 'sync-conflict') {
          conflict();
        } else if (code === 'save-failed') {
          setStatus(
            'Synced',
            errorMessage(error, 'VS Code could not save the document.')
          );
        } else {
          stop('Error', 'The save could not be confirmed.');
        }
      }
    },

    dispose(): void {
      disposed = true;
      recoveryEvents = undefined;
      clearMutations();
      settleRevisionWaiters();
    },
  };
}
