import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { URI } from '@foam/core';
import type { BoundedMarkdownRead } from './note-embed-resolver';

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

async function resolveCanonicalTarget(
  target: string
): Promise<{ path: string; exists: boolean }> {
  try {
    return { path: await realpath(target), exists: true };
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      let current = path.dirname(target);
      while (current && current !== path.dirname(current)) {
        try {
          const canonicalDir = await realpath(current);
          return {
            path: path.join(canonicalDir, path.relative(current, target)),
            exists: false,
          };
        } catch (dirError) {
          if (
            dirError &&
            typeof dirError === 'object' &&
            'code' in dirError &&
            (dirError.code === 'ENOENT' || dirError.code === 'ENOTDIR')
          ) {
            current = path.dirname(current);
            continue;
          }
          throw dirError;
        }
      }
      return { path: target, exists: false };
    }
    throw error;
  }
}

export async function isCanonicalPathWithinRoots(
  uri: URI,
  roots: readonly URI[]
): Promise<boolean> {
  if (uri.scheme !== 'file') {
    return roots.some(
      root =>
        root.scheme === uri.scheme &&
        root.authority === uri.authority &&
        within(root.path, uri.path)
    );
  }
  if (uri.authority) {
    return false;
  }
  const target = path.resolve(uri.toFsPath());
  const localRoots = roots.filter(
    root => root.scheme === 'file' && !root.authority
  );
  if (!localRoots.some(root => within(path.resolve(root.toFsPath()), target))) {
    return false;
  }
  try {
    const resolved = await resolveCanonicalTarget(target);
    const canonicalRoots = (
      await Promise.all(
        localRoots.map(async root => {
          try {
            return await realpath(root.toFsPath());
          } catch {
            return null;
          }
        })
      )
    ).filter((root): root is string => root !== null);
    return canonicalRoots.some(root => within(root, resolved.path));
  } catch {
    return false;
  }
}

/** Closed virtual providers have no bounded-read API and are rejected. */
export async function readBoundedMarkdown(
  uri: URI,
  roots: readonly URI[],
  maxBytes: number
): Promise<BoundedMarkdownRead> {
  if (
    uri.scheme !== 'file' ||
    uri.authority ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1
  ) {
    throw new Error('Bounded Markdown reading is unavailable.');
  }
  const target = path.resolve(uri.toFsPath());
  const localRoots = roots.filter(
    root => root.scheme === 'file' && !root.authority
  );
  if (!localRoots.some(root => within(path.resolve(root.toFsPath()), target))) {
    throw new Error('Target is outside the workspace.');
  }
  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(target);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
      return null;
    throw error;
  }
  const canonicalRoots = await Promise.all(
    localRoots.map(root => realpath(root.toFsPath()))
  );
  if (!canonicalRoots.some(root => within(root, canonicalTarget))) {
    throw new Error('Target is outside the workspace.');
  }
  const handle = await open(canonicalTarget, 'r');
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error('Target is not a file.');
    if (metadata.size > maxBytes) return { oversized: true };
    const bytes = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(
        bytes,
        length,
        bytes.length - length,
        length
      );
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > maxBytes) return { oversized: true };
    return bytes.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}
