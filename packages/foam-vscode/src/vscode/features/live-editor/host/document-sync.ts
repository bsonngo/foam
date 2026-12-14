import type {
  ChangeOrigin,
  DocumentRevision,
  DocumentSnapshot,
  DocumentStatus,
  HostEvent,
  RpcRequest,
  RpcResponse,
  TextChange,
} from '../shared/protocol';
import {
  applyOffsetChanges,
  contiguousChange,
  normalizeLf,
  sameRevision,
  toOffsetChanges,
  toTextChanges,
} from '../shared/text-changes';
import type { OffsetChange } from '../shared/text-changes';

export type ApplyRequest = Extract<RpcRequest, { method: 'document.apply' }>;
type SaveRequest = Extract<RpcRequest, { method: 'document.save' }>;
type ApplyResult = Extract<
  RpcResponse,
  { method: 'document.apply'; ok: true }
>['result'];
type SaveResult = Extract<
  RpcResponse,
  { method: 'document.save'; ok: true }
>['result'];
type DocumentEvent = {
  [Event in HostEvent['event']]: Pick<
    Extract<HostEvent, { event: Event }>,
    'event' | 'payload'
  >;
}[HostEvent['event']];

interface DocumentState {
  version: number;
  text: string;
  status: DocumentStatus;
}

interface ContentChange {
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

interface Mutation {
  base: DocumentRevision;
  expectedText: string;
  origin: Extract<ChangeOrigin, { kind: 'editor' }>;
  observed?: DocumentRevision;
}

export class DocumentSyncError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function projectChange(
  changes: OffsetChange[],
  from: number,
  to: number,
  insert: string
): boolean {
  let delta = 0;
  let index = 0;
  for (const previous of changes) {
    const start = previous.from + delta;
    const end = start + previous.insert.length;
    if (to <= start && from < start) {
      break;
    }
    if (from <= end) {
      // An edit on an earlier edit's boundary may have an ambiguous base range.
      return false;
    }
    delta += previous.insert.length - (previous.to - previous.from);
    index++;
  }
  changes.splice(index, 0, { from: from - delta, to: to - delta, insert });
  return true;
}

function eventPatch(
  before: DocumentState,
  after: DocumentState,
  contentChanges: readonly ContentChange[]
): TextChange[] | undefined {
  let replayed = before.text;
  const projected: OffsetChange[] = [];
  let disjoint = true;
  for (const {
    rangeOffset: from,
    rangeLength,
    text: insert,
  } of contentChanges) {
    const to = from + rangeLength;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(rangeLength) ||
      from < 0 ||
      rangeLength < 0 ||
      to > replayed.length
    ) {
      return;
    }
    replayed = replayed.slice(0, from) + insert + replayed.slice(to);
    disjoint = disjoint && projectChange(projected, from, to, insert);
  }

  const base = normalizeLf(before.text);
  const next = normalizeLf(after.text);
  if (
    replayed !== after.text &&
    !(before.status.eol !== after.status.eol && normalizeLf(replayed) === next)
  ) {
    return;
  }
  if (base === next) {
    return [];
  }

  if (disjoint) {
    const separate = toTextChanges(
      base,
      projected.map(({ from, to, insert }) => ({
        from: normalizeLf(before.text.slice(0, from)).length,
        to: normalizeLf(before.text.slice(0, to)).length,
        insert: normalizeLf(insert),
      }))
    );
    const offsets = toOffsetChanges(base, separate);
    if (offsets && applyOffsetChanges(base, offsets) === next) {
      return separate;
    }
  }

  const replacement = contiguousChange(base, next);
  if (applyOffsetChanges(base, replacement) === next) {
    return toTextChanges(base, replacement);
  }
}

