import fs from 'node:fs';
import type { Stats } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { PlatformPath } from 'node:path';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DESTINATION_LENGTH,
} from '../shared/protocol';
import type { RpcResponse } from '../shared/protocol';

export { MAX_IMAGE_BYTES } from '../shared/protocol';

export type ImageResolveErrorCode =
  | 'NOT_FOUND'
  | 'OUTSIDE_WORKSPACE'
  | 'UNSUPPORTED_SCHEME'
  | 'UNSUPPORTED_TYPE'
  | 'FILE_TOO_LARGE'
  | 'MALFORMED_DESTINATION'
  | 'HOST_READ_FAILURE';

const messages: Record<ImageResolveErrorCode, string> = {
  NOT_FOUND: 'The image was not found.',
  OUTSIDE_WORKSPACE: 'The image is outside this workspace folder.',
  UNSUPPORTED_SCHEME: 'This image location is not supported.',
  UNSUPPORTED_TYPE: 'This image type is not supported.',
  FILE_TOO_LARGE: 'The image exceeds the size limit.',
  MALFORMED_DESTINATION: 'The image destination is malformed.',
  HOST_READ_FAILURE: 'The image could not be read.',
};

export class ImageResolveError extends Error {
  constructor(readonly code: ImageResolveErrorCode) {
    super(messages[code]);
  }
}

interface LocalUri {
  readonly scheme: string;
  readonly authority?: string;
  readonly fsPath: string;
}

interface WorkspaceFolder {
  readonly uri: LocalUri;
}

