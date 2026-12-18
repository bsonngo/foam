import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AttachmentResourceProvider,
  createMarkdownParser,
  defaultAttachmentExtensions,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { IDataStore } from '@foam/core';
import {
  isCanonicalPathWithinRoots,
  readBoundedMarkdown,
} from '../bounded-markdown-reader';
import { createHoverProvider } from '../hover-provider';

function setupHoverWorkspace(
  files: Record<string, string | null>,
  options: {
    openDocuments?: Record<string, { text: string; withinLimit?: boolean }>;
    isHoverEnabled?: () => boolean;
    directoryMode?: 'resolve' | 'disabled';
    isCanonicalPathPermitted?: (uri: URI) => Promise<boolean>;
    readMarkdown?: (
      uri: URI,
      maxBytes: number
    ) => Promise<string | null | { oversized: true }>;
    extraRoots?: URI[];
    attachmentFiles?: string[];
  } = {}
) {
  const root = URI.file('/workspace');
  const roots = [root, ...(options.extraRoots ?? [])];
  const parser = createMarkdownParser();
  const dataStore: IDataStore = {
    list: async () => [
      ...Object.keys(files).map(rel => root.joinPath(rel)),
      ...(options.attachmentFiles ?? []).map(rel => root.joinPath(rel)),
    ],
    read: async (uri: URI) => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      return files[rel] ?? null;
    },
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async (uri: URI) => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      return (
        (Object.hasOwn(files, rel) && files[rel] !== null) ||
        (options.attachmentFiles ?? []).includes(rel)
      );
    },
  };
  const workspace = new FoamWorkspace(roots, '.md');
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  if (options.attachmentFiles?.length) {
    workspace.registerProvider(
      new AttachmentResourceProvider(defaultAttachmentExtensions)
    );
  }
  for (const [rel, content] of Object.entries(files)) {
    if (content !== null) {
      const uri = root.joinPath(rel);
      workspace.set(parser.parse(uri, content));
    }
  }
  for (const rel of options.attachmentFiles ?? []) {
    const uri = root.joinPath(rel);
    const isImg = /\.(png|jpe?g|gif|webp)$/i.test(rel);
    workspace.set({
      uri,
      type: isImg ? 'image' : 'attachment',
      title: uri.getName(),
      properties: {},
      links: [],
      tags: [],
      sections: [],
      blocks: [],
      aliases: [],
      footnotes: [],
      tasks: [],
    });
  }

  const openDocs = options.openDocuments ?? {};
  const provideHover = createHoverProvider({
    workspace,
    parser,
    isHoverEnabled: options.isHoverEnabled ?? (() => true),
    getOpenDocument: uri => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      if (!Object.hasOwn(openDocs, rel)) return undefined;
      const entry = openDocs[rel];
      return {
        uri,
        getText: () => entry.text,
        isWithinLimit:
          entry.withinLimit === undefined
            ? undefined
            : () => entry.withinLimit!,
      };
    },
    readMarkdown:
      options.readMarkdown ??
      (async uri => {
        const rel = uri.path.replace(/^\/workspace\//, '');
        return Object.hasOwn(files, rel) ? files[rel] : null;
      }),
    isCanonicalPathPermitted:
      options.isCanonicalPathPermitted ?? (async () => true),
    exists: async uri => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      return (
        (Object.hasOwn(files, rel) && files[rel] !== null) ||
        (options.attachmentFiles ?? []).includes(rel)
      );
    },
  });

  return { root, workspace, provideHover };
}