export function createDocumentSync(
  documentId: string,
  uri: string,
  readDocument: () => DocumentState,
  applyEdit: (changes: readonly TextChange[]) => PromiseLike<boolean>,
  saveDocument: () => PromiseLike<boolean>
) {
  const listeners = new Map<string, (event: DocumentEvent) => void>();
  let mirror = readDocument();
  let halted = false;
  let queue = Promise.resolve();
  let active: Mutation | undefined;

  const revision = (state: DocumentState): DocumentRevision => ({
    documentId,
    version: state.version,
  });

  function broadcast(event: DocumentEvent): void {
    for (const emit of listeners.values()) {
      emit(event);
    }
  }

  function publish(
    after: DocumentState,
    contentChanges?: readonly ContentChange[]
  ): void {
    const before = mirror;
    const base = revision(before);
    const next = revision(after);
    mirror = after;

    if (!halted && after.version > before.version) {
      const changes = contentChanges
        ? eventPatch(before, after, contentChanges)
        : toTextChanges(
            normalizeLf(before.text),
            contiguousChange(normalizeLf(before.text), normalizeLf(after.text))
          );
      if (changes === undefined) {
        halted = true;
      } else {
        let origin: ChangeOrigin = { kind: 'external' };
        if (
          active &&
          !active.observed &&
          sameRevision(active.base, base) &&
          after.text === active.expectedText
        ) {
          active.observed = next;
          origin = active.origin;
        }
        broadcast({
          event: 'document.changed',
          payload: { base, next, changes, origin, status: after.status },
        });
      }
    } else if (before.version !== after.version || before.text !== after.text) {
      halted = true;
    }

    broadcast({
      event: 'document.status',
      payload: { revision: next, status: after.status },
    });
  }

  function currentDocument(): DocumentState {
    const current = readDocument();
    if (
      halted ||
      mirror.version !== current.version ||
      mirror.text !== current.text
    ) {
      throw new DocumentSyncError(
        'sync-conflict',
        'The document change could not be verified.'
      );
    }
    return current;
  }

  function documentAt(base: DocumentRevision): DocumentState {
    const current = currentDocument();
    if (!sameRevision(base, revision(current))) {
      throw new DocumentSyncError(
        'stale-revision',
        'The document revision has changed.'
      );
    }
    return current;
  }

  function snapshot(current: DocumentState): DocumentSnapshot {
    return {
      revision: revision(current),
      uri,
      text: normalizeLf(current.text),
      status: current.status,
    };
  }

  return {
    observe(contentChanges?: readonly ContentChange[]): void {
      publish(readDocument(), contentChanges);
    },

    connect(sessionId: string, emit: (event: DocumentEvent) => void) {
      if (listeners.size === 0) {
        mirror = readDocument();
        halted = false;
      }
      listeners.set(sessionId, emit);
      const isCurrent = () => listeners.get(sessionId) === emit;

      function enqueue<T>(
        operation: () => T | PromiseLike<T>,
        requestedSession = sessionId
      ): Promise<T> {
        const result = queue.then(() => {
          if (!isCurrent() || requestedSession !== sessionId) {
            throw new DocumentSyncError(
              'invalid-session',
              'Session is closed or invalid.'
            );
          }
          return operation();
        });
        queue = result.then(
          () => undefined,
          () => undefined
        );
        return result;
      }

      return {
        getSnapshot(): DocumentSnapshot {
          return snapshot(currentDocument());
        },

        reload(): Promise<DocumentSnapshot> {
          return enqueue(() => {
            const current = readDocument();
            mirror = current;
            halted = false;
            return snapshot(current);
          });
        },

        save(request: SaveRequest): Promise<SaveResult> {
          return enqueue(async () => {
            documentAt(request.params.base);
            let saved: boolean;
            let actual: DocumentState;
            try {
              saved = await saveDocument();
            } catch {
              throw new DocumentSyncError(
                'save-failed',
                'VS Code could not save the document.'
              );
            } finally {
              actual = readDocument();
              if (
                actual.version !== mirror.version ||
                actual.text !== mirror.text ||
                actual.status.dirty !== mirror.status.dirty ||
                actual.status.eol !== mirror.status.eol
              ) {
                // Save participants and the save itself may have updated the document.
                publish(actual);
              }
            }
            if (!saved) {
              throw new DocumentSyncError(
                'save-failed',
                'VS Code did not save the document.'
              );
            }
            return { revision: revision(actual), status: actual.status };
          }, request.sessionId);
        },

        apply(request: ApplyRequest): Promise<ApplyResult> {
          return enqueue(async () => {
            const current = documentAt(request.params.base);
            const base = revision(current);
            const changes = request.params.changes.map(change => ({
              ...change,
              text:
                current.status.eol === 'CRLF'
                  ? change.text.replace(/\n/g, '\r\n')
                  : change.text,
            }));
            const offsets = toOffsetChanges(current.text, changes);
            if (!offsets) {
              throw new DocumentSyncError(
                'invalid-range',
                'An edit is outside the document.'
              );
            }
            const expectedText = applyOffsetChanges(current.text, offsets);
            if (expectedText === current.text) {
              return { revision: base, changed: false };
            }

            const mutation: Mutation = {
              base,
              expectedText,
              origin: { kind: 'editor', sessionId, requestId: request.id },
            };
            active = mutation;
            try {
              let applied: boolean;
              try {
                applied = await applyEdit(changes);
              } catch {
                throw new DocumentSyncError(
                  'apply-failed',
                  'VS Code could not apply the edit.'
                );
              }
              if (!applied) {
                throw new DocumentSyncError(
                  'apply-failed',
                  'VS Code rejected the edit.'
                );
              }
              const actual = currentDocument();
              if (
                !mutation.observed ||
                !sameRevision(mutation.observed, revision(actual)) ||
                actual.text !== mutation.expectedText
              ) {
                throw new DocumentSyncError(
                  'sync-conflict',
                  'The applied edit could not be verified.'
                );
              }
              return { revision: mutation.observed, changed: true };
            } finally {
              active = undefined;
            }
          }, request.sessionId);
        },

        dispose(): void {
          if (isCurrent()) {
            listeners.delete(sessionId);
          }
        },
      };
    },
  };
}

export type DocumentSyncSession = ReturnType<
  ReturnType<typeof createDocumentSync>['connect']
>;
