import { URI } from '@foam/core';
import { afterEach, expect, test, vi } from 'vitest';
import { createEmbedInvalidation } from '../embed-invalidation';

const target = URI.file('/workspace/target.md');
const other = URI.file('/workspace/other.md');
afterEach(() => vi.useRealTimers());

test('coalesces dirty edits, undo/redo and saves for every subscription to the same target', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  session.track('note')(target);
  session.track('heading')(target.with({ fragment: 'Heading' }));
  session.track('block')(target.with({ fragment: '^block' }));
  session.track('unrelated')(other);
  session.changed(other);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['unrelated']);
  send.mockClear();
  session.changed(target);
  session.changed(target);
  session.changed(target);
  expect(send).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['note', 'heading', 'block']);
});

test('retries missing targets on index membership changes and drops disposed notifications', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  session.track('missing')(undefined);
  session.track('resolved')(target);
  session.changed(other);
  vi.runAllTimers();
  expect(send).not.toHaveBeenCalled();
  session.membershipChanged();
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['missing', 'resolved']);
  session.changed(target);
  session.dispose();
  session.membershipChanged();
  vi.runAllTimers();
  expect(send).toHaveBeenCalledTimes(1);
});

test('covers changes during a pending resolution and ignores older dependency results', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  const stale = session.track('embed');
  const latest = session.track('embed');
  session.changed(target);
  latest(target);
  stale(other);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['embed']);
  send.mockClear();
  session.changed(other);
  vi.runAllTimers();
  expect(send).not.toHaveBeenCalled();
});

test('releases one subscription without invalidating other active embeds', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  session.track('removed')(target);
  session.track('active')(target);

  session.untrack('removed');
  session.changed(target);
  vi.runAllTimers();

  expect(send).toHaveBeenCalledExactlyOnceWith(['active']);
});

test('does not restore a released subscription when its pending resolver completes', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  const finish = session.track('pending');

  session.untrack('pending');
  finish(target);
  session.changed(target);
  vi.runAllTimers();

  expect(send).not.toHaveBeenCalled();
});

test('repeated mount and unmount stays bounded and preserves renamed target invalidation', () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const session = createEmbedInvalidation(send);
  for (let index = 0; index < 600; index++) {
    session.track(`embed-${index}`)(target);
    session.untrack(`embed-${index}`);
  }

  session.track('old-target')(target);
  session.changed(target);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['old-target']);

  send.mockClear();
  session.untrack('old-target');
  session.track('renamed-target')(other);
  session.changed(target);
  vi.runAllTimers();
  expect(send).not.toHaveBeenCalled();
  session.changed(other);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith(['renamed-target']);
});
