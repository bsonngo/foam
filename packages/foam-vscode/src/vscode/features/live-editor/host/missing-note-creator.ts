import type { URI } from '@foam/core';
import type { MissingLinkContext } from './link-navigator';

export type MissingNoteCompletionStatus =
  | 'created'
  | 'opened-existing'
  | 'cancelled'
  | 'stale'
  | 'error';

export interface MissingNoteCreatorDependencies {
  confirmCreate(displayName: string, signal: AbortSignal): Promise<boolean>;
  createNote(
    context: MissingLinkContext,
    isSourceValid: () => boolean
  ): Promise<{ didCreateFile: boolean; uri?: URI } | undefined>;
  refreshWorkspace(uri: URI): Promise<void>;
  openNote(uri: URI): Promise<void>;
  onError?(error: unknown): void;
}

export interface MissingNoteRequest {
  sessionId: string;
  sessionSignal: AbortSignal;
  sourceVersion: number;
  isSourceValid: () => boolean;
  watchSourceChange?: (onChange: () => void) => () => void;
  context: MissingLinkContext;
  onComplete?: (status: MissingNoteCompletionStatus) => void;
}

function uriKey(uri: URI): string {
  const plain = uri.asPlain();
  const path =
    plain.path.length >= 3 && plain.path[2] === ':'
      ? plain.path.toLowerCase()
      : plain.path;
  return `${plain.scheme}://${plain.authority}${path}`;
}

function formatDisplayName(rawTarget: string): string {
  const trimmed = rawTarget.replace(/^(\.\/|\/)/, '');
  return trimmed || rawTarget;
}

function operationKey(request: MissingNoteRequest): string {
  const { sourceUri, linkRange, rawTarget } = request.context;
  return [
    request.sessionId,
    uriKey(sourceUri),
    String(request.sourceVersion),
    `${linkRange.start.line}:${linkRange.start.character}-${linkRange.end.line}:${linkRange.end.character}`,
    rawTarget,
  ].join('\0');
}

function targetLockKey(context: MissingLinkContext): string {
  const normalized = context.rawTarget
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\.md$/i, '');
  if (normalized.startsWith('/')) {
    return `root::${normalized.slice(1).toLowerCase()}`;
  }
  return uriKey(
    context.sourceUri.getDirectory().joinPath(normalized)
  ).toLowerCase();
}

export function createMissingNoteCreator({
  confirmCreate,
  createNote,
  refreshWorkspace,
  openNote,
  onError,
}: MissingNoteCreatorDependencies) {
  interface ActiveOperation {
    id: number;
    key: string;
    controller: AbortController;
    cleanup(): void;
  }

  let nextOpId = 1;
  let disposed = false;
  const activeByKey = new Map<string, ActiveOperation>();
  const targetQueues = new Map<string, Promise<void>>();

  return {
    schedule(request: MissingNoteRequest): void {
      if (
        disposed ||
        request.sessionSignal.aborted ||
        !request.isSourceValid()
      ) {
        request.onComplete?.('stale');
        return;
      }

      const key = operationKey(request);
      const existing = activeByKey.get(key);
      if (existing && !existing.controller.signal.aborted) {
        return;
      }

      const opId = nextOpId++;
      const controller = new AbortController();
      let cleaned = false;
      let disposeSourceWatch: (() => void) | undefined;

      const onCancelTrigger = () => {
        if (activeByKey.get(key)?.id === opId) {
          activeByKey.delete(key);
        }
        controller.abort();
        cleanup();
      };

      const cleanup = () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        request.sessionSignal.removeEventListener('abort', onCancelTrigger);
        try {
          disposeSourceWatch?.();
        } catch {
          // Listener disposal must not throw into caller cleanup.
        }
        disposeSourceWatch = undefined;
      };

      request.sessionSignal.addEventListener('abort', onCancelTrigger, {
        once: true,
      });
      if (request.watchSourceChange) {
        try {
          disposeSourceWatch = request.watchSourceChange(onCancelTrigger);
        } catch {
          // Fall back to explicit isSourceValid() revalidation if watcher fails.
        }
      }

      activeByKey.set(key, { id: opId, key, controller, cleanup });

      const isCurrent = () =>
        !disposed &&
        activeByKey.get(key)?.id === opId &&
        !controller.signal.aborted &&
        !request.sessionSignal.aborted &&
        request.isSourceValid();

      const lockKey = targetLockKey(request.context);
      const previous = targetQueues.get(lockKey);
      const next = (async () => {
        if (previous) {
          await previous.catch(() => {});
        }
        try {
          if (!isCurrent()) {
            request.onComplete?.('stale');
            return;
          }
          const displayName = formatDisplayName(request.context.rawTarget);
          const confirmed = await new Promise<boolean>((resolve, reject) => {
            if (controller.signal.aborted) {
              resolve(false);
              return;
            }
            const onAbort = () => resolve(false);
            controller.signal.addEventListener('abort', onAbort, {
              once: true,
            });
            confirmCreate(displayName, controller.signal).then(
              result => {
                controller.signal.removeEventListener('abort', onAbort);
                resolve(result);
              },
              error => {
                controller.signal.removeEventListener('abort', onAbort);
                reject(error);
              }
            );
          });
          if (!isCurrent()) {
            request.onComplete?.('stale');
            return;
          }
          if (!confirmed) {
            request.onComplete?.('cancelled');
            return;
          }

          const result = await createNote(request.context, isCurrent);
          if (!result?.uri) {
            request.onComplete?.(isCurrent() ? 'cancelled' : 'stale');
            return;
          }
          if (
            disposed ||
            controller.signal.aborted ||
            request.sessionSignal.aborted
          ) {
            request.onComplete?.('stale');
            return;
          }

          await refreshWorkspace(result.uri);
          await openNote(result.uri);
          request.onComplete?.(
            result.didCreateFile ? 'created' : 'opened-existing'
          );
        } catch (error) {
          onError?.(error);
          request.onComplete?.('error');
        } finally {
          cleanup();
          if (activeByKey.get(key)?.id === opId) {
            activeByKey.delete(key);
          }
        }
      })();

      targetQueues.set(lockKey, next);
      void next.finally(() => {
        if (targetQueues.get(lockKey) === next) {
          targetQueues.delete(lockKey);
        }
      });
    },

    dispose(): void {
      disposed = true;
      for (const active of activeByKey.values()) {
        active.controller.abort();
        active.cleanup();
      }
      activeByKey.clear();
    },
  };
}

export type MissingNoteCreator = ReturnType<typeof createMissingNoteCreator>;
