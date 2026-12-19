import { describe, expect, test, vi } from 'vitest';
import type { DocumentRevision, TextRange } from '../shared/protocol';
import { createLinkOpenRequester, createRevealBuffer } from './main';

describe('webview lifecycle race guards (P06-S3)', () => {
  test('link.open waits for synced revision instead of dropping clicks during in-flight edits', async () => {
    let waiterResolve:
      | ((rev: DocumentRevision | undefined) => void)
      | undefined;
    const synced: DocumentRevision = { documentId: 'doc-1', version: 4 };
    const waitForSyncedRevision = vi.fn(
      (_signal: AbortSignal) =>
        new Promise<DocumentRevision | undefined>(resolve => {
          waiterResolve = resolve;
        })
    );
    const sendLinkOpen = vi.fn(async () => ({ status: 'opened' }));

    const requestLinkOpen = createLinkOpenRequester({
      isDisposed: () => false,
      getCurrentRevision: () => undefined,
      waitForSyncedRevision,
      sendLinkOpen,
    });

    const first = requestLinkOpen({ line: 2, character: 5 });
    expect(waitForSyncedRevision).toHaveBeenCalledTimes(1);
    expect(sendLinkOpen).not.toHaveBeenCalled();

    waiterResolve?.(synced);
    await first;

    expect(sendLinkOpen).toHaveBeenCalledTimes(1);
    expect(sendLinkOpen).toHaveBeenCalledWith(synced, {
      line: 2,
      character: 5,
    });
  });

  test('link.open supersedes an earlier waiting click when a newer click arrives', async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(rev: DocumentRevision | undefined) => void> = [];
    const sendLinkOpen = vi.fn(async () => ({ status: 'opened' }));

    const requestLinkOpen = createLinkOpenRequester({
      isDisposed: () => false,
      getCurrentRevision: () => undefined,
      waitForSyncedRevision: signal => {
        signals.push(signal);
        return new Promise(resolve => resolvers.push(resolve));
      },
      sendLinkOpen,
    });

    const first = requestLinkOpen({ line: 1, character: 2 });
    const second = requestLinkOpen({ line: 3, character: 4 });

    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    const rev: DocumentRevision = { documentId: 'doc-1', version: 5 };
    resolvers[0](rev);
    resolvers[1](rev);
    await Promise.all([first, second]);

    expect(sendLinkOpen).toHaveBeenCalledTimes(1);
    expect(sendLinkOpen).toHaveBeenCalledWith(rev, { line: 3, character: 4 });
  });

  test('link.open does not send when disposed before revision settles', async () => {
    let disposed = false;
    let waiterResolve:
      | ((rev: DocumentRevision | undefined) => void)
      | undefined;
    const sendLinkOpen = vi.fn(async () => ({ status: 'opened' }));

    const requestLinkOpen = createLinkOpenRequester({
      isDisposed: () => disposed,
      getCurrentRevision: () => undefined,
      waitForSyncedRevision: () =>
        new Promise(resolve => {
          waiterResolve = resolve;
        }),
      sendLinkOpen,
    });

    const pending = requestLinkOpen({ line: 0, character: 1 });
    disposed = true;
    waiterResolve?.({ documentId: 'doc-1', version: 2 });
    await pending;

    expect(sendLinkOpen).not.toHaveBeenCalled();
  });

  test('editor.reveal arriving before sync.initialize is buffered and latest reveal wins on flush', () => {
    let currentRevision: DocumentRevision | undefined;
    let disposed = false;
    const applied: TextRange[] = [];
    const buffer = createRevealBuffer({
      isDisposed: () => disposed,
      getCurrentRevision: () => currentRevision,
      applyReveal: range => {
        applied.push(range);
      },
    });

    const rev1: DocumentRevision = { documentId: 'doc-1', version: 1 };
    const r1: TextRange = {
      start: { line: 5, character: 0 },
      end: { line: 5, character: 10 },
    };
    const r2: TextRange = {
      start: { line: 20, character: 2 },
      end: { line: 22, character: 4 },
    };

    buffer.handleReveal({ revision: rev1, range: r1 });
    buffer.handleReveal({ revision: rev1, range: r2 });
    expect(applied).toEqual([]);

    currentRevision = rev1;
    buffer.flush();
    expect(applied).toEqual([r2]);

    // Subsequent flush is a no-op
    buffer.flush();
    expect(applied).toEqual([r2]);

    // Mismatched revision is ignored
    buffer.handleReveal({
      revision: { documentId: 'doc-1', version: 99 },
      range: r1,
    });
    expect(applied).toEqual([r2]);

    // Disposed session drops pending reveal
    currentRevision = undefined;
    buffer.handleReveal({ revision: rev1, range: r1 });
    disposed = true;
    currentRevision = rev1;
    buffer.flush();
    expect(applied).toEqual([r2]);
  });
});
