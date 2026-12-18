import { mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MAX_IMAGE_BYTES, MAX_MEDIA_BYTES } from '../shared/protocol';
import type {
  MediaMime,
  MediaSaveParams,
  MediaSaveResult,
} from '../shared/protocol';
// Avoid `./image-resolver` so esbuild web-extension aliasing does not swap it out.
import { hasSignature, isWithinRoot } from '../host/image-resolver';
import { matchesMediaSignature } from './media-signatures';

interface LocalUri {
  readonly scheme: string;
  readonly authority?: string;
  readonly fsPath: string;
}

interface WorkspaceFolder {
  readonly uri: LocalUri;
}

export interface SaveMediaAttachmentOptions {
  documentUri: LocalUri;
  workspaceFolder: WorkspaceFolder | undefined;
  isTrusted: boolean;
  attachmentFolder: string;
  params: MediaSaveParams;
  now?: () => Date;
  onSaved?: (savedPath: string) => void | Promise<void>;
}

const IMAGE_MIME_EXTENSIONS: ReadonlyArray<readonly [string, string]> = [
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
];

const MEDIA_MIME_EXTENSIONS: ReadonlyArray<readonly [MediaMime, string]> = [
  ['video/mp4', '.mp4'],
  ['audio/mpeg', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/ogg', '.ogg'],
];

const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const MAX_COLLISION_ATTEMPTS = 100;

function isLocalFileUri(uri: LocalUri | undefined): uri is LocalUri {
  return Boolean(uri && uri.scheme === 'file' && !uri.authority && uri.fsPath);
}

function isArrayBufferValue(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function detectVerifiedMedia(
  bytes: Buffer
):
  | { ok: true; kind: 'image' | 'media'; ext: string }
  | { ok: false; result: MediaSaveResult } {
  if (bytes.length === 0) {
    return {
      ok: false,
      result: {
        ok: false,
        code: 'unsupported-type',
        message: 'Empty media files cannot be saved.',
      },
    };
  }
  if (bytes.length > MAX_MEDIA_BYTES) {
    return {
      ok: false,
      result: {
        ok: false,
        code: 'too-large',
        message: `Media file exceeds the ${Math.floor(
          MAX_MEDIA_BYTES / (1024 * 1024)
        )} MiB size limit.`,
      },
    };
  }
  for (const [mime, ext] of IMAGE_MIME_EXTENSIONS) {
    if (hasSignature(bytes, mime)) {
      if (bytes.length > MAX_IMAGE_BYTES) {
        return {
          ok: false,
          result: {
            ok: false,
            code: 'too-large',
            message: `Image exceeds the ${Math.floor(
              MAX_IMAGE_BYTES / (1024 * 1024)
            )} MiB size limit.`,
          },
        };
      }
      return { ok: true, kind: 'image', ext };
    }
  }
  for (const [mime, ext] of MEDIA_MIME_EXTENSIONS) {
    if (matchesMediaSignature(bytes, mime)) {
      return { ok: true, kind: 'media', ext };
    }
  }
  return {
    ok: false,
    result: {
      ok: false,
      code: 'unsupported-type',
      message:
        'Unsupported media file. Only PNG, JPEG, GIF, WEBP, MP4, MP3, WAV, and OGG are supported.',
    },
  };
}

function parseAttachmentFolder(rawFolder: string): string[] | undefined {
  const trimmed = rawFolder.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return undefined;
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.includes(':')
  ) {
    return undefined;
  }
  if (trimmed === '.' || trimmed === './' || trimmed === '.\\') {
    return [];
  }
  const normalized = trimmed.replace(/^\.[\\/]+/, '');
  const segments = normalized.split(/[\\/]+/);
  if (
    segments.some(segment => !segment || segment === '.' || segment === '..')
  ) {
    return undefined;
  }
  for (const segment of segments) {
    if (
      /[<>:"/\\|?*]/.test(segment) ||
      Array.from(segment).some(ch => {
        const code = ch.charCodeAt(0);
        return code < 32 || code === 127;
      })
    ) {
      return undefined;
    }
  }
  return segments;
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function sanitizeFileStem(
  rawFileName: string | undefined,
  kind: 'image' | 'media',
  now: Date
): string {
  const fallback = `pasted-${kind}-${formatTimestamp(now)}`;
  if (!rawFileName) {
    return fallback;
  }
  const baseName = rawFileName.split(/[/\\]/).pop() ?? '';
  const withoutExt = baseName.replace(/\.[^.]*$/, '');
  const cleaned = withoutExt
    .replace(/[\s<>:"/\\|?*\x00-\x1f\x7f]/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120);
  if (!cleaned) {
    return fallback;
  }
  return WINDOWS_RESERVED_NAME.test(cleaned) ? `file-${cleaned}` : cleaned;
}

async function nearestExistingRealpath(
  targetPath: string
): Promise<string | undefined> {
  let current = targetPath;
  while (current) {
    try {
      return await realpath(current);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? error.code
          : undefined;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return undefined;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      current = parent;
    }
  }
  return undefined;
}

export async function saveMediaAttachment({
  documentUri,
  workspaceFolder,
  isTrusted,
  attachmentFolder,
  params,
  now = () => new Date(),
  onSaved,
}: SaveMediaAttachmentOptions): Promise<MediaSaveResult> {
  if (!isLocalFileUri(documentUri)) {
    return {
      ok: false,
      code: 'untitled-document',
      message: 'Save the Markdown note before pasting or dropping media.',
    };
  }
  if (!isTrusted || !isLocalFileUri(workspaceFolder?.uri)) {
    return {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message:
        'Media can only be saved inside a trusted local workspace folder.',
    };
  }

  if (!isArrayBufferValue(params.data)) {
    return {
      ok: false,
      code: 'unsupported-type',
      message: 'Invalid media payload.',
    };
  }

  const bytes = Buffer.from(params.data);
  const detected = detectVerifiedMedia(bytes);
  if (!detected.ok) {
    return detected.result;
  }

  const segments = parseAttachmentFolder(attachmentFolder);
  if (segments === undefined) {
    return {
      ok: false,
      code: 'invalid-destination',
      message: 'The configured attachment folder is invalid.',
    };
  }

  const root = path.resolve(workspaceFolder.uri.fsPath);
  const docPath = path.resolve(documentUri.fsPath);
  const docDir = path.dirname(docPath);
  const targetDir =
    segments.length === 0 ? docDir : path.resolve(docDir, ...segments);

  if (!isWithinRoot(root, docPath) || !isWithinRoot(root, targetDir)) {
    return {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message: 'Cannot save media outside the active workspace folder.',
    };
  }

  let realRoot: string;
  let realDocDir: string;
  try {
    [realRoot, realDocDir] = await Promise.all([
      realpath(root),
      realpath(docDir),
    ]);
  } catch {
    return {
      ok: false,
      code: 'write-failed',
      message: 'Could not resolve the workspace attachment directory.',
    };
  }

  if (!isWithinRoot(realRoot, realDocDir)) {
    return {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message: 'Cannot save media outside the active workspace folder.',
    };
  }

  const preExistingRealDir = await nearestExistingRealpath(targetDir);
  if (!preExistingRealDir || !isWithinRoot(realRoot, preExistingRealDir)) {
    return {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message: 'Cannot save media outside the active workspace folder.',
    };
  }

  let realTargetDir: string;
  try {
    await mkdir(targetDir, { recursive: true });
    realTargetDir = await realpath(targetDir);
  } catch {
    return {
      ok: false,
      code: 'write-failed',
      message: 'Could not create the attachment folder.',
    };
  }

  if (!isWithinRoot(realRoot, realTargetDir)) {
    return {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message: 'Cannot save media outside the active workspace folder.',
    };
  }

  const stem = sanitizeFileStem(params.fileName, detected.kind, now());
  for (let attempt = 0; attempt <= MAX_COLLISION_ATTEMPTS; attempt++) {
    const fileName =
      attempt === 0
        ? `${stem}${detected.ext}`
        : `${stem}-${attempt}${detected.ext}`;
    const candidatePath = path.join(realTargetDir, fileName);
    if (!isWithinRoot(realTargetDir, candidatePath)) {
      return {
        ok: false,
        code: 'invalid-destination',
        message: 'Invalid media destination path.',
      };
    }

    let handle;
    try {
      handle = await open(candidatePath, 'wx', 0o666);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? error.code
          : undefined;
      if (code === 'EEXIST') {
        continue;
      }
      return {
        ok: false,
        code: 'write-failed',
        message: 'Could not write the media file.',
      };
    }

    try {
      let written = 0;
      while (written < bytes.length) {
        const { bytesWritten } = await handle.write(
          bytes,
          written,
          bytes.length - written,
          written
        );
        if (!bytesWritten) {
          throw new Error('Short write');
        }
        written += bytesWritten;
      }
      await handle.close();
      handle = undefined;

      const realCandidate = await realpath(candidatePath);
      if (!isWithinRoot(realRoot, realCandidate)) {
        await unlink(candidatePath).catch(() => {});
        return {
          ok: false,
          code: 'untrusted-or-outside-workspace',
          message: 'Cannot save media outside the active workspace folder.',
        };
      }

      if (onSaved) {
        try {
          await onSaved(realCandidate);
        } catch {
          // Best-effort workspace index refresh.
        }
      }

      const relativePath = path
        .relative(realDocDir, realCandidate)
        .split(path.sep)
        .join('/');
      return {
        ok: true,
        relativePath,
        markdown: `![](${encodeURI(relativePath)})`,
      };
    } catch {
      if (handle) {
        await handle.close().catch(() => {});
      }
      await unlink(candidatePath).catch(() => {});
      return {
        ok: false,
        code: 'write-failed',
        message: 'Could not write the media file.',
      };
    }
  }

  return {
    ok: false,
    code: 'write-failed',
    message: 'Too many conflicting media filenames in the attachment folder.',
  };
}
