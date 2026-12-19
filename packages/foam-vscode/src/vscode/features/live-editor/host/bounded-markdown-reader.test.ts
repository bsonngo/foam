import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { URI } from '@foam/core';
import { expect, test } from 'vitest';
import { readBoundedMarkdown } from './bounded-markdown-reader';

test('reads small local Markdown and rejects known oversized files before content read', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'foam-bounded-'));
  try {
    const file = path.join(root, 'note.md');
    await writeFile(file, '# Small');
    const uri = URI.file(file);
    expect(await readBoundedMarkdown(uri, [URI.file(root)], 8)).toBe('# Small');
    await appendFile(file, 'x'.repeat(100));
    expect(await readBoundedMarkdown(uri, [URI.file(root)], 8)).toEqual({
      oversized: true,
    });
    expect(
      await readBoundedMarkdown(
        URI.file(path.join(root, 'missing.md')),
        [URI.file(root)],
        8
      )
    ).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fails closed for a closed virtual document without a bounded provider', async () => {
  const uri = URI.parse('memfs:/note.md', null);
  await expect(
    readBoundedMarkdown(uri, [URI.parse('memfs:/', null)], 8)
  ).rejects.toThrow();
});
