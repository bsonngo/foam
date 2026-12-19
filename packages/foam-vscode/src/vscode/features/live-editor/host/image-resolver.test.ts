import {
  mkdtemp,
  mkdir,
  open,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  ImageResolveError,
  MAX_IMAGE_BYTES,
  isWithinRoot,
  readBoundedImage,
  resolveImageResource,
  verifyOpenedImage,
} from './image-resolver';

test('rejects a path or opened-file identity changed after validation', () => {
  const before = { dev: 10, ino: 20 };
  const opened = { dev: 10, ino: 20 };
  expect(() =>
    verifyOpenedImage(
      '/root',
      '/root/cat.png',
      '/root',
      '/root/cat.png',
      before,
      opened
    )
  ).not.toThrow();
  expect(() =>
    verifyOpenedImage(
      '/root',
      '/root/cat.png',
      '/root',
      '/outside/cat.png',
      before,
      opened
    )
  ).toThrow();
  expect(() =>
    verifyOpenedImage(
      '/root',
      '/root/cat.png',
      '/root',
      '/root/cat.png',
      before,
      { dev: 10, ino: 21 }
    )
  ).toThrow();
});

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const jpeg = Buffer.from('ffd8ffe000104a46494600', 'hex');
const gif87 = Buffer.from('GIF87a\x01\x00\x01\x00', 'binary');
const gif89 = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const webp = Buffer.from('RIFF\x0c\x00\x00\x00WEBPVP8 ', 'binary');

function fileUri(fsPath: string) {
  return { scheme: 'file', fsPath };
}

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'foam-image-resolver-'));
  const root = path.join(dir, 'workspace');
  const notes = path.join(root, 'notes');
  await mkdir(notes, { recursive: true });
  const document = fileUri(path.join(notes, 'note.md'));
  const folder = { uri: fileUri(root) };
  return { dir, root, notes, document, folder };
}

