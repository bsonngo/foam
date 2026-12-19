import { describe, expect, it, vi } from 'vitest';
import { URI } from '@foam/core';
import { createMissingNoteCreator } from '../missing-note-creator';

function createAbortSignal() {
  return new AbortController();
}

function makeContext(
  sourceUri: URI,
  rawTarget: string,
  linkRange = {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 12 },
  }
) {
  return {
    sourceUri,
    link: {
      type: 'wikilink' as const,
      rawText: `[[${rawTarget}]]`,
      range: linkRange,
      isEmbed: false,
    },
    linkRange,
    rawTarget,
    linkType: 'wikilink' as const,
    fragment: { section: '', blockId: '' },
  };
}

describe('missing note creator (P05-S1b-B)', () => {
  it('creates note on modal confirm, refreshes workspace, and opens in Live Preview', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createdUri = URI.file('/workspace/new-note.md');
    const events: string[] = [];
    const session = createAbortSignal();

    const creator = createMissingNoteCreator({
      confirmCreate: async displayName => {
        events.push(`confirm:${displayName}`);
        return true;
      },
      createNote: async () => {
        events.push('create');
        return { didCreateFile: true, uri: createdUri };
      },
      refreshWorkspace: async uri => {
        events.push(`refresh:${uri.path}`);
      },
      openNote: async uri => {
        events.push(`open:${uri.path}`);
      },
    });

    const completed = new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(sourceUri, 'new-note'),
        onComplete: status => resolve(status),
      });
    });

    expect(await completed).toBe('created');
    expect(events).toEqual([
      'confirm:new-note',
      'create',
      'refresh:/workspace/new-note.md',
      'open:/workspace/new-note.md',
    ]);
  });

  it('leaves disk untouched and does not open when confirmation is cancelled', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createNote = vi.fn();
    const refreshWorkspace = vi.fn();
    const openNote = vi.fn();
    const session = createAbortSignal();

    const creator = createMissingNoteCreator({
      confirmCreate: async () => false,
      createNote,
      refreshWorkspace,
      openNote,
    });

    const completed = new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(sourceUri, 'cancelled-note'),
        onComplete: status => resolve(status),
      });
    });

    expect(await completed).toBe('cancelled');
    expect(createNote).not.toHaveBeenCalled();
    expect(refreshWorkspace).not.toHaveBeenCalled();
    expect(openNote).not.toHaveBeenCalled();
  });

  it('returns from schedule() immediately even if confirmation stays open >10s', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createdUri = URI.file('/workspace/slow-confirm.md');
    const session = createAbortSignal();
    let resolveConfirm!: (value: boolean) => void;

    const creator = createMissingNoteCreator({
      confirmCreate: () =>
        new Promise<boolean>(resolve => {
          resolveConfirm = resolve;
        }),
      createNote: async () => ({ didCreateFile: true, uri: createdUri }),
      refreshWorkspace: async () => {},
      openNote: async () => {},
    });

    let completedStatus: string | undefined;
    creator.schedule({
      sessionId: 'session-1',
      sessionSignal: session.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(sourceUri, 'slow-confirm'),
      onComplete: status => {
        completedStatus = status;
      },
    });

    // schedule() returned synchronously before confirmation resolved.
    expect(completedStatus).toBeUndefined();

    resolveConfirm(true);
    await vi.waitFor(() => {
      expect(completedStatus).toBe('created');
    });
  });

  it('deduplicates rapid double-clicks on the same link', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createdUri = URI.file('/workspace/dup-click.md');
    const session = createAbortSignal();
    let resolveConfirm!: (value: boolean) => void;
    const confirmCreate = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          resolveConfirm = resolve;
        })
    );
    const createNote = vi.fn(async () => ({
      didCreateFile: true,
      uri: createdUri,
    }));

    const creator = createMissingNoteCreator({
      confirmCreate,
      createNote,
      refreshWorkspace: async () => {},
      openNote: async () => {},
    });

    const statuses: string[] = [];
    const req = {
      sessionId: 'session-1',
      sessionSignal: session.signal,
      sourceVersion: 2,
      isSourceValid: () => true,
      context: makeContext(sourceUri, 'dup-click'),
      onComplete: (status: string) => statuses.push(status),
    };

    creator.schedule(req);
    creator.schedule(req);

    expect(confirmCreate).toHaveBeenCalledTimes(1);
    resolveConfirm(true);
    await vi.waitFor(() => {
      expect(statuses).toEqual(['created']);
    });
    expect(createNote).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent creations targeting the same normalized note key (including Windows case)', async () => {
    const sourceA = URI.file('C:/Workspace/a.md');
    const sourceB = URI.file('c:/Workspace/b.md');
    const createdUri = URI.file('C:/Workspace/Shared-Target.md');
    const sessionA = createAbortSignal();
    const sessionB = createAbortSignal();
    const order: string[] = [];
    let releaseFirst!: (v: boolean) => void;
    let calls = 0;

    const creator = createMissingNoteCreator({
      confirmCreate: () => {
        calls++;
        if (calls === 1) {
          order.push('confirm-1-start');
          return new Promise<boolean>(resolve => {
            releaseFirst = resolve;
          });
        }
        order.push('confirm-2-start');
        return Promise.resolve(true);
      },
      createNote: async () => {
        order.push(`create-${calls}`);
        return { didCreateFile: calls === 1, uri: createdUri };
      },
      refreshWorkspace: async () => {
        order.push(`refresh-${calls}`);
      },
      openNote: async () => {
        order.push(`open-${calls}`);
      },
    });

    const results: string[] = [];
    creator.schedule({
      sessionId: 'session-a',
      sessionSignal: sessionA.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(sourceA, 'Shared-Target'),
      onComplete: s => results.push(s),
    });
    creator.schedule({
      sessionId: 'session-b',
      sessionSignal: sessionB.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(sourceB, 'shared-target'),
      onComplete: s => results.push(s),
    });

    await Promise.resolve();
    expect(order).toEqual(['confirm-1-start']);

    releaseFirst(true);
    await vi.waitFor(() => {
      expect(results).toEqual(['created', 'opened-existing']);
    });
    expect(order).toEqual([
      'confirm-1-start',
      'create-1',
      'refresh-1',
      'open-1',
      'confirm-2-start',
      'create-2',
      'refresh-2',
      'open-2',
    ]);
  });

  it('cancels pending operation when session aborts or source document changes', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createNote = vi.fn();
    const openNote = vi.fn();
    const session = createAbortSignal();
    let triggerSourceChange: (() => void) | undefined;

    const creator = createMissingNoteCreator({
      confirmCreate: async (_name, signal) =>
        new Promise<boolean>(resolve => {
          signal.addEventListener('abort', () => resolve(true), { once: true });
        }),
      createNote,
      refreshWorkspace: async () => {},
      openNote,
    });

    // 1. Source change invalidation
    let valid = true;
    const status1 = new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => valid,
        watchSourceChange: onChange => {
          triggerSourceChange = onChange;
          return () => {
            triggerSourceChange = undefined;
          };
        },
        context: makeContext(sourceUri, 'edited-away'),
        onComplete: resolve,
      });
    });

    valid = false;
    triggerSourceChange?.();
    expect(await status1).toBe('stale');

    // 2. Session abort
    const status2 = new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 2,
        isSourceValid: () => true,
        context: makeContext(sourceUri, 'aborted-session'),
        onComplete: resolve,
      });
    });

    session.abort();
    expect(await status2).toBe('stale');
    expect(createNote).not.toHaveBeenCalled();
    expect(openNote).not.toHaveBeenCalled();
  });

  it('refreshes workspace and opens existing file without overwriting when didCreateFile is false', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const existingUri = URI.file('/workspace/competing.md');
    const session = createAbortSignal();
    const refreshWorkspace = vi.fn(async () => {});
    const openNote = vi.fn(async () => {});

    const creator = createMissingNoteCreator({
      confirmCreate: async () => true,
      createNote: async () => ({ didCreateFile: false, uri: existingUri }),
      refreshWorkspace,
      openNote,
    });

    const status = await new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(sourceUri, 'competing'),
        onComplete: resolve,
      });
    });

    expect(status).toBe('opened-existing');
    expect(refreshWorkspace).toHaveBeenCalledWith(existingUri);
    expect(openNote).toHaveBeenCalledWith(existingUri);
  });

  it('aborts refresh and open when a user edit fires watchSourceChange during createNote, while self-updates without watchSourceChange still open', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const createdUri = URI.file('/workspace/hello-world.md');
    const session = createAbortSignal();
    const refreshWorkspace = vi.fn(async () => {});
    const openNote = vi.fn(async () => {});
    let triggerSourceChange: (() => void) | undefined;
    let sourceValid = true;

    const creator = createMissingNoteCreator({
      confirmCreate: async () => true,
      createNote: async (_ctx, isSourceValid) => {
        expect(isSourceValid()).toBe(true);
        // Simulate self-update (#1327): sourceValid changes, watchSourceChange ignores self-edit.
        sourceValid = false;
        return { didCreateFile: true, uri: createdUri };
      },
      refreshWorkspace,
      openNote,
    });

    const selfStatus = await new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => sourceValid,
        watchSourceChange: onChange => {
          triggerSourceChange = onChange;
          return () => {
            triggerSourceChange = undefined;
          };
        },
        context: makeContext(sourceUri, 'hello'),
        onComplete: resolve,
      });
    });

    expect(selfStatus).toBe('created');
    expect(refreshWorkspace).toHaveBeenCalledTimes(1);
    expect(openNote).toHaveBeenCalledTimes(1);

    // User edit firing watchSourceChange during createNote must abort refresh & open.
    sourceValid = true;
    const userEditCreator = createMissingNoteCreator({
      confirmCreate: async () => true,
      createNote: async () => {
        sourceValid = false;
        triggerSourceChange?.();
        return { didCreateFile: true, uri: createdUri };
      },
      refreshWorkspace,
      openNote,
    });

    const userStatus = await new Promise<string>(resolve => {
      userEditCreator.schedule({
        sessionId: 'session-2',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => sourceValid,
        watchSourceChange: onChange => {
          triggerSourceChange = onChange;
          return () => {
            triggerSourceChange = undefined;
          };
        },
        context: makeContext(sourceUri, 'hello-user-edit'),
        onComplete: resolve,
      });
    });

    expect(userStatus).toBe('stale');
    expect(refreshWorkspace).toHaveBeenCalledTimes(1);
    expect(openNote).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent wikilink [[new]] and relative Markdown [New](./new.md) targets in the same directory', async () => {
    const sourceUri = URI.file('/workspace/notes/source.md');
    const createdUri = URI.file('/workspace/notes/new.md');
    const session = createAbortSignal();
    const order: string[] = [];
    let releaseFirst!: (v: boolean) => void;
    let calls = 0;

    const creator = createMissingNoteCreator({
      confirmCreate: () => {
        calls++;
        if (calls === 1) {
          order.push('confirm-1');
          return new Promise<boolean>(resolve => {
            releaseFirst = resolve;
          });
        }
        order.push('confirm-2');
        return Promise.resolve(true);
      },
      createNote: async () => {
        order.push(`create-${calls}`);
        return { didCreateFile: calls === 1, uri: createdUri };
      },
      refreshWorkspace: async () => {},
      openNote: async () => {},
    });

    const statuses: string[] = [];
    creator.schedule({
      sessionId: 'session-1',
      sessionSignal: session.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(sourceUri, 'new'),
      onComplete: s => statuses.push(s),
    });
    creator.schedule({
      sessionId: 'session-1',
      sessionSignal: session.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: {
        sourceUri,
        link: {
          type: 'link',
          rawText: '[New](./new.md)',
          range: {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 15 },
          },
          isEmbed: false,
        },
        linkRange: {
          start: { line: 1, character: 0 },
          end: { line: 1, character: 15 },
        },
        rawTarget: './new.md',
        linkType: 'link',
        fragment: { section: '', blockId: '' },
      },
      onComplete: s => statuses.push(s),
    });

    await Promise.resolve();
    expect(order).toEqual(['confirm-1']);

    releaseFirst(true);
    await vi.waitFor(() => {
      expect(statuses).toEqual(['created', 'opened-existing']);
    });
    expect(order).toEqual(['confirm-1', 'create-1', 'confirm-2', 'create-2']);
  });

  it('disposes active operations cleanly', async () => {
    const sourceUri = URI.file('/workspace/source.md');
    const session = createAbortSignal();
    const createNote = vi.fn();
    let aborted = false;

    const creator = createMissingNoteCreator({
      confirmCreate: async (_name, signal) =>
        new Promise<boolean>(resolve => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              resolve(false);
            },
            { once: true }
          );
        }),
      createNote,
      refreshWorkspace: async () => {},
      openNote: async () => {},
    });

    const status = new Promise<string>(resolve => {
      creator.schedule({
        sessionId: 'session-1',
        sessionSignal: session.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(sourceUri, 'disposed-note'),
        onComplete: resolve,
      });
    });

    creator.dispose();
    expect(await status).toBe('stale');
    expect(aborted).toBe(true);
    expect(createNote).not.toHaveBeenCalled();
  });
});
