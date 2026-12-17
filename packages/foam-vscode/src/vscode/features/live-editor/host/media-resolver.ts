import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_DESTINATION_LENGTH,
} from '../shared/protocol';
import type { MediaMime, MediaResult } from '../shared/protocol';
import {
  ImageResolveError,
  isWithinRoot,
  parseDestination,
} from './image-resolver';
import { MediaResolveError } from './media-errors';
import { matchesMediaSignature } from './media-signatures';

interface LocalUri {
  readonly scheme: string;
  readonly authority?: string;
  readonly fsPath: string;
}

const mimeByExtension: ReadonlyMap<string, MediaMime> = new Map([
  ['.mp4', 'video/mp4'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
]);

export async function readBoundedMedia(
  handle: Pick<FileHandle, 'stat' | 'read'>,
  signal: AbortSignal
): Promise<Buffer<ArrayBuffer>> {
  signal.throwIfAborted();
  const metadata = await handle.stat();
  if (!metadata.isFile()) throw new MediaResolveError('UNSUPPORTED_TYPE');
  if (metadata.size > MAX_MEDIA_BYTES)
    throw new MediaResolveError('FILE_TOO_LARGE');
  const data = Buffer.from(new ArrayBuffer(metadata.size));
  let offset = 0;
  while (offset < data.length) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(
      data,
      offset,
      Math.min(64 * 1024, data.length - offset),
      offset
    );
    if (!bytesRead) throw new MediaResolveError('FILE_CHANGED');
    offset += bytesRead;
  }
  signal.throwIfAborted();
  const { bytesRead: extra } = await handle.read(Buffer.alloc(1), 0, 1, offset);
  const after = await handle.stat();
  signal.throwIfAborted();
  if (after.size > MAX_MEDIA_BYTES || (extra && offset === MAX_MEDIA_BYTES)) {
    throw new MediaResolveError('FILE_TOO_LARGE');
  }
  if (
    extra ||
    after.size !== metadata.size ||
    after.mtimeMs !== metadata.mtimeMs ||
    after.ctimeMs !== metadata.ctimeMs
  )
    throw new MediaResolveError('FILE_CHANGED');
  return data;
}

function isLocal(uri: LocalUri): boolean {
  return uri.scheme === 'file' && !uri.authority;
}

// Overlapping roots own their own subtree. An ancestor of the document's root
// does not take ownership of that root's media.
function isInOtherRoot(root: string, target: string, other: string): boolean {
  return !isWithinRoot(other, root) && isWithinRoot(other, target);
}

export async function resolveMediaResource(
  document: LocalUri,
  folder: LocalUri | undefined,
  otherFolders: readonly LocalUri[],
  destination: string,
  signal: AbortSignal
): Promise<MediaResult> {
  try {
    signal.throwIfAborted();
    if (!isLocal(document) || (folder && !isLocal(folder))) {
      throw new MediaResolveError('UNSUPPORTED_SCHEME');
    }
    if (!folder) throw new MediaResolveError('OUTSIDE_WORKSPACE');
    const parsed = parseDestination(destination, MAX_MEDIA_DESTINATION_LENGTH);
    // Colons in Windows paths can select an alternate data stream or a drive.
    if (parsed.path.includes(':'))
      throw new MediaResolveError('MALFORMED_DESTINATION');
    const root = path.resolve(folder.fsPath);
    const doc = path.resolve(document.fsPath);
    const target = parsed.rootRelative
      ? path.resolve(root, `.${parsed.path}`)
      : path.resolve(path.dirname(doc), parsed.path);
    const otherRoots = otherFolders
      .filter(isLocal)
      .map(uri => path.resolve(uri.fsPath));
    if (
      !isWithinRoot(root, doc) ||
      !isWithinRoot(root, target) ||
      otherRoots.some(other => isInOtherRoot(root, target, other))
    ) {
      throw new MediaResolveError('OUTSIDE_WORKSPACE');
    }
    const mime = mimeByExtension.get(path.extname(target).toLowerCase());
    if (!mime) throw new MediaResolveError('UNSUPPORTED_TYPE');
    const [realRoot, realTarget] = await Promise.all([
      realpath(root),
      realpath(target),
    ]);
    if (!isWithinRoot(realRoot, realTarget))
      throw new MediaResolveError('OUTSIDE_WORKSPACE');
    for (const other of otherRoots) {
      signal.throwIfAborted();
      const canonical = await realpath(other).catch((error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
      if (canonical && isInOtherRoot(realRoot, realTarget, canonical)) {
        throw new MediaResolveError('OUTSIDE_WORKSPACE');
      }
    }
    const before = await stat(realTarget);
    if (!before.isFile()) throw new MediaResolveError('UNSUPPORTED_TYPE');
    if (before.size > MAX_MEDIA_BYTES)
      throw new MediaResolveError('FILE_TOO_LARGE');
    signal.throwIfAborted();
    const handle = await open(
      realTarget,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0)
    );
    try {
      const [opened, checkedRoot, checkedTarget] = await Promise.all([
        handle.stat(),
        realpath(root),
        realpath(realTarget),
      ]);
      if (
        path.relative(realRoot, checkedRoot) ||
        path.relative(realTarget, checkedTarget) ||
        before.dev !== opened.dev ||
        before.ino !== opened.ino
      ) {
        throw new MediaResolveError('FILE_CHANGED');
      }
      const data = await readBoundedMedia(handle, signal);
      if (!matchesMediaSignature(data, mime))
        throw new MediaResolveError('UNSUPPORTED_TYPE');
      return { mime, bytes: data.buffer };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (signal.aborted) throw new MediaResolveError('CANCELLED');
    if (error instanceof MediaResolveError) throw error;
    if (
      error instanceof ImageResolveError &&
      (error.code === 'MALFORMED_DESTINATION' ||
        error.code === 'UNSUPPORTED_SCHEME')
    ) {
      throw new MediaResolveError(error.code);
    }
    if (isMissing(error)) throw new MediaResolveError('NOT_FOUND');
    throw new MediaResolveError('HOST_READ_FAILURE');
  }
}

function isMissing(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
