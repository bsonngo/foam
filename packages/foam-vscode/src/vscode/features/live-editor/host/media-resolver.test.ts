import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { MAX_MEDIA_BYTES } from '../shared/protocol';
import { pcmWav } from '../test/pcm-wav';
import { readBoundedMedia, resolveMediaResource } from './media-resolver';
import { resolveMediaResource as resolveInBrowser } from './media-resolver-web-extension';

const uri = (fsPath: string) => ({ scheme: 'file', fsPath });
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'foam-media-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'root');
  const notes = path.join(root, 'notes');
  const other = path.join(dir, 'root-other');
  await mkdir(notes, { recursive: true });
  await mkdir(other);
  const signal = new AbortController().signal;
  const resolve = (destination: string, extra: string[] = [other]) =>
    resolveMediaResource(
      uri(path.join(notes, 'doc.md')),
      uri(root),
      extra.map(uri),
      destination,
      signal
    );
  return { root, notes, other, resolve, signal };
}

test('returns exact PCM bytes from document-relative and workspace-relative paths', async () => {
  const { notes, resolve } = await fixture();
  const wav = pcmWav();
  await writeFile(path.join(notes, 'âm thanh.wav'), wav);
  for (const name of ['<âm thanh.wav>', '/notes/âm%20thanh.wav#t=1']) {
    const result = await resolve(name);
    expect(result.mime).toBe('audio/wav');
    expect(result.bytes).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(result.bytes)).toEqual(wav);
  }
});

test('media opening uses validated bytes and rejects out-of-root destinations', async () => {
  const { root, notes, signal } = await fixture();
  const file = path.join(notes, 'clip.wav');
  await writeFile(file, pcmWav());
  const target = await resolveMediaResource(
    uri(path.join(notes, 'doc.md')),
    uri(root),
    [],
    './clip.wav',
    signal
  );
  expect(target.mime).toBe('audio/wav');
  await expect(
    resolveMediaResource(
      uri(path.join(notes, 'doc.md')),
      uri(root),
      [],
      '../../outside.wav',
      signal
    )
  ).rejects.toMatchObject({ code: 'OUTSIDE_WORKSPACE' });
});

test('rejects missing files and directories with safe messages', async () => {
  const { notes, resolve } = await fixture();
  await mkdir(path.join(notes, 'directory.wav'));
  await expect(resolve('missing.wav')).rejects.toMatchObject({
    code: 'NOT_FOUND',
    message: 'The media file was not found.',
  });
  await expect(resolve('directory.wav')).rejects.toMatchObject({
    code: 'UNSUPPORTED_TYPE',
  });
});

test('rejects literal and encoded traversal, sibling and nested roots', async () => {
  const { root, other, resolve } = await fixture();
  const nested = path.join(root, 'nested');
  await mkdir(nested);
  await writeFile(path.join(nested, 'track.wav'), pcmWav());
  await writeFile(path.join(other, 'track.wav'), pcmWav());
  for (const name of [
    '../../root-other/track.wav',
    '%2e%2e/%2e%2e/root-other/track.wav',
  ]) {
    await expect(resolve(name)).rejects.toMatchObject({
      code: 'OUTSIDE_WORKSPACE',
    });
  }
  await expect(
    resolve('/nested/track.wav', [other, nested])
  ).rejects.toMatchObject({ code: 'OUTSIDE_WORKSPACE' });
});

test('rejects symlink or junction targets outside the document root', async () => {
  const { notes, other, resolve } = await fixture();
  await writeFile(path.join(other, 'track.wav'), pcmWav());
  await symlink(
    other,
    path.join(notes, 'escape'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await expect(resolve('escape/track.wav')).rejects.toMatchObject({
    code: 'OUTSIDE_WORKSPACE',
  });
});

test('rejects URL schemes, remote documents and encoded path separators', async () => {
  const { root, resolve, signal } = await fixture();
  for (const name of [
    'https://example.com/a.wav',
    'data:audio/wav;base64,AAAA',
    'file:///tmp/a.wav',
    'C:/audio.wav',
  ]) {
    await expect(resolve(name)).rejects.toMatchObject({
      code: 'UNSUPPORTED_SCHEME',
    });
  }
  for (const name of [
    'sub%2fa.wav',
    'a.wav:alternate.wav',
    '//outside/a.wav',
  ]) {
    if (name === 'a.wav:alternate.wav') {
      await expect(resolve('./' + name)).rejects.toMatchObject({
        code: 'MALFORMED_DESTINATION',
      });
    } else
      await expect(resolve(name)).rejects.toMatchObject({
        code: 'MALFORMED_DESTINATION',
      });
  }
  await expect(
    resolveMediaResource(
      { scheme: 'vscode-remote', fsPath: root },
      uri(root),
      [],
      'a.wav',
      signal
    )
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_SCHEME' });
});

test('rejects WebM, mislabeled bytes and non-PCM WAV', async () => {
  const { notes, resolve } = await fixture();
  const compressed = pcmWav();
  compressed.writeUInt16LE(3, 20);
  await writeFile(path.join(notes, 'bad.wav'), Buffer.from('not media'));
  await writeFile(path.join(notes, 'float.wav'), compressed);
  await writeFile(path.join(notes, 'clip.webm'), pcmWav());
  for (const name of ['clip.webm', 'bad.wav', 'float.wav']) {
    await expect(resolve(name)).rejects.toMatchObject({
      code: 'UNSUPPORTED_TYPE',
    });
  }
});

test('rejects a file over 5 MiB', async () => {
  const { notes, resolve } = await fixture();
  const name = path.join(notes, 'large.wav');
  await writeFile(name, pcmWav());
  await truncate(name, MAX_MEDIA_BYTES + 1);
  await expect(resolve('large.wav')).rejects.toMatchObject({
    code: 'FILE_TOO_LARGE',
  });
});

test('rejects bytes appended after the bounded reader checks size', async () => {
  const { notes, signal } = await fixture();
  const name = path.join(notes, 'growing.wav');
  await writeFile(name, pcmWav());
  const handle = await open(name, 'r');
  try {
    const getStat = handle.stat.bind(handle);
    vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
      const before = await getStat();
      await appendFile(name, Buffer.alloc(MAX_MEDIA_BYTES));
      return before;
    });
    await expect(readBoundedMedia(handle, signal)).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
    });
  } finally {
    await handle.close();
  }
});

test('Web Extension fallback returns an explicit unsupported error', async () => {
  await expect(resolveInBrowser()).rejects.toMatchObject({
    code: 'UNSUPPORTED_ENVIRONMENT',
  });
});
