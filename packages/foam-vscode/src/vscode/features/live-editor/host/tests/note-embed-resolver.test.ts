import {
  createRenderContext,
  createMarkdownParser,
  FoamWorkspace,
  URI,
} from '@foam/core';
import type { ResourceLink } from '@foam/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createNoteEmbedResolver,
  NOTE_EMBED_MAX_DEPTH,
} from '../note-embed-resolver';

const root = URI.file('/workspace');

function createHarness(
  notes: Record<string, string>,
  options: {
    maxContentBytes?: number;
    readMarkdown?: (
      uri: URI,
      maxBytes: number
    ) => Promise<string | null | { oversized: true }>;
    getOpenDocument?: (uri: URI) =>
      | {
          uri: URI;
          getText(): string;
          isWithinLimit(maxBytes: number): boolean;
        }
      | undefined;
  } = {}
) {
  const parser = createMarkdownParser();
  const workspace = new FoamWorkspace([root]);
  const disk = new Map<string, string>();
  const openDocuments = new Map<string, string>();

  for (const [path, text] of Object.entries(notes)) {
    const uri = root.joinPath(path);
    disk.set(uri.path, text);
    workspace.set(parser.parse(uri, text));
  }

  const resolveEmbed = createNoteEmbedResolver({
    workspace,
    readMarkdown:
      options.readMarkdown ?? (async uri => disk.get(uri.path) ?? null),
    getOpenDocument:
      options.getOpenDocument ??
      (uri => {
        const text = openDocuments.get(uri.path);
        return text === undefined ? undefined : { uri, getText: () => text };
      }),
    ...options,
  });

  function parseEmbed(sourcePath: string, rawText: string) {
    const source = parser.parse(root.joinPath(sourcePath), rawText);
    const link = source.links.find(
      candidate => candidate.type === 'wikilink'
    ) as ResourceLink | undefined;
    expect(link).toBeDefined();
    return { source, link: link! };
  }

  return {
    disk,
    openDocuments,
    parser,
    workspace,
    resolve: async (
      sourcePath: string,
      rawText: string,
      context?: ReturnType<typeof createRenderContext>
    ) => {
      const { source, link } = parseEmbed(sourcePath, rawText);
      return resolveEmbed(source, link, context);
    },
  };
}

