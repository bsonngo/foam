import type { URI } from '@foam/core';
import { MAX_EMBED_SUBSCRIPTIONS } from '../shared/protocol';

/** One editor session. IDs are routing labels, never authority to read a URI. */
export function createEmbedInvalidation(send: (ids: string[] | null) => void) {
  const entries = new Map<string, { target?: string; pending: boolean }>();
  const dirty = new Set<string>();
  let overflow = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const key = (uri: URI) => uri.with({ fragment: '' }).toString();

  function invalidate(match: (id: string) => boolean) {
    if (disposed) return;
    for (const id of entries.keys()) {
      if (match(id)) dirty.add(id);
    }
    if ((!dirty.size && !overflow) || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const ids = overflow ? null : [...dirty];
      dirty.clear();
      send(ids);
    }, 75);
  }

  return {
    track(id: string) {
      if (disposed) return () => {};
      if (!entries.has(id) && entries.size >= MAX_EMBED_SUBSCRIPTIONS) {
        overflow = true;
        return () => {};
      }
      const entry = { target: entries.get(id)?.target, pending: true };
      entries.set(id, entry);
      return (target?: URI) => {
        if (entries.get(id) !== entry) return;
        entry.target = target && key(target);
        entry.pending = false;
      };
    },
    untrack(id: string) {
      entries.delete(id);
      dirty.delete(id);
      if (!dirty.size && !overflow && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    changed(uri: URI) {
      const target = key(uri);
      invalidate(id => {
        const entry = entries.get(id);
        return entry?.target === target || (!!entry?.pending && !entry.target);
      });
    },
    membershipChanged() {
      invalidate(() => true);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      entries.clear();
      dirty.clear();
    },
  };
}
