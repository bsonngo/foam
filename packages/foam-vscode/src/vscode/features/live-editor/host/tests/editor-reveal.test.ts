import { describe, expect, it } from 'vitest';
import { URI } from '@foam/core';
import type { TextRange } from '../../shared/protocol';
import { createRevealCoordinator } from '../editor-reveal';
import type { RevealSessionHandle } from '../editor-reveal';

const targetRange: TextRange = {
  start: { line: 4, character: 0 },
  end: { line: 4, character: 12 },
};

const otherRange: TextRange = {
  start: { line: 9, character: 0 },
  end: { line: 9, character: 8 },
};

describe('editor reveal coordinator (P05-S1b-A)', () => {
  it('reveals in an ordinary TextEditor via openInVsCode and clears pending reveal', async () => {
    const uri = URI.file('/workspace/target.md');
    const calls: Array<{ uri: URI; range?: TextRange }> = [];
    const coordinator = createRevealCoordinator({
      openInVsCode: async (target, range) => {
        calls.push({ uri: target, range });
      },
      isOpenInTextEditor: () => true,
    });

    await coordinator.openAndReveal(uri, targetRange);
    expect(calls).toEqual([{ uri, range: targetRange }]);

    // Opening the same URI later as a Custom Editor must NOT replay the old reveal.
    const revealed: TextRange[] = [];
    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    coordinator.registerSession(uri, session);
    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([]);
  });

  it('reveals directly in an already-open ready Custom Editor without calling openInVsCode', async () => {
    const uri = URI.file('/workspace/target.md');
    let openCalls = 0;
    let panelRevealed = 0;
    const revealed: TextRange[] = [];
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {
        openCalls++;
      },
    });

    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {
        panelRevealed++;
      },
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    const dispose = coordinator.registerSession(uri, session);

    await coordinator.openAndReveal(uri, targetRange);

    expect(openCalls).toBe(0);
    expect(panelRevealed).toBe(1);
    expect(revealed).toEqual([targetRange]);
    dispose();
  });

  it('queues pending reveal when an existing Custom Editor is not yet ready and delivers on session.ready', async () => {
    const uri = URI.file('/workspace/target.md');
    let ready = false;
    let panelRevealed = 0;
    const revealed: TextRange[] = [];
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {},
    });

    const session: RevealSessionHandle = {
      isReady: () => ready,
      revealPanel: () => {
        panelRevealed++;
      },
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    coordinator.registerSession(uri, session);

    await coordinator.openAndReveal(uri, targetRange);
    expect(panelRevealed).toBe(1);
    expect(revealed).toEqual([]);

    ready = true;
    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([targetRange]);

    // Second ready notification does not duplicate delivery.
    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([targetRange]);
  });

  it('delivers pending reveal to a newly opened Custom Editor once session.ready completes', async () => {
    const uri = URI.file('/workspace/new-target.md');
    const revealed: TextRange[] = [];
    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    const coordinator = createRevealCoordinator({
      openInVsCode: async target => {
        coordinator.registerSession(target, session);
      },
    });

    await coordinator.openAndReveal(uri, targetRange);
    expect(revealed).toEqual([]);

    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([targetRange]);
  });

  it('clears stale pending reveal on repeated opens of the same URI', async () => {
    const uri = URI.file('/workspace/target.md');
    const revealed: TextRange[] = [];
    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {},
    });

    // First open requests targetRange, then a second open requests no fragment.
    await coordinator.openAndReveal(uri, targetRange);
    await coordinator.openAndReveal(uri, undefined);

    coordinator.registerSession(uri, session);
    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([]);

    // Replacing pending reveal with a newer range delivers only the newer range.
    const uri2 = URI.file('/workspace/target2.md');
    await coordinator.openAndReveal(uri2, targetRange);
    await coordinator.openAndReveal(uri2, otherRange);
    coordinator.registerSession(uri2, session);
    coordinator.onSessionReady(uri2, session);
    expect(revealed).toEqual([otherRange]);
  });

  it('drops expired pending reveals and clears state on error or disposal', async () => {
    const uri = URI.file('/workspace/target.md');
    let now = 1_000;
    const revealed: TextRange[] = [];
    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {},
      now: () => now,
      ttlMs: 5_000,
    });

    await coordinator.openAndReveal(uri, targetRange);
    now += 6_000;
    coordinator.registerSession(uri, session);
    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([]);

    // Disposal clears pending reveals and sessions.
    const uri2 = URI.file('/workspace/target2.md');
    await coordinator.openAndReveal(uri2, targetRange);
    coordinator.dispose();
    coordinator.onSessionReady(uri2, session);
    expect(revealed).toEqual([]);
  });

  it('queues pending reveal when revealing a hidden background Custom Editor whose webview must reload', async () => {
    const uri = URI.file('/workspace/target.md');
    let visible = false;
    const revealed: TextRange[] = [];
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {},
    });

    const session: RevealSessionHandle = {
      isReady: () => visible,
      revealPanel: () => {
        // VS Code flips panel.visible synchronously before the reloaded webview sends session.ready.
        visible = true;
      },
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    coordinator.registerSession(uri, session);

    await coordinator.openAndReveal(uri, targetRange);
    expect(revealed).toEqual([]);

    coordinator.onSessionReady(uri, session);
    expect(revealed).toEqual([targetRange]);
  });

  it('tracks session registration with hasSession (including Windows drive-letter case) and clears on unregister or dispose', () => {
    const uri = URI.file('C:/Workspace/target.md');
    const sameDriveLower = URI.file('c:/Workspace/target.md');
    const coordinator = createRevealCoordinator({
      openInVsCode: async () => {},
    });
    const session: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: () => true,
    };

    expect(coordinator.hasSession(uri)).toBe(false);

    const dispose = coordinator.registerSession(uri, session);
    expect(coordinator.hasSession(uri)).toBe(true);
    expect(coordinator.hasSession(sameDriveLower)).toBe(true);

    dispose();
    expect(coordinator.hasSession(uri)).toBe(false);

    coordinator.registerSession(uri, session);
    expect(coordinator.hasSession(uri)).toBe(true);
    coordinator.dispose();
    expect(coordinator.hasSession(uri)).toBe(false);
  });

  it('opens without range and forwards viewColumn only when no session exists', async () => {
    const newUri = URI.file('/workspace/new.md');
    const existingUri = URI.file('/workspace/existing.md');
    const calls: Array<{
      uri: URI;
      range?: TextRange;
      viewColumn?: number;
    }> = [];
    const revealed: TextRange[] = [];
    let panelRevealed = 0;

    const coordinator = createRevealCoordinator({
      openInVsCode: async (target, range, viewColumn) => {
        calls.push({ uri: target, range, viewColumn });
      },
    });

    // No session yet, no range, explicit viewColumn = 1 -> forwards viewColumn = 1 and queues nothing.
    await coordinator.openAndReveal(newUri, undefined, 1);
    expect(calls).toEqual([{ uri: newUri, range: undefined, viewColumn: 1 }]);

    const newSession: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {},
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    coordinator.registerSession(newUri, newSession);
    coordinator.onSessionReady(newUri, newSession);
    expect(revealed).toEqual([]);

    // Existing session + viewColumn = 1 -> reveals existing panel without calling openInVsCode.
    const existingSession: RevealSessionHandle = {
      isReady: () => true,
      revealPanel: () => {
        panelRevealed++;
      },
      sendReveal: range => {
        revealed.push(range);
        return true;
      },
    };
    coordinator.registerSession(existingUri, existingSession);
    await coordinator.openAndReveal(existingUri, undefined, 1);
    expect(panelRevealed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(revealed).toEqual([]);
  });
});