describe('note embed resolver', () => {
  it('rejects an oversized closed target before invoking the full reader, including fragments', async () => {
    const readMarkdown = vi.fn(async (_uri: URI, maxBytes: number) => {
      expect(maxBytes).toBe(12);
      return { oversized: true as const };
    });
    const harness = createHarness(
      { 'source.md': 'source', 'target.md': '# Heading\nBlock ^id' },
      {
        maxContentBytes: 12,
        readMarkdown,
      }
    );
    for (const destination of [
      '![[target]]',
      '![[target#Heading]]',
      '![[target#^id]]',
    ]) {
      const result = await harness.resolve('source.md', destination);
      expect(result.status).toBe('truncated');
      expect(result.content).toBe('');
    }
    expect(readMarkdown).toHaveBeenCalledTimes(3);
  });

  it('rejects an oversized open target before getText and fragment parsing', async () => {
    const getText = vi.fn(() => '# Heading\nBlock ^id');
    const harness = createHarness(
      { 'source.md': 'source', 'target.md': '# Heading' },
      {
        maxContentBytes: 12,
        getOpenDocument: uri =>
          uri.path.endsWith('target.md')
            ? {
                uri,
                getText,
                isWithinLimit: () => false,
              }
            : undefined,
      }
    );
    for (const destination of [
      '![[target]]',
      '![[target#Heading]]',
      '![[target#^id]]',
    ]) {
      expect((await harness.resolve('source.md', destination)).status).toBe(
        'truncated'
      );
    }
    expect(getText).not.toHaveBeenCalled();
  });
  it('re-resolves heading and block from dirty changes, undo, redo and the saved disk snapshot', async () => {
    const original = '## Heading\n\nOld body ^block';
    const edited = 'New first line\n\n## Heading\n\nNew body ^block';
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': original,
    });
    const target = root.joinPath('target.md');
    for (const [text, expected] of [
      [edited, 'New body'],
      [original, 'Old body'],
      [edited, 'New body'],
    ]) {
      harness.openDocuments.set(target.path, text);
      for (const destination of ['![[target#Heading]]', '![[target#^block]]']) {
        expect(
          (await harness.resolve('source.md', destination)).content
        ).toContain(expected);
      }
    }
    harness.disk.set(target.path, edited);
    harness.openDocuments.delete(target.path);
    expect(
      (await harness.resolve('source.md', '![[target#^block]]')).content
    ).toBe('New body');
  });
  it('resolves a note identifier through Foam Core lookup', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'notes/target.md': '# Target\nBody',
    });

    const result = await harness.resolve('source.md', '![[target]]');

    expect(result.status).toBe('ok');
    expect(result.targetUri?.path).toBe('/workspace/notes/target.md');
    expect(result.displayTitle).toBe('target');
    expect(result.content).toContain('Body');
  });

  it('resolves folder and explicit relative paths', async () => {
    const harness = createHarness({
      'current/source.md': '# Source',
      'folder/note.md': '# Folder note',
      'current/relative/note.md': '# Relative note',
    });

    const folder = await harness.resolve(
      'current/source.md',
      '![[folder/note]]'
    );
    const relative = await harness.resolve(
      'current/source.md',
      '![[./relative/note]]'
    );

    expect(folder.targetUri?.path).toBe('/workspace/folder/note.md');
    expect(relative.targetUri?.path).toBe(
      '/workspace/current/relative/note.md'
    );
  });

  it('uses the alias only as the display title', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': '# Canonical title\nTarget body',
    });

    const result = await harness.resolve(
      'source.md',
      '![[target|Pretty name]]'
    );

    expect(result.status).toBe('ok');
    expect(result.displayTitle).toBe('Pretty name');
    expect(result.targetUri?.path).toBe('/workspace/target.md');
    expect(result.content).toContain('Target body');
  });

  it('resolves exact headings and heading slugs from note content', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md':
        '## Exact Heading\nexact text\n\n## Slug Heading\nslug text\n',
    });

    const exact = await harness.resolve(
      'source.md',
      '![[target#Exact Heading]]'
    );
    const slug = await harness.resolve('source.md', '![[target#slug-heading]]');

    expect(exact.status).toBe('ok');
    expect(exact.content).toContain('exact text');
    expect(exact.content).not.toContain('slug text');
    expect(slug.status).toBe('ok');
    expect(slug.content).toContain('slug text');
    expect(slug.content).not.toContain('exact text');
  });

  it('resolves a block ID', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': 'First paragraph ^block-id\n\nSecond paragraph\n',
    });

    const result = await harness.resolve('source.md', '![[target#^block-id]]');

    expect(result.status).toBe('ok');
    expect(result.content).toContain('First paragraph');
    expect(result.content).not.toContain('^block-id');
    expect(result.content).not.toContain('Second paragraph');
  });

  it('resolves a self-fragment against the current note text', async () => {
    const harness = createHarness({
      'source.md': '# Part\nSelf fragment body\n\n# Other\nOther body\n',
    });

    const result = await harness.resolve('source.md', '![[#Part]]');

    expect(result.status).toBe('ok');
    expect(result.targetUri?.path).toBe('/workspace/source.md');
    expect(result.content).toContain('Self fragment body');
    expect(result.content).not.toContain('Other body');

    const context = createRenderContext();
    context.enter(root.joinPath('source.md'));
    const inCurrentRender = await harness.resolve(
      'source.md',
      '![[#Part]]',
      context
    );
    expect(inCurrentRender.status).toBe('ok');
  });

  it('prefers the open TextDocument over disk content', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': '# Target\nDisk content',
    });
    harness.openDocuments.set(
      '/workspace/target.md',
      '# Target\nDirty content'
    );

    const result = await harness.resolve('source.md', '![[target]]');

    expect(result.status).toBe('ok');
    expect(result.content).toContain('Dirty content');
    expect(result.content).not.toContain('Disk content');
  });

  it('uses dirty text for heading and block offsets', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': '## Section\nDisk section\n\nDisk block ^block-id\n',
    });
    harness.openDocuments.set(
      '/workspace/target.md',
      'Inserted line\n\n## Section\nDirty section\n\nDirty block ^block-id\n'
    );

    const heading = await harness.resolve('source.md', '![[target#Section]]');
    const block = await harness.resolve('source.md', '![[target#^block-id]]');

    expect(heading.status).toBe('ok');
    expect(heading.content).toContain('Dirty section');
    expect(heading.content).not.toContain('Disk section');
    expect(block.status).toBe('ok');
    expect(block.content).toContain('Dirty block');
    expect(block.content).not.toContain('Disk block');
  });

  it('reports missing notes and fragments explicitly', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': '# Target\nBody',
      'image.png': 'not a Markdown note',
    });

    const note = await harness.resolve('source.md', '![[missing]]');
    const nonMarkdown = await harness.resolve('source.md', '![[image]]');
    const fragment = await harness.resolve(
      'source.md',
      '![[target#missing-heading]]'
    );

    expect(note.status).toBe('missing');
    expect(note.reason).toBe('note');
    expect(nonMarkdown.status).toBe('missing');
    expect(fragment.status).toBe('missing');
    expect(fragment.reason).toBe('fragment');
  });

  it('reports disk read failures explicitly', async () => {
    const harness = createHarness(
      { 'source.md': '# Source', 'target.md': '# Target' },
      { readMarkdown: async () => Promise.reject(new Error('read failed')) }
    );

    const result = await harness.resolve('source.md', '![[target]]');

    expect(result.status).toBe('error');
    expect(result.reason).toBe('read');
    expect(result.content).toBe('');
  });

  it('reports ambiguous note identifiers instead of choosing the first', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'one/note.md': '# First',
      'two/note.md': '# Second',
    });

    const result = await harness.resolve('source.md', '![[note]]');

    expect(result.status).toBe('ambiguous');
    expect(result.targetUri).toBeUndefined();
    expect(result.content).toBe('');
  });

  it('reports ambiguous heading and block references', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md':
        '## My Section\nFirst section\n\n## MY SECTION\nSecond section\n\nFirst block ^dup\n\nSecond block ^dup\n',
    });

    const heading = await harness.resolve(
      'source.md',
      '![[target#my-section]]'
    );
    const block = await harness.resolve('source.md', '![[target#^dup]]');

    expect(heading.status).toBe('ambiguous');
    expect(block.status).toBe('ambiguous');
  });

  it('rejects path traversal and unsupported schemes', async () => {
    const harness = createHarness({
      'nested/source.md': '# Source',
      'target.md': '# Target',
    });

    const traversal = await harness.resolve(
      'nested/source.md',
      '![[../../outside]]'
    );
    const embeddedTraversal = await harness.resolve(
      'nested/source.md',
      '![[folder/../outside]]'
    );
    const scheme = await harness.resolve(
      'nested/source.md',
      '![[https://example.com/note]]'
    );

    expect(traversal.status).toBe('unsafe');
    expect(embeddedTraversal.status).toBe('unsafe');
    expect(scheme.status).toBe('unsafe');
  });

  it('bounds content and reports truncation', async () => {
    const harness = createHarness(
      {
        'source.md': '# Source',
        'target.md': '# Target\n0123456789abcdef',
      },
      { maxContentBytes: 12 }
    );

    const result = await harness.resolve('source.md', '![[target]]');

    expect(result.status).toBe('truncated');
    expect(
      new TextEncoder().encode(result.content).byteLength
    ).toBeLessThanOrEqual(12);
  });

  it('defines self, cycle, and maximum-depth behavior', async () => {
    const harness = createHarness({
      'source.md': '# Source',
      'target.md': '# Target',
    });
    const self = await harness.resolve('source.md', '![[source]]');
    const context = createRenderContext();
    context.enter(root.joinPath('source.md'));
    context.enter(root.joinPath('target.md'));
    const cycle = await harness.resolve('source.md', '![[target]]', context);

    const deepContext = createRenderContext();
    for (let depth = 0; depth < NOTE_EMBED_MAX_DEPTH; depth++) {
      deepContext.enter(root.joinPath(`ancestor-${depth}.md`));
    }
    const tooDeep = await harness.resolve(
      'source.md',
      '![[target]]',
      deepContext
    );
    const selfFragmentContext = createRenderContext();
    const sourceUri = root.joinPath('source.md');
    selfFragmentContext.enter(sourceUri);
    selfFragmentContext.enter(sourceUri.with({ fragment: 'Part' }));
    const repeatedSelfFragment = await harness.resolve(
      'source.md',
      '![[#Part]]',
      selfFragmentContext
    );

    expect(self.status).toBe('cycle');
    expect(cycle.status).toBe('cycle');
    expect(tooDeep.status).toBe('depth');
    expect(repeatedSelfFragment.status).toBe('cycle');
  });
});