describe('hover provider (P05-S3)', () => {
  it('resolves [[note]] and strips YAML frontmatter', async () => {
    const { root, provideHover } = setupHoverWorkspace({
      'source.md': 'See [[target]] for details.',
      'target.md': [
        '---',
        'title: Target Title',
        'tags: [alpha]',
        '---',
        '',
        '# Target Title',
        '',
        'First paragraph.',
      ].join('\n'),
    });

    const result = await provideHover(
      root.joinPath('source.md'),
      'See [[target]] for details.',
      { line: 0, character: 8 }
    );

    expect(result).toEqual({
      status: 'ok',
      kind: 'note',
      range: {
        start: { line: 0, character: 4 },
        end: { line: 0, character: 14 },
      },
      title: 'Target Title',
      subtitle: 'target.md',
      content: '# Target Title\n\nFirst paragraph.',
      truncated: false,
    });
  });

  it('resolves alias links, Markdown links, explicit paths, and directory index links', async () => {
    const { root, provideHover } = setupHoverWorkspace({
      'source.md': [
        '[[target|Custom Alias]]',
        '[Link](sub/guide.md)',
        '[[docs]]',
      ].join('\n'),
      'target.md': '# Target\n\nAlias body.',
      'sub/guide.md': '# Guide\n\nExplicit relative path.',
      'docs/index.md': '# Docs Index\n\nDirectory index body.',
    });

    const aliasRes = await provideHover(
      root.joinPath('source.md'),
      '[[target|Custom Alias]]\n[Link](sub/guide.md)\n[[docs]]',
      { line: 0, character: 12 }
    );
    expect(aliasRes).toMatchObject({
      status: 'ok',
      kind: 'note',
      title: 'Target',
      subtitle: 'target.md',
      content: '# Target\n\nAlias body.',
    });

    const mdRes = await provideHover(
      root.joinPath('source.md'),
      '[[target|Custom Alias]]\n[Link](sub/guide.md)\n[[docs]]',
      { line: 1, character: 3 }
    );
    expect(mdRes).toMatchObject({
      status: 'ok',
      kind: 'note',
      title: 'Guide',
      subtitle: 'sub/guide.md',
      content: '# Guide\n\nExplicit relative path.',
    });

    const dirRes = await provideHover(
      root.joinPath('source.md'),
      '[[target|Custom Alias]]\n[Link](sub/guide.md)\n[[docs]]',
      { line: 2, character: 4 }
    );
    expect(dirRes).toMatchObject({
      status: 'ok',
      kind: 'note',
      title: 'Docs Index',
      subtitle: 'docs/index.md',
      content: '# Docs Index\n\nDirectory index body.',
    });
  });

  it('resolves heading links (exact and slug) and block links (paragraph & heading, stripping ^block-id)', async () => {
    const targetDoc = [
      '# Target Note',
      '',
      '## Cài đặt',
      '',
      'Installation steps.',
      '',
      '### Nested',
      '',
      'Nested detail.',
      '',
      '## Other',
      '',
      'Paragraph block text. ^blk-1',
      '',
      '## Head Block ^blk-head',
      '',
      'Head block body.',
    ].join('\n');

    const sourceDoc = [
      '[[target#Cài đặt]]',
      '[Slug](target.md#cài-đặt)',
      '[[target#^blk-1]]',
      '[[target#^blk-head]]',
    ].join('\n');

    const { root, provideHover } = setupHoverWorkspace({
      'source.md': sourceDoc,
      'target.md': targetDoc,
    });

    const exactHeading = await provideHover(
      root.joinPath('source.md'),
      sourceDoc,
      { line: 0, character: 10 }
    );
    expect(exactHeading).toMatchObject({
      status: 'ok',
      kind: 'section',
      title: 'Target Note › Cài đặt',
      subtitle: 'target.md',
    });
    if (exactHeading.status === 'ok' && exactHeading.kind === 'section') {
      expect(exactHeading.content).toContain('Installation steps.');
      expect(exactHeading.content).toContain('Nested detail.');
      expect(exactHeading.content).not.toContain('Paragraph block text.');
    }

    const slugHeading = await provideHover(
      root.joinPath('source.md'),
      sourceDoc,
      { line: 1, character: 8 }
    );
    expect(slugHeading).toMatchObject({
      status: 'ok',
      kind: 'section',
      title: 'Target Note › Cài đặt',
    });

    const paraBlock = await provideHover(
      root.joinPath('source.md'),
      sourceDoc,
      { line: 2, character: 10 }
    );
    expect(paraBlock).toEqual({
      status: 'ok',
      kind: 'block',
      range: {
        start: { line: 2, character: 0 },
        end: { line: 2, character: 17 },
      },
      title: 'Target Note › ^blk-1',
      subtitle: 'target.md',
      content: 'Paragraph block text.',
      truncated: false,
    });

    const headBlock = await provideHover(
      root.joinPath('source.md'),
      sourceDoc,
      { line: 3, character: 12 }
    );
    expect(headBlock).toMatchObject({
      status: 'ok',
      kind: 'block',
      title: 'Target Note › ^blk-head',
    });
    if (headBlock.status === 'ok' && headBlock.kind === 'block') {
      expect(headBlock.content).toContain('Head block body.');
      expect(headBlock.content).not.toContain('^blk-head');
    }
  });

  it('resolves same-note links from dirty source text and dirty open target documents', async () => {
    const dirtySource = [
      '[[#Dirty Local]]',
      '[[#^local-blk]]',
      '[Self](#dirty-local)',
      '[[target#Live Section]]',
      '',
      '## Dirty Local',
      '',
      'Unsaved source heading body.',
      '',
      'Unsaved local block. ^local-blk',
    ].join('\n');

    const { root, provideHover } = setupHoverWorkspace(
      {
        'source.md': '# Old source',
        'target.md': '# Old Target\n\nOld disk body.',
      },
      {
        openDocuments: {
          'target.md': {
            text: '# Live Target\n\n## Live Section\n\nUnsaved target section body.',
          },
        },
      }
    );

    const selfSec = await provideHover(
      root.joinPath('source.md'),
      dirtySource,
      { line: 0, character: 5 }
    );
    expect(selfSec).toMatchObject({
      status: 'ok',
      kind: 'section',
      content: expect.stringContaining('Unsaved source heading body.'),
    });

    const selfBlk = await provideHover(
      root.joinPath('source.md'),
      dirtySource,
      { line: 1, character: 6 }
    );
    expect(selfBlk).toMatchObject({
      status: 'ok',
      kind: 'block',
      content: 'Unsaved local block.',
    });

    const selfMd = await provideHover(root.joinPath('source.md'), dirtySource, {
      line: 2,
      character: 3,
    });
    expect(selfMd).toMatchObject({
      status: 'ok',
      kind: 'section',
      content: expect.stringContaining('Unsaved source heading body.'),
    });

    const dirtyTarget = await provideHover(
      root.joinPath('source.md'),
      dirtySource,
      { line: 3, character: 10 }
    );
    expect(dirtyTarget).toMatchObject({
      status: 'ok',
      kind: 'section',
      title: 'Live Target › Live Section',
      content: expect.stringContaining('Unsaved target section body.'),
    });
  });

  it('returns ambiguous status with at most 5 workspace-relative candidates and handles duplicate headings/blocks', async () => {
    const files: Record<string, string> = {
      'source.md': '[[dup]] [[dups#Same]] [[dups#^dup-blk]]',
      'dups.md': [
        '## Same',
        'One',
        '## Same',
        'Two',
        'Block A ^dup-blk',
        '',
        'Block B ^dup-blk',
      ].join('\n'),
    };
    for (let i = 1; i <= 7; i++) {
      files[`d${i}/dup.md`] = `# Dup ${i}`;
    }

    const { root, provideHover } = setupHoverWorkspace(files);
    const sourceText = files['source.md']!;

    const ambigNote = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: 3 }
    );
    expect(ambigNote).toEqual({
      status: 'ok',
      kind: 'ambiguous',
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 7 },
      },
      title: 'dup',
      candidates: [
        'd1/dup.md',
        'd2/dup.md',
        'd3/dup.md',
        'd4/dup.md',
        'd5/dup.md',
      ],
      totalCandidates: 7,
    });
    expect(JSON.stringify(ambigNote)).not.toContain('/workspace/');

    const dupHeading = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('dups#Same') + 2 }
    );
    expect(dupHeading).toEqual({
      status: 'ok',
      kind: 'ambiguous',
      range: {
        start: { line: 0, character: sourceText.indexOf('[[dups#Same]]') },
        end: { line: 0, character: sourceText.indexOf('[[dups#Same]]') + 13 },
      },
      title: 'dups#Same',
      candidates: [],
      totalCandidates: 2,
    });

    const dupBlock = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('dups#^dup-blk') + 2 }
    );
    expect(dupBlock).toMatchObject({
      status: 'ok',
      kind: 'ambiguous',
      title: 'dups#^dup-blk',
    });
  });

  it('returns read-only missing status for missing notes and missing fragments, and metadata only for media', async () => {
    const sourceText =
      '[[missing]] [[target#NoSuchSection]] [[pic.png]] [[clip.wav]]';
    const { root, provideHover } = setupHoverWorkspace(
      {
        'source.md': sourceText,
        'target.md': '# Target\n\nBody.',
      },
      {
        attachmentFiles: ['pic.png', 'clip.wav'],
      }
    );

    const missingNote = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: 4 }
    );
    expect(missingNote).toEqual({
      status: 'ok',
      kind: 'missing',
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 11 },
      },
      title: 'missing',
      reason: 'note',
    });

    const missingFrag = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('NoSuchSection') }
    );
    expect(missingFrag).toEqual({
      status: 'ok',
      kind: 'missing',
      range: {
        start: {
          line: 0,
          character: sourceText.indexOf('[[target#NoSuchSection]]'),
        },
        end: {
          line: 0,
          character: sourceText.indexOf('[[target#NoSuchSection]]') + 24,
        },
      },
      title: 'target#NoSuchSection',
      reason: 'fragment',
    });

    const imgMeta = await provideHover(root.joinPath('source.md'), sourceText, {
      line: 0,
      character: sourceText.indexOf('pic.png'),
    });
    expect(imgMeta).toEqual({
      status: 'ok',
      kind: 'media',
      range: {
        start: { line: 0, character: sourceText.indexOf('[[pic.png]]') },
        end: { line: 0, character: sourceText.indexOf('[[pic.png]]') + 11 },
      },
      title: 'pic.png',
      subtitle: 'Image • pic.png',
    });

    const audioMeta = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('clip.wav') }
    );
    expect(audioMeta).toEqual({
      status: 'ok',
      kind: 'media',
      range: {
        start: { line: 0, character: sourceText.indexOf('[[clip.wav]]') },
        end: { line: 0, character: sourceText.indexOf('[[clip.wav]]') + 12 },
      },
      title: 'clip.wav',
      subtitle: 'Attachment • clip.wav',
    });
  });

  it('truncates long notes to 20 lines and 16 KiB UTF-8, and rejects oversized closed/open targets', async () => {
    const manyLines = Array.from(
      { length: 40 },
      (_, i) => `Line ${i + 1}`
    ).join('\n');
    const largeUtf8 = '😀'.repeat(6000); // > 16 KiB UTF-8 in a single line
    const sourceText = '[[long]] [[wide]] [[huge-disk]] [[huge-open]]';
    const { root, provideHover } = setupHoverWorkspace(
      {
        'source.md': sourceText,
        'long.md': manyLines,
        'wide.md': largeUtf8,
        'huge-disk.md': '# Huge Disk',
        'huge-open.md': '# Huge Open',
      },
      {
        openDocuments: {
          'huge-open.md': { text: '# Huge', withinLimit: false },
        },
        readMarkdown: async uri => {
          if (uri.path.endsWith('huge-disk.md')) return { oversized: true };
          if (uri.path.endsWith('long.md')) return manyLines;
          if (uri.path.endsWith('wide.md')) return largeUtf8;
          return null;
        },
      }
    );

    const longRes = await provideHover(root.joinPath('source.md'), sourceText, {
      line: 0,
      character: 3,
    });
    expect(longRes.status).toBe('ok');
    if (longRes.status === 'ok' && longRes.kind === 'note') {
      expect(longRes.truncated).toBe(true);
      expect(longRes.content.split('\n').length).toBeLessThanOrEqual(20);
      expect(longRes.extraLines).toBeGreaterThan(0);
    }

    const wideRes = await provideHover(root.joinPath('source.md'), sourceText, {
      line: 0,
      character: sourceText.indexOf('wide') + 1,
    });
    expect(wideRes.status).toBe('ok');
    if (wideRes.status === 'ok' && wideRes.kind === 'note') {
      expect(wideRes.truncated).toBe(true);
      expect(Buffer.byteLength(wideRes.content, 'utf8')).toBeLessThanOrEqual(
        16 * 1024
      );
    }

    const hugeDisk = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('huge-disk') + 1 }
    );
    expect(hugeDisk).toMatchObject({
      status: 'ok',
      kind: 'note',
      truncated: true,
      content: '',
    });

    const hugeOpen = await provideHover(
      root.joinPath('source.md'),
      sourceText,
      { line: 0, character: sourceText.indexOf('huge-open') + 1 }
    );
    expect(hugeOpen).toMatchObject({
      status: 'ok',
      kind: 'note',
      truncated: true,
      content: '',
    });
  });

  it('respects foam.links.hover.enable = false and ignores code blocks, inline code, and embeds', async () => {
    const sourceText = [
      '`[[target]]`',
      '```md',
      '[[target]]',
      '```',
      '![[target]]',
      '[[target]]',
    ].join('\n');
    const { root, provideHover } = setupHoverWorkspace(
      {
        'source.md': sourceText,
        'target.md': '# Target',
      },
      { isHoverEnabled: () => false }
    );

    expect(
      await provideHover(root.joinPath('source.md'), sourceText, {
        line: 5,
        character: 4,
      })
    ).toEqual({ status: 'none' });

    const enabled = setupHoverWorkspace({
      'source.md': sourceText,
      'target.md': '# Target',
    });
    expect(
      await enabled.provideHover(
        enabled.root.joinPath('source.md'),
        sourceText,
        {
          line: 0,
          character: 4,
        }
      )
    ).toEqual({ status: 'none' });
    expect(
      await enabled.provideHover(
        enabled.root.joinPath('source.md'),
        sourceText,
        {
          line: 2,
          character: 4,
        }
      )
    ).toEqual({ status: 'none' });
    expect(
      await enabled.provideHover(
        enabled.root.joinPath('source.md'),
        sourceText,
        {
          line: 4,
          character: 4,
        }
      )
    ).toEqual({ status: 'none' });
  });

  it('rejects out-of-workspace targets, traversal, disallowed schemes, and symlink escapes (disk and dirty open doc)', async () => {
    const sourceText = [
      '[Out](../outside.md)',
      '[Web](https://example.com)',
      '[Cmd](command:workbench.action.openSettings)',
      '[File](file:///etc/passwd)',
      '[[../outside]]',
    ].join('\n');

    const { root, provideHover } = setupHoverWorkspace({
      'source.md': sourceText,
      'outside.md': '# Should not leak',
    });

    for (let line = 0; line < 5; line++) {
      expect(
        await provideHover(root.joinPath('source.md'), sourceText, {
          line,
          character: 4,
        })
      ).toEqual({ status: 'none' });
    }

    // Real filesystem symlink/junction test for both disk and dirty open doc
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'foam-hover-sec-'));
    try {
      const wsDir = path.join(tmp, 'ws');
      const outsideDir = path.join(tmp, 'outside');
      await mkdir(wsDir, { recursive: true });
      await mkdir(outsideDir, { recursive: true });
      await writeFile(path.join(outsideDir, 'secret.md'), '# Secret Outside');
      await writeFile(path.join(wsDir, 'source.md'), '[[escape]]');
      const linkedDir = path.join(wsDir, 'linked');
      await symlink(
        outsideDir,
        linkedDir,
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      const wsRoot = URI.file(wsDir);
      const parser = createMarkdownParser();
      const ws = new FoamWorkspace([wsRoot], '.md');
      ws.set(parser.parse(wsRoot.joinPath('source.md'), '[[linked/secret]]'));
      ws.set(
        parser.parse(wsRoot.joinPath('linked/secret.md'), '# Secret Linked')
      );

      // Even if the symlinked file is open and dirty in VS Code, canonical path check must block it.
      const hoverOnDirtySymlink = createHoverProvider({
        workspace: ws,
        parser,
        isHoverEnabled: () => true,
        getOpenDocument: uri =>
          uri.path.endsWith('secret.md')
            ? { uri, getText: () => '# Dirty Secret Content' }
            : undefined,
        readMarkdown: (uri, maxBytes) =>
          readBoundedMarkdown(uri, ws.roots, maxBytes),
        isCanonicalPathPermitted: uri =>
          isCanonicalPathWithinRoots(uri, ws.roots),
      });

      const blockedDirty = await hoverOnDirtySymlink(
        wsRoot.joinPath('source.md'),
        '[[linked/secret]]',
        { line: 0, character: 6 }
      );
      expect(blockedDirty).toEqual({ status: 'none' });

      // Closed symlinked file also blocked
      const hoverOnClosedSymlink = createHoverProvider({
        workspace: ws,
        parser,
        isHoverEnabled: () => true,
        getOpenDocument: () => undefined,
        readMarkdown: (uri, maxBytes) =>
          readBoundedMarkdown(uri, ws.roots, maxBytes),
        isCanonicalPathPermitted: uri =>
          isCanonicalPathWithinRoots(uri, ws.roots),
      });
      const blockedClosed = await hoverOnClosedSymlink(
        wsRoot.joinPath('source.md'),
        '[[linked/secret]]',
        { line: 0, character: 6 }
      );
      expect(blockedClosed).toEqual({ status: 'none' });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
