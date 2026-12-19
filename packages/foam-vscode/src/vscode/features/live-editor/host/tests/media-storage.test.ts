import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { MAX_IMAGE_BYTES, MAX_MEDIA_BYTES } from '../../shared/protocol';
import { saveMediaAttachment } from '../media-storage';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const jpeg = Buffer.from('ffd8ffe000104a46494600010101004800480000ffd9', 'hex');
const webp = Buffer.from(
  'RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00',
  'binary'
);

function box(type: string, ...parts: Buffer[]): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((sum, part) => sum + part.length, 0));
  header.write(type, 4);
  return Buffer.concat([header, ...parts]);
}

function validAvcMp4(): Buffer {
  const handler = Buffer.alloc(12);
  handler.write('vide', 8);
  const count = Buffer.alloc(8);
  count.writeUInt32BE(1, 4);
  const entry = box(
    'avc1',
    Buffer.alloc(78),
    box('avcC', Buffer.from([1, 66, 0, 30, 255, 224, 0]))
  );
  const table = box('minf', box('stbl', box('stsd', count, entry)));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom0000')),
    box('mdat', Buffer.from([1])),
    box('moov', box('trak', box('mdia', box('hdlr', handler), table))),
  ]);
}

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  const out = new ArrayBuffer(bytes.length);
  new Uint8Array(out).set(bytes);
  return out;
}

function fileUri(fsPath: string) {
  return { scheme: 'file', fsPath };
}