async function withFixture(
  run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>
) {
  const f = await fixture();
  try {
    await run(f);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
}

async function rejects(
  f: Awaited<ReturnType<typeof fixture>>,
  destination: string,
  code: ImageResolveError['code']
) {
  await expect(
    resolveImageResource(f.document, f.folder, destination)
  ).rejects.toMatchObject({ code });
}

test.each([
  ['PNG', 'image/png', 'cat.png', png],
  ['JPEG', 'image/jpeg', 'cat.jpeg', jpeg],
  ['GIF87a', 'image/gif', 'cat.gif', gif87],
  ['GIF89a', 'image/gif', 'cat.gif', gif89],
  ['WebP', 'image/webp', 'cat.webp', webp],
] as const)(
  'resolves a valid %s relative image',
  async (_name, mime, name, bytes) => {
    await withFixture(async f => {
      await writeFile(path.join(f.notes, name), bytes);
      const result = await resolveImageResource(f.document, f.folder, name);
      expect(result).toEqual({ mime, base64: bytes.toString('base64') });
    });
  }
);

test('anchors / paths to the document workspace root', async () => {
  await withFixture(async f => {
    await writeFile(path.join(f.root, 'cat.png'), png);
    expect(
      (await resolveImageResource(f.document, f.folder, '/cat.png')).base64
    ).toBe(png.toString('base64'));
  });
});

test('preserves spaces, Unicode, percent-encoded spaces, encoded hash and fragments', async () => {
  await withFixture(async f => {
    const name = 'ảnh có #.png';
    await writeFile(path.join(f.notes, name), png);
    for (const destination of [
      name.replace('#', '%23'),
      'ảnh%20có%20%23.png#section',
    ]) {
      expect(
        (await resolveImageResource(f.document, f.folder, destination)).mime
      ).toBe('image/png');
    }
  });
});

test('allows parent traversal that remains within the workspace root', async () => {
  await withFixture(async f => {
    await writeFile(path.join(f.root, 'cat.png'), png);
    expect(
      (await resolveImageResource(f.document, f.folder, '../cat.png')).mime
    ).toBe('image/png');
  });
});

test('rejects traversal, sibling roots, prefix collisions and absolute file URIs', async () => {
  await withFixture(async f => {
    const sibling = path.join(f.dir, 'workspace-other');
    await mkdir(sibling);
    await writeFile(path.join(sibling, 'cat.png'), png);
    await rejects(f, '../../workspace-other/cat.png', 'OUTSIDE_WORKSPACE');
    await rejects(f, '../../../cat.png', 'OUTSIDE_WORKSPACE');
    await rejects(f, 'file:///cat.png', 'UNSUPPORTED_SCHEME');
    expect(isWithinRoot(f.root, sibling)).toBe(false);
  });
});

test('rejects malformed encoding and encoded separators', async () => {
  expect.assertions(3);
  await withFixture(async f => {
    await rejects(f, 'bad%ZZ.png', 'MALFORMED_DESTINATION');
    await rejects(f, 'cat.png#bad%ZZ', 'MALFORMED_DESTINATION');
    await rejects(f, '%2e%2e%2fcat.png', 'MALFORMED_DESTINATION');
  });
});

test.each([
  'https://example.com/a.png',
  'data:image/png;base64,AA==',
  'vscode-remote:/a.png',
])('rejects unsupported scheme %s', async destination => {
  expect.assertions(1);
  await withFixture(async f => rejects(f, destination, 'UNSUPPORTED_SCHEME'));
});

test('rejects untitled and remote documents', async () => {
  await withFixture(async f => {
    await expect(
      resolveImageResource(
        { ...f.document, scheme: 'untitled' },
        f.folder,
        'cat.png'
      )
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_SCHEME' });
    await expect(
      resolveImageResource(
        { ...f.document, scheme: 'vscode-remote' },
        f.folder,
        'cat.png'
      )
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_SCHEME' });
  });
});

test('rejects a document outside its supplied workspace folder', async () => {
  await withFixture(async f => {
    await expect(
      resolveImageResource(
        fileUri(path.join(f.dir, 'other.md')),
        f.folder,
        'cat.png'
      )
    ).rejects.toMatchObject({ code: 'OUTSIDE_WORKSPACE' });
  });
});

test('accepts a symlink inside the root and rejects a symlink escaping through a parent directory', async () => {
  await withFixture(async f => {
    const inside = path.join(f.root, 'inside');
    const outside = path.join(f.dir, 'outside');
    await mkdir(inside);
    await mkdir(outside);
    await writeFile(path.join(inside, 'cat.png'), png);
    await writeFile(path.join(outside, 'cat.png'), png);
    await symlink(
      inside,
      path.join(f.notes, 'inside-link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    await symlink(
      outside,
      path.join(f.notes, 'outside-link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    expect(
      (await resolveImageResource(f.document, f.folder, 'inside-link/cat.png'))
        .mime
    ).toBe('image/png');
    await rejects(f, 'outside-link/cat.png', 'OUTSIDE_WORKSPACE');
  });
});

test('rejects missing files, directories, unsupported types and spoofed bytes', async () => {
  expect.assertions(5);
  await withFixture(async f => {
    await rejects(f, 'missing.png', 'NOT_FOUND');
    await mkdir(path.join(f.notes, 'folder.png'));
    await rejects(f, 'folder.png', 'UNSUPPORTED_TYPE');
    await writeFile(path.join(f.notes, 'cat.svg'), '<svg/>');
    await rejects(f, 'cat.svg', 'UNSUPPORTED_TYPE');
    await writeFile(path.join(f.notes, 'cat.txt'), png);
    await rejects(f, 'cat.txt', 'UNSUPPORTED_TYPE');
    await writeFile(path.join(f.notes, 'fake.png'), jpeg);
    await rejects(f, 'fake.png', 'UNSUPPORTED_TYPE');
  });
});

test('rejects oversized files before opening content', async () => {
  expect.assertions(1);
  await withFixture(async f => {
    await writeFile(
      path.join(f.notes, 'large.png'),
      Buffer.alloc(MAX_IMAGE_BYTES + 1)
    );
    await rejects(f, 'large.png', 'FILE_TOO_LARGE');
  });
});

test('bounded reader rejects a file grown after an earlier size check', async () => {
  await withFixture(async f => {
    const name = path.join(f.notes, 'growing.png');
    await writeFile(name, png);
    expect((await stat(name)).size).toBe(png.length);
    const handle = await open(await realpath(name), 'r');
    try {
      await writeFile(name, Buffer.alloc(MAX_IMAGE_BYTES + 1));
      await expect(readBoundedImage(handle)).rejects.toMatchObject({
        code: 'FILE_TOO_LARGE',
      });
    } finally {
      await handle.close();
    }
  });
});

test('Windows containment ignores case but rejects sibling, drive and separator ambiguity', async () => {
  expect(
    isWithinRoot('C:\\Workspace', 'c:\\workspace\\images\\cat.png', path.win32)
  ).toBe(true);
  expect(
    isWithinRoot('C:\\Workspace', 'c:\\workspace-other\\cat.png', path.win32)
  ).toBe(false);
  expect(
    isWithinRoot('C:\\Workspace', 'D:\\Workspace\\cat.png', path.win32)
  ).toBe(false);
  await withFixture(async f =>
    rejects(f, '..\\cat.png', 'MALFORMED_DESTINATION')
  );
});