/** Compare normalized path segments, including drive and case rules on Windows. */
export function isWithinRoot(
  root: string,
  candidate: string,
  paths: PlatformPath = path
): boolean {
  const relative = paths.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${paths.sep}`) &&
      !paths.isAbsolute(relative))
  );
}

/** Compare the file handle with the path validated before opening it. */
export function verifyOpenedImage(
  realRoot: string,
  realTarget: string,
  checkedRoot: string,
  checkedTarget: string,
  before: Pick<Stats, 'dev' | 'ino'>,
  opened: Pick<Stats, 'dev' | 'ino'>
): void {
  if (
    path.relative(realRoot, checkedRoot) ||
    path.relative(realTarget, checkedTarget) ||
    !isWithinRoot(checkedRoot, checkedTarget) ||
    !before.ino ||
    !opened.ino ||
    before.dev !== opened.dev ||
    before.ino !== opened.ino
  ) {
    throw new ImageResolveError('HOST_READ_FAILURE');
  }
}

export function parseDestination(
  raw: string,
  maxLength = MAX_IMAGE_DESTINATION_LENGTH
): {
  path: string;
  rootRelative: boolean;
} {
  if (!raw || raw.length > maxLength) {
    throw new ImageResolveError('MALFORMED_DESTINATION');
  }
  let destination = raw;
  if (destination.startsWith('<') && destination.endsWith('>')) {
    destination = destination.slice(1, -1);
  }
  const hash = destination.indexOf('#');
  const fragment = hash >= 0 ? destination.slice(hash + 1) : '';
  if (hash >= 0) destination = destination.slice(0, hash);
  if (/^[a-z][a-z\d+.-]*:/i.test(destination)) {
    throw new ImageResolveError('UNSUPPORTED_SCHEME');
  }
  // An encoded separator can change path structure after validation.
  if (/%(?:2f|5c)/i.test(destination)) {
    throw new ImageResolveError('MALFORMED_DESTINATION');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(destination);
    if (fragment) decodeURIComponent(fragment);
  } catch {
    throw new ImageResolveError('MALFORMED_DESTINATION');
  }
  if (
    !decoded ||
    decoded.startsWith('//') ||
    decoded.includes('\\') ||
    Array.from(decoded).some(char => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127;
    }) ||
    /^[a-z][a-z\d+.-]*:/i.test(decoded)
  ) {
    throw new ImageResolveError('MALFORMED_DESTINATION');
  }
  return { path: decoded, rootRelative: decoded.startsWith('/') };
}

type ImageMime = Extract<
  RpcResponse,
  { method: 'image.resolve'; ok: true }
>['result']['mime'];
const mimeByExtension: Record<string, ImageMime> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function hasSignature(bytes: Buffer, mime: string): boolean {
  switch (mime) {
    case 'image/png':
      return (
        bytes.length >= 8 &&
        bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      );
    case 'image/jpeg':
      return (
        bytes.length >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
      );
    case 'image/gif':
      return (
        bytes.length >= 6 &&
        (bytes.toString('ascii', 0, 6) === 'GIF87a' ||
          bytes.toString('ascii', 0, 6) === 'GIF89a')
      );
    case 'image/webp':
      return (
        bytes.length >= 12 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP'
      );
    default:
      return false;
  }
}

/** Recheck the opened file and read at most one byte beyond the accepted size. */
export async function readBoundedImage(handle: FileHandle): Promise<Buffer> {
  const opened = await handle.stat();
  if (!opened.isFile()) throw new ImageResolveError('UNSUPPORTED_TYPE');
  if (opened.size > MAX_IMAGE_BYTES)
    throw new ImageResolveError('FILE_TOO_LARGE');
  const buffer = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      length,
      buffer.length - length,
      length
    );
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (length > MAX_IMAGE_BYTES) throw new ImageResolveError('FILE_TOO_LARGE');
  return buffer.subarray(0, length);
}

/** Host-only resolution. The provider supplies the active document and its folder. */
export async function resolveImageResource(
  documentUri: LocalUri,
  workspaceFolder: WorkspaceFolder | undefined,
  destination: string
): Promise<{ mime: ImageMime; base64: string }> {
  if (
    documentUri.scheme !== 'file' ||
    documentUri.authority ||
    (workspaceFolder &&
      (workspaceFolder.uri.scheme !== 'file' || workspaceFolder.uri.authority))
  ) {
    throw new ImageResolveError('UNSUPPORTED_SCHEME');
  }
  if (!workspaceFolder) throw new ImageResolveError('OUTSIDE_WORKSPACE');

  const root = path.resolve(workspaceFolder.uri.fsPath);
  const documentPath = path.resolve(documentUri.fsPath);
  if (!isWithinRoot(root, documentPath)) {
    throw new ImageResolveError('OUTSIDE_WORKSPACE');
  }
  const parsed = parseDestination(destination);
  const candidate = parsed.rootRelative
    ? path.resolve(root, `.${parsed.path}`)
    : path.resolve(path.dirname(documentPath), parsed.path);
  if (!isWithinRoot(root, candidate)) {
    throw new ImageResolveError('OUTSIDE_WORKSPACE');
  }
  const mime = mimeByExtension[path.extname(candidate).toLowerCase()];
  if (!mime) throw new ImageResolveError('UNSUPPORTED_TYPE');

  try {
    const [realRoot, realTarget] = await Promise.all([
      realpath(root),
      realpath(candidate),
    ]);
    if (!isWithinRoot(realRoot, realTarget)) {
      throw new ImageResolveError('OUTSIDE_WORKSPACE');
    }
    const metadata = await stat(realTarget);
    if (!metadata.isFile()) throw new ImageResolveError('UNSUPPORTED_TYPE');
    if (metadata.size > MAX_IMAGE_BYTES)
      throw new ImageResolveError('FILE_TOO_LARGE');
    const handle = await open(
      realTarget,
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0)
    );
    let bytes: Buffer;
    try {
      const [opened, checkedRoot, checkedTarget] = await Promise.all([
        handle.stat(),
        realpath(root),
        realpath(realTarget),
      ]);
      verifyOpenedImage(
        realRoot,
        realTarget,
        checkedRoot,
        checkedTarget,
        metadata,
        opened
      );
      bytes = await readBoundedImage(handle);
    } finally {
      await handle.close();
    }
    if (!hasSignature(bytes, mime))
      throw new ImageResolveError('UNSUPPORTED_TYPE');
    return { mime, base64: bytes.toString('base64') };
  } catch (error) {
    if (error instanceof ImageResolveError) throw error;
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      throw new ImageResolveError('NOT_FOUND');
    }
    throw new ImageResolveError('HOST_READ_FAILURE');
  }
}