async function withWorkspace(
  run: (ctx: {
    dir: string;
    root: string;
    notes: string;
    documentUri: { scheme: string; fsPath: string };
    workspaceFolder: { uri: { scheme: string; fsPath: string } };
  }) => Promise<void>
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'foam-media-storage-'));
  const root = path.join(dir, 'workspace');
  const notes = path.join(root, 'notes');
  await mkdir(notes, { recursive: true });
  const documentUri = fileUri(path.join(notes, 'note.md'));
  const workspaceFolder = { uri: fileUri(root) };
  try {
    await run({ dir, root, notes, documentUri, workspaceFolder });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('saveMediaAttachment', () => {
  test('saves valid PNG, JPEG, WEBP, and MP4 into attachments/ and "." with matching bytes and markdown', async () => {
    await withWorkspace(async ({ notes, documentUri, workspaceFolder }) => {
      const savedPaths: string[] = [];
      const pngResult = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: 'diagram.png',
          mimeType: 'image/png',
          data: toArrayBuffer(png),
        },
        onSaved: savedPath => {
          savedPaths.push(savedPath);
        },
      });
      expect(pngResult).toEqual({
        ok: true,
        relativePath: 'attachments/diagram.png',
        markdown: '![](attachments/diagram.png)',
      });
      expect(
        await readFile(path.join(notes, 'attachments', 'diagram.png'))
      ).toEqual(png);
      expect(savedPaths).toHaveLength(1);

      const jpgResult = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: '.',
        params: {
          fileName: 'photo.jpg',
          mimeType: 'image/jpeg',
          data: toArrayBuffer(jpeg),
        },
      });
      expect(jpgResult).toEqual({
        ok: true,
        relativePath: 'photo.jpg',
        markdown: '![](photo.jpg)',
      });
      expect(await readFile(path.join(notes, 'photo.jpg'))).toEqual(jpeg);

      const webpResult = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: 'pic.webp',
          data: toArrayBuffer(webp),
        },
      });
      expect(webpResult).toEqual({
        ok: true,
        relativePath: 'attachments/pic.webp',
        markdown: '![](attachments/pic.webp)',
      });

      const mp4 = validAvcMp4();
      const mp4Result = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: 'clip.mp4',
          data: toArrayBuffer(mp4),
        },
      });
      expect(mp4Result).toEqual({
        ok: true,
        relativePath: 'attachments/clip.mp4',
        markdown: '![](attachments/clip.mp4)',
      });
      expect(
        await readFile(path.join(notes, 'attachments', 'clip.mp4'))
      ).toEqual(mp4);
    });
  });

  test('rejects empty payload, SVG, HTML, and fake extension magic-byte mismatches', async () => {
    await withWorkspace(async ({ documentUri, workspaceFolder }) => {
      for (const [fileName, mimeType, bytes] of [
        ['empty.png', 'image/png', Buffer.alloc(0)],
        [
          'icon.svg',
          'image/svg+xml',
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        ],
        [
          'page.html',
          'text/html',
          Buffer.from('<html><script>alert(1)</script></html>'),
        ],
        ['fake.png', 'image/png', Buffer.from('not really a png')],
      ] as const) {
        const result = await saveMediaAttachment({
          documentUri,
          workspaceFolder,
          isTrusted: true,
          attachmentFolder: 'attachments',
          params: {
            fileName,
            mimeType,
            data: toArrayBuffer(bytes),
          },
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('unsupported-type');
        }
      }
    });
  });

  test('rejects oversize image and oversize media payloads', async () => {
    await withWorkspace(async ({ documentUri, workspaceFolder }) => {
      const overImage = Buffer.alloc(MAX_IMAGE_BYTES + 1);
      png.copy(overImage, 0);
      const imageResult = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: 'huge.png',
          data: toArrayBuffer(overImage),
        },
      });
      expect(imageResult.ok).toBe(false);
      if (!imageResult.ok) {
        expect(imageResult.code).toBe('too-large');
      }

      const validMp4 = validAvcMp4();
      const overMedia = Buffer.alloc(MAX_MEDIA_BYTES + 1);
      validMp4.copy(overMedia, 0);
      const mediaResult = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: 'huge.mp4',
          data: toArrayBuffer(overMedia),
        },
      });
      expect(mediaResult.ok).toBe(false);
      if (!mediaResult.ok) {
        expect(mediaResult.code).toBe('too-large');
      }
    });
  });

  test('rejects path traversal, untrusted workspaces, and symlink escapes outside workspace', async () => {
    await withWorkspace(
      async ({ dir, notes, documentUri, workspaceFolder }) => {
        for (const badFolder of [
          '../outside',
          '/abs/path',
          'C:\\abs',
          'a/../../b',
          'bad\0dir',
        ]) {
          const result = await saveMediaAttachment({
            documentUri,
            workspaceFolder,
            isTrusted: true,
            attachmentFolder: badFolder,
            params: { fileName: 'pic.png', data: toArrayBuffer(png) },
          });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.code).toBe('invalid-destination');
          }
        }

        const untrusted = await saveMediaAttachment({
          documentUri,
          workspaceFolder,
          isTrusted: false,
          attachmentFolder: 'attachments',
          params: { fileName: 'pic.png', data: toArrayBuffer(png) },
        });
        expect(untrusted.ok).toBe(false);
        if (!untrusted.ok) {
          expect(untrusted.code).toBe('untrusted-or-outside-workspace');
        }

        const outsideDir = path.join(dir, 'outside');
        await mkdir(outsideDir, { recursive: true });
        await symlink(outsideDir, path.join(notes, 'attachments'), 'junction');

        const symlinkResult = await saveMediaAttachment({
          documentUri,
          workspaceFolder,
          isTrusted: true,
          attachmentFolder: 'attachments',
          params: { fileName: 'pic.png', data: toArrayBuffer(png) },
        });
        expect(symlinkResult.ok).toBe(false);
        if (!symlinkResult.ok) {
          expect(symlinkResult.code).toBe('untrusted-or-outside-workspace');
        }
      }
    );
  });

  test('sanitizes Windows invalid characters and reserved names, ignores spoofed extension, and formats unnamed pastes', async () => {
    await withWorkspace(async ({ notes, documentUri, workspaceFolder }) => {
      const reserved = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: { fileName: 'CON.png', data: toArrayBuffer(png) },
      });
      expect(reserved).toEqual({
        ok: true,
        relativePath: 'attachments/file-CON.png',
        markdown: '![](attachments/file-CON.png)',
      });

      const invalidChars = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: {
          fileName: '../../my <pic>:1?.exe',
          data: toArrayBuffer(jpeg),
        },
      });
      expect(invalidChars.ok).toBe(true);
      if (invalidChars.ok) {
        expect(invalidChars.relativePath).toMatch(
          /^attachments\/my--pic--1-\.jpg$/
        );
        expect(invalidChars.markdown).toBe(`![](${invalidChars.relativePath})`);
      }

      const fixedDate = new Date(2026, 11, 18, 9, 5, 4);
      const unnamedImage = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        now: () => fixedDate,
        params: { data: toArrayBuffer(png) },
      });
      expect(unnamedImage).toEqual({
        ok: true,
        relativePath: 'attachments/pasted-image-20261218-090504.png',
        markdown: '![](attachments/pasted-image-20261218-090504.png)',
      });

      const unnamedMedia = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        now: () => fixedDate,
        params: { data: toArrayBuffer(validAvcMp4()) },
      });
      expect(unnamedMedia).toEqual({
        ok: true,
        relativePath: 'attachments/pasted-media-20261218-090504.mp4',
        markdown: '![](attachments/pasted-media-20261218-090504.mp4)',
      });
      expect(
        await readFile(
          path.join(notes, 'attachments', 'pasted-media-20261218-090504.mp4')
        )
      ).toEqual(validAvcMp4());
    });
  });

  test('uses atomic wx collision suffixing without overwriting existing files', async () => {
    await withWorkspace(async ({ notes, documentUri, workspaceFolder }) => {
      await mkdir(path.join(notes, 'attachments'), { recursive: true });
      const original = Buffer.from(png);
      await writeFile(path.join(notes, 'attachments', 'photo.png'), original);

      const second = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: { fileName: 'photo.png', data: toArrayBuffer(png) },
      });
      expect(second).toEqual({
        ok: true,
        relativePath: 'attachments/photo-1.png',
        markdown: '![](attachments/photo-1.png)',
      });

      const third = await saveMediaAttachment({
        documentUri,
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: { fileName: 'photo.png', data: toArrayBuffer(png) },
      });
      expect(third).toEqual({
        ok: true,
        relativePath: 'attachments/photo-2.png',
        markdown: '![](attachments/photo-2.png)',
      });
      expect(
        await readFile(path.join(notes, 'attachments', 'photo.png'))
      ).toEqual(original);
    });
  });

  test('rejects untitled or non-file source documents', async () => {
    await withWorkspace(async ({ workspaceFolder }) => {
      const result = await saveMediaAttachment({
        documentUri: { scheme: 'untitled', fsPath: '' },
        workspaceFolder,
        isTrusted: true,
        attachmentFolder: 'attachments',
        params: { fileName: 'pic.png', data: toArrayBuffer(png) },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('untitled-document');
      }
    });
  });
});
