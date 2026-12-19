import { describe, expect, it, vi } from 'vitest';
import { createMarkdownParser, FoamWorkspace, URI } from '@foam/core';
import type { Resource } from '@foam/core';
import type { LinkOpenStatus } from '../../shared/protocol';
import type { AmbiguousLinkContext } from '../link-navigator';
import {
  buildAmbiguousLinkItems,
  createAmbiguousLinkPicker,
  formatAmbiguousCandidateDescription,
} from '../ambiguous-link-picker';
import type { AmbiguousLinkPickItem } from '../ambiguous-link-picker';

function createNote(
  parser: ReturnType<typeof createMarkdownParser>,
  uri: URI,
  content: string
): Resource {
  return parser.parse(uri, content);
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContext(
  sourceUri: URI,
  candidates: Resource[],
  openCandidate: AmbiguousLinkContext['openCandidate'],
  rawTarget = 'p05-s1b-c-dup',
  line = 0
): AmbiguousLinkContext {
  return {
    sourceUri,
    linkRange: {
      start: { line, character: 0 },
      end: { line, character: rawTarget.length + 4 },
    },
    rawTarget,
    fragment: { section: '', blockId: '' },
    candidates,
    openCandidate,
  };
}

describe('ambiguous link picker (P05-S1b-C)', () => {
  it('formats distinguishing relative paths for single-root, multi-root, and colliding multi-root folder names', () => {
    const parser = createMarkdownParser();

    const singleRoot = URI.file('/workspace');
    const singleWs = new FoamWorkspace([singleRoot], '.md');
    const alpha = createNote(
      parser,
      singleRoot.joinPath('alpha/p05-s1b-c-dup.md'),
      '# Shared Title'
    );
    const beta = createNote(
      parser,
      singleRoot.joinPath('beta/p05-s1b-c-dup.md'),
      '# Shared Title'
    );
    singleWs.set(alpha);
    singleWs.set(beta);

    const singleItems = buildAmbiguousLinkItems([alpha, beta], singleWs);
    expect(singleItems.map(i => i.description)).toEqual([
      'alpha/p05-s1b-c-dup.md',
      'beta/p05-s1b-c-dup.md',
    ]);
    expect(singleItems[0].label).toContain('Shared Title');

    // Multi-root with distinct root names
    const rootA = URI.file('/projects/docs-a');
    const rootB = URI.file('/projects/docs-b');
    const multiWs = new FoamWorkspace([rootA, rootB], '.md');
    const inA = createNote(parser, rootA.joinPath('p05-s1b-c-dup.md'), '# A');
    const inB = createNote(parser, rootB.joinPath('p05-s1b-c-dup.md'), '# B');
    multiWs.set(inA);
    multiWs.set(inB);

    expect(formatAmbiguousCandidateDescription(inA.uri, multiWs)).toBe(
      'docs-a/p05-s1b-c-dup.md'
    );
    expect(formatAmbiguousCandidateDescription(inB.uri, multiWs)).toBe(
      'docs-b/p05-s1b-c-dup.md'
    );

    // Multi-root with colliding root folder basenames ("notes" and "notes")
    const collideA = URI.file('/work/client-a/notes');
    const collideB = URI.file('/work/client-b/notes');
    const collideWs = new FoamWorkspace([collideA, collideB], '.md');
    const colInA = createNote(
      parser,
      collideA.joinPath('p05-s1b-c-dup.md'),
      '# A'
    );
    const colInB = createNote(
      parser,
      collideB.joinPath('p05-s1b-c-dup.md'),
      '# B'
    );
    collideWs.set(colInA);
    collideWs.set(colInB);

    const descA = formatAmbiguousCandidateDescription(colInA.uri, collideWs);
    const descB = formatAmbiguousCandidateDescription(colInB.uri, collideWs);
    expect(descA).not.toBe(descB);
    expect(descA).toContain('client-a/notes');
    expect(descB).toContain('client-b/notes');
  });

  it('opens the selected candidate even when QuickPick stays open longer than 10 seconds, and remains silent on cancel', async () => {
    vi.useFakeTimers();
    try {
      const root = URI.file('/workspace');
      const parser = createMarkdownParser();
      const ws = new FoamWorkspace([root], '.md');
      const noteA = createNote(
        parser,
        root.joinPath('a/p05-s1b-c-long.md'),
        '# A'
      );
      const noteB = createNote(
        parser,
        root.joinPath('b/p05-s1b-c-long.md'),
        '# B'
      );
      ws.set(noteA);
      ws.set(noteB);

      const opened: URI[] = [];
      const deferred = createDeferred<AmbiguousLinkPickItem | undefined>();
      const done = createDeferred<LinkOpenStatus | 'cancelled'>();
      let capturedOptions:
        | { placeHolder: string; matchOnDescription: true }
        | undefined;

      const picker = createAmbiguousLinkPicker({
        workspace: ws,
        showPicker: async (items, options) => {
          capturedOptions = options;
          const result = await deferred.promise;
          return result ?? undefined;
        },
      });

      const sessionAbort = new AbortController();
      picker.schedule({
        sessionId: 'session-1',
        sessionSignal: sessionAbort.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(
          root.joinPath('src.md'),
          [noteA, noteB],
          async uri => {
            opened.push(uri);
            return 'opened';
          }
        ),
        onComplete: status => done.resolve(status),
      });

      // Advance well beyond the 10-second RPC timeout.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(capturedOptions?.matchOnDescription).toBe(true);
      expect(opened).toEqual([]);

      deferred.resolve({
        label: '$(file) B',
        description: 'b/p05-s1b-c-long.md',
        uri: noteB.uri,
      });
      expect(await done.promise).toBe('opened');
      expect(opened.map(u => u.path)).toEqual([
        '/workspace/b/p05-s1b-c-long.md',
      ]);

      // User cancellation must be silent and perform no navigation.
      const cancelDone = createDeferred<LinkOpenStatus | 'cancelled'>();
      const picker2 = createAmbiguousLinkPicker({
        workspace: ws,
        showPicker: async () => undefined,
      });
      picker2.schedule({
        sessionId: 'session-1',
        sessionSignal: sessionAbort.signal,
        sourceVersion: 1,
        isSourceValid: () => true,
        context: makeContext(
          root.joinPath('src.md'),
          [noteA, noteB],
          async uri => {
            opened.push(uri);
            return 'opened';
          }
        ),
        onComplete: status => cancelDone.resolve(status),
      });
      expect(await cancelDone.promise).toBe('cancelled');
      expect(opened).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deduplicates repeated clicks on the same link and replaces/isolates cleanup for a different link', async () => {
    const root = URI.file('/workspace');
    const parser = createMarkdownParser();
    const ws = new FoamWorkspace([root], '.md');
    const noteA = createNote(parser, root.joinPath('a/dup.md'), '# A');
    const noteB = createNote(parser, root.joinPath('b/dup.md'), '# B');
    ws.set(noteA);
    ws.set(noteB);

    const pickPromises: Array<{
      deferred: ReturnType<
        typeof createDeferred<AmbiguousLinkPickItem | undefined>
      >;
      signal: AbortSignal;
    }> = [];
    const opened: string[] = [];

    const picker = createAmbiguousLinkPicker({
      workspace: ws,
      showPicker: (_items, _options, signal) => {
        const deferred = createDeferred<AmbiguousLinkPickItem | undefined>();
        pickPromises.push({ deferred, signal });
        return deferred.promise;
      },
    });

    const sessionAbort = new AbortController();
    const sourceUri = root.joinPath('src.md');

    // First click + repeated identical click -> deduplicated to 1 picker
    const ctx1 = makeContext(
      sourceUri,
      [noteA, noteB],
      async uri => {
        opened.push(`op1:${uri.path}`);
        return 'opened';
      },
      'dup',
      0
    );
    picker.schedule({
      sessionId: 's1',
      sessionSignal: sessionAbort.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: ctx1,
    });
    picker.schedule({
      sessionId: 's1',
      sessionSignal: sessionAbort.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: ctx1,
    });
    expect(pickPromises).toHaveLength(1);

    // Click on a different link replaces active picker and aborts op1
    const op2Done = createDeferred<LinkOpenStatus | 'cancelled'>();
    const ctx2 = makeContext(
      sourceUri,
      [noteA, noteB],
      async uri => {
        opened.push(`op2:${uri.path}`);
        return 'opened';
      },
      'other',
      2
    );
    picker.schedule({
      sessionId: 's1',
      sessionSignal: sessionAbort.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: ctx2,
      onComplete: s => op2Done.resolve(s),
    });
    expect(pickPromises).toHaveLength(2);
    expect(pickPromises[0].signal.aborted).toBe(true);
    expect(pickPromises[1].signal.aborted).toBe(false);

    // Late result from superseded op1 must NOT navigate and must NOT clear op2
    pickPromises[0].deferred.resolve({
      label: '$(file) A',
      description: 'a/dup.md',
      uri: noteA.uri,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(opened).toEqual([]);

    // Now op2 resolves and succeeds cleanly
    pickPromises[1].deferred.resolve({
      label: '$(file) B',
      description: 'b/dup.md',
      uri: noteB.uri,
    });
    expect(await op2Done.promise).toBe('opened');
    expect(opened).toEqual(['op2:/workspace/b/dup.md']);
  });

  it('cancels on session disposal and on source mutation, and handles picker/navigation exceptions without unhandled rejections', async () => {
    const root = URI.file('/workspace');
    const parser = createMarkdownParser();
    const ws = new FoamWorkspace([root], '.md');
    const noteA = createNote(parser, root.joinPath('a/dup.md'), '# A');
    const noteB = createNote(parser, root.joinPath('b/dup.md'), '# B');
    ws.set(noteA);
    ws.set(noteB);

    const opened: URI[] = [];
    let currentSignal: AbortSignal | undefined;
    let currentDeferred = createDeferred<AmbiguousLinkPickItem | undefined>();
    const errors: unknown[] = [];

    const picker = createAmbiguousLinkPicker({
      workspace: ws,
      showPicker: (_items, _options, signal) => {
        currentSignal = signal;
        return currentDeferred.promise;
      },
      onError: err => errors.push(err),
    });

    // 1. Session disposal cancels picker and blocks late resolution
    const session1 = new AbortController();
    const done1 = createDeferred<LinkOpenStatus | 'cancelled'>();
    picker.schedule({
      sessionId: 's1',
      sessionSignal: session1.signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(root.joinPath('src.md'), [noteA, noteB], async u => {
        opened.push(u);
        return 'opened';
      }),
      onComplete: s => done1.resolve(s),
    });
    session1.abort();
    expect(currentSignal?.aborted).toBe(true);
    currentDeferred.resolve({
      label: '$(file) A',
      description: 'a/dup.md',
      uri: noteA.uri,
    });
    expect(await done1.promise).toBe('stale');
    expect(opened).toEqual([]);

    // 2. Source mutation cancels picker via watchSourceChange and blocks navigation
    currentDeferred = createDeferred<AmbiguousLinkPickItem | undefined>();
    const session2 = new AbortController();
    let triggerSourceChange: (() => void) | undefined;
    let watcherDisposed = false;
    let versionValid = true;
    const done2 = createDeferred<LinkOpenStatus | 'cancelled'>();
    picker.schedule({
      sessionId: 's2',
      sessionSignal: session2.signal,
      sourceVersion: 1,
      isSourceValid: () => versionValid,
      watchSourceChange: onChange => {
        triggerSourceChange = onChange;
        return () => {
          watcherDisposed = true;
        };
      },
      context: makeContext(root.joinPath('src.md'), [noteA, noteB], async u => {
        opened.push(u);
        return 'opened';
      }),
      onComplete: s => done2.resolve(s),
    });
    versionValid = false;
    triggerSourceChange?.();
    expect(currentSignal?.aborted).toBe(true);
    currentDeferred.resolve({
      label: '$(file) A',
      description: 'a/dup.md',
      uri: noteA.uri,
    });
    expect(await done2.promise).toBe('stale');
    expect(watcherDisposed).toBe(true);
    expect(opened).toEqual([]);

    // 3. Picker throwing an exception is caught cleanly
    const done3 = createDeferred<LinkOpenStatus | 'cancelled'>();
    const throwingPicker = createAmbiguousLinkPicker({
      workspace: ws,
      showPicker: async () => {
        throw new Error('QuickPick failed');
      },
      onError: err => errors.push(err),
    });
    throwingPicker.schedule({
      sessionId: 's3',
      sessionSignal: new AbortController().signal,
      sourceVersion: 1,
      isSourceValid: () => true,
      context: makeContext(root.joinPath('src.md'), [noteA, noteB], async u => {
        opened.push(u);
        return 'opened';
      }),
      onComplete: s => done3.resolve(s),
    });
    expect(await done3.promise).toBe('error');
    expect(errors).toHaveLength(1);
    expect(opened).toEqual([]);
  });
});
