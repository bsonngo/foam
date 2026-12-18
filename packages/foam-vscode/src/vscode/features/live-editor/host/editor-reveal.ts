import type { URI } from '@foam/core';
import type { TextRange } from '../shared/protocol';

const DEFAULT_PENDING_REVEAL_TTL_MS = 5_000;

export interface RevealSessionHandle {
  isReady(): boolean;
  revealPanel(): void;
  sendReveal(range: TextRange): boolean;
}

export interface RevealCoordinatorDependencies {
  openInVsCode(uri: URI, range?: TextRange, viewColumn?: number): Promise<void>;
  isOpenInTextEditor?(uri: URI): boolean;
  now?: () => number;
  ttlMs?: number;
}

function uriKey(uri: URI): string {
  const plain = uri.asPlain();
  const path =
    plain.path.length >= 3 && plain.path[2] === ':'
      ? plain.path.toLowerCase()
      : plain.path;
  return `${plain.scheme}://${plain.authority}${path}`;
}

export function createRevealCoordinator({
  openInVsCode,
  isOpenInTextEditor,
  now = () => Date.now(),
  ttlMs = DEFAULT_PENDING_REVEAL_TTL_MS,
}: RevealCoordinatorDependencies) {
  const sessions = new Map<string, RevealSessionHandle>();
  const pending = new Map<string, { range: TextRange; expiresAt: number }>();

  return {
    hasSession(uri: URI): boolean {
      return sessions.has(uriKey(uri));
    },

    registerSession(uri: URI, session: RevealSessionHandle): () => void {
      const key = uriKey(uri);
      sessions.set(key, session);
      return () => {
        if (sessions.get(key) === session) {
          sessions.delete(key);
        }
      };
    },

    onSessionReady(uri: URI, session: RevealSessionHandle): void {
      const key = uriKey(uri);
      if (sessions.get(key) !== session || !session.isReady()) {
        return;
      }
      const entry = pending.get(key);
      if (!entry) {
        return;
      }
      pending.delete(key);
      if (now() > entry.expiresAt) {
        return;
      }
      session.sendReveal(entry.range);
    },

    async openAndReveal(
      uri: URI,
      range?: TextRange,
      viewColumn?: number
    ): Promise<void> {
      const plain = uri.asPlain();
      const key = uriKey(plain);
      // Clear any stale pending reveal from a previous navigation to this URI.
      pending.delete(key);

      const session = sessions.get(key);
      if (session) {
        const wasReady = session.isReady();
        session.revealPanel();
        if (range) {
          if (wasReady) {
            session.sendReveal(range);
          } else {
            pending.set(key, { range, expiresAt: now() + ttlMs });
          }
        }
        return;
      }

      if (range) {
        pending.set(key, { range, expiresAt: now() + ttlMs });
      }
      try {
        await openInVsCode(plain, range, viewColumn);
      } catch (error) {
        pending.delete(key);
        throw error;
      }
      if (range && isOpenInTextEditor?.(plain)) {
        pending.delete(key);
      }
    },

    dispose(): void {
      sessions.clear();
      pending.clear();
    },
  };
}

export type RevealCoordinator = ReturnType<typeof createRevealCoordinator>;
