import { describe, expect, it } from 'vitest';
import {
  createMarkdownParser,
  FoamGraph,
  FoamTags,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { IDataStore } from '@foam/core';
import { MAX_COMPLETION_ITEMS } from '../../shared/protocol';
import { createCompletionProvider } from '../completion-provider';

function buildWorkspace(
  files: Record<string, string>,
  roots = [URI.file('/workspace')]
) {
  const parser = createMarkdownParser();
  const dataStore: IDataStore = {
    list: async () => [],
    read: async () => null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => false,
  };
  const ws = new FoamWorkspace(roots, '.md');
  ws.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  for (const [rel, content] of Object.entries(files)) {
    const uri = rel.startsWith('/') ? URI.file(rel) : roots[0].joinPath(rel);
    ws.set(parser.parse(uri, content));
  }
  const graph = FoamGraph.fromWorkspace(ws);
  return { root: roots[0], ws, graph };
}

describe('host completion-provider (P05-S2a)', () => {
  it('returns none outside completion contexts (plain text, alias divider, headings, invalid hashtag, unrelated YAML key)', () => {
    const { root, ws, graph } = buildWorkspace({
      'src.md': 'Plain [[note|Alias]] # Title',
      'note.md': '# Note\n\n## Sec\n\nBody ^blk\n',
    });
    const parser = createMarkdownParser();
    const tags = FoamTags.fromWorkspace(ws);
    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        tags,
        parser,
        getOptions: () => ({
          labelStyle: 'path',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });
      const text = 'Plain [[note|Alias]] # Title';
      expect(
        provide(root.joinPath('src.md'), text, { line: 0, character: 3 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '[[note|Al', { line: 0, character: 9 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '# Title', { line: 0, character: 4 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '##', { line: 0, character: 2 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '#$', { line: 0, character: 2 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '---\ntags: a\ntitle: b', {
          line: 2,
          character: 8,
        })
      ).toEqual({ status: 'none' });
    } finally {
      tags.dispose();
      graph.dispose();
      ws.dispose();
    }
  });

  it('returns notes, aliases, placeholders, dir-index, disambiguated duplicates, and accent-insensitive matches without absolute path leakage', () => {
    const rootA = URI.file('/private/root-a');
    const rootB = URI.file('/private/root-b');
    const parser = createMarkdownParser();
    const dataStore: IDataStore = {
      list: async () => [],
      read: async () => null,
      write: async () => {},
      delete: async () => {},
      move: async () => {},
      exists: async () => false,
    };
    const ws = new FoamWorkspace([rootA, rootB], '.md');
    ws.registerProvider(new MarkdownResourceProvider(dataStore, parser));
    ws.set(parser.parse(rootA.joinPath('src.md'), '# Src\n'))
      .set(
        parser.parse(
          rootA.joinPath('cai-dat.md'),
          '---\nalias: Hướng dẫn\n---\n# Cài đặt\n\n[[future-note]]\n'
        )
      )
      .set(parser.parse(rootA.joinPath('alpha/dup.md'), '# Dup A\n'))
      .set(parser.parse(rootB.joinPath('beta/dup.md'), '# Dup B\n'))
      .set(parser.parse(rootA.joinPath('topic/index.md'), '# Topic\n'))
      .set(parser.parse(URI.file('/outside/secret.md'), '# Secret\n'));
    const graph = FoamGraph.fromWorkspace(ws);

    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        getOptions: () => ({
          labelStyle: 'title',
          useAlias: 'whenPathDiffersFromTitle',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });

      const res = provide(rootA.joinPath('src.md'), 'See [[cai', {
        line: 0,
        character: 9,
      });
      expect(res.status).toBe('ok');
      if (res.status !== 'ok') return;

      expect(res.from).toEqual({ line: 0, character: 6 });
      expect(res.to).toEqual({ line: 0, character: 9 });
      expect(res.truncated).toBe(false);
      expect(res.items.some(i => i.insertText === 'cai-dat|Cài đặt')).toBe(
        true
      );
      // Outside-workspace note must not appear
      expect(JSON.stringify(res.items)).not.toContain('/outside/');
      expect(JSON.stringify(res.items)).not.toContain('/private/');

      // Multi-root duplicate paths stay distinguishable without absolute prefix
      const dupRes = provide(rootA.joinPath('src.md'), '[[dup', {
        line: 0,
        character: 5,
      });
      expect(dupRes.status).toBe('ok');
      if (dupRes.status !== 'ok') return;
      expect(dupRes.items.map(i => i.detail)).toEqual(
        expect.arrayContaining(['root-a/alpha/dup.md', 'root-b/beta/dup.md'])
      );

      // Empty query returns notes, aliases, directory index, and placeholders
      const allRes = provide(rootA.joinPath('src.md'), '[[', {
        line: 0,
        character: 2,
      });
      expect(allRes.status).toBe('ok');
      if (allRes.status !== 'ok') return;
      expect(allRes.items.some(i => i.kind === 'alias')).toBe(true);
      expect(allRes.items.some(i => i.kind === 'placeholder')).toBe(true);
      expect(allRes.items.some(i => i.insertText === 'topic|Topic')).toBe(true);
    } finally {
      graph.dispose();
      ws.dispose();
    }
  });

  it('caps items at MAX_COMPLETION_ITEMS with truncated=true and rejects invalid source/position', () => {
    const files: Record<string, string> = { 'src.md': '# Src\n' };
    for (let i = 0; i < MAX_COMPLETION_ITEMS + 25; i++) {
      files[`note-${String(i).padStart(4, '0')}.md`] = `# Note ${i}\n`;
    }
    const { root, ws, graph } = buildWorkspace(files);
    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        getOptions: () => ({
          labelStyle: 'identifier',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });

      const capped = provide(root.joinPath('src.md'), '[[', {
        line: 0,
        character: 2,
      });
      expect(capped.status).toBe('ok');
      if (capped.status === 'ok') {
        expect(capped.items).toHaveLength(MAX_COMPLETION_ITEMS);
        expect(capped.truncated).toBe(true);
      }

      expect(
        provide(URI.file('/outside/src.md'), '[[', { line: 0, character: 2 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '[[', { line: 5, character: 0 })
      ).toEqual({ status: 'none' });
    } finally {
      graph.dispose();
      ws.dispose();
    }
  });
});

describe('host completion-provider (P05-S2b)', () => {
  it('completes same-note and cross-note headings and blocks, preferring live/dirty text and explicit paths', () => {
    const { root, ws, graph } = buildWorkspace({
      'folder/src.md': '# Source\n',
      'folder/sibling.md':
        '# Sibling\n\n## Nested Heading\n\nSib body ^sib-blk\n',
      'guide.md':
        '# Guide\n\n## Hướng dẫn cài đặt\n\nParagraph text ^intro-blk\n',
      'alpha/dup.md': '# Alpha Dup\n\n## Alpha Sec\n\nA ^a-blk\n',
      'beta/dup.md': '# Beta Dup\n\n## Beta Sec\n\nB ^b-blk\n',
      '/outside/secret.md': '# Secret\n\n## Leak\n\nS ^secret-blk\n',
    });
    const parser = createMarkdownParser();
    const tags = FoamTags.fromWorkspace(ws);
    const dirtyDocs = new Map<string, string>();

    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        tags,
        parser,
        getOpenDocumentText: uri => dirtyDocs.get(uri.asPlain().toString()),
        getOptions: () => ({
          labelStyle: 'identifier',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });

      // Same-note headings from live unsaved text
      const liveSrc =
        '# Live Title\n\n## Live Section\n\nPara ^live-blk\n\nSee [[#huo';
      const selfSec = provide(root.joinPath('folder/src.md'), '[[#Li', {
        line: 0,
        character: 5,
      });
      expect(selfSec).toEqual({
        status: 'ok',
        from: { line: 0, character: 3 },
        to: { line: 0, character: 5 },
        items: [],
        truncated: false,
      });

      const selfLiveSec = provide(
        root.joinPath('folder/src.md'),
        '# Live Title\n\n## Live Section\n\nSee [[#Live',
        { line: 4, character: 11 }
      );
      expect(selfLiveSec.status).toBe('ok');
      if (selfLiveSec.status === 'ok') {
        expect(selfLiveSec.from).toEqual({ line: 4, character: 7 });
        expect(selfLiveSec.to).toEqual({ line: 4, character: 11 });
        expect(selfLiveSec.items).toEqual([
          expect.objectContaining({
            label: 'Live Title',
            insertText: 'Live Title',
            kind: 'section',
          }),
          expect.objectContaining({
            label: 'Live Section',
            insertText: 'Live Section',
            kind: 'section',
          }),
        ]);
      }

      // Same-note blocks from live text
      const selfBlk = provide(
        root.joinPath('folder/src.md'),
        'Para ^live-blk\n\n[[#^li',
        { line: 2, character: 6 }
      );
      expect(selfBlk.status).toBe('ok');
      if (selfBlk.status === 'ok') {
        expect(selfBlk.from).toEqual({ line: 2, character: 3 });
        expect(selfBlk.items).toEqual([
          expect.objectContaining({
            label: '^live-blk',
            insertText: '^live-blk',
            kind: 'block',
            detail: 'paragraph',
          }),
        ]);
      }

      // Cross-note heading with Vietnamese accent-insensitive filter
      const crossSec = provide(
        root.joinPath('folder/src.md'),
        '[[guide#huong',
        {
          line: 0,
          character: 13,
        }
      );
      expect(crossSec.status).toBe('ok');
      if (crossSec.status === 'ok') {
        expect(crossSec.from).toEqual({ line: 0, character: 8 });
        expect(crossSec.to).toEqual({ line: 0, character: 13 });
        expect(crossSec.items.map(i => i.insertText)).toContain(
          'Hướng dẫn cài đặt'
        );
      }

      // Explicit relative paths (./ and ../) and folder/path
      const relSibling = provide(
        root.joinPath('folder/src.md'),
        '[[./sibling#Nes',
        { line: 0, character: 15 }
      );
      expect(relSibling.status).toBe('ok');
      if (relSibling.status === 'ok') {
        expect(relSibling.items.map(i => i.insertText)).toEqual([
          'Nested Heading',
        ]);
      }
      const relParent = provide(
        root.joinPath('folder/src.md'),
        '[[../guide#^int',
        { line: 0, character: 15 }
      );
      expect(relParent.status).toBe('ok');
      if (relParent.status === 'ok') {
        expect(relParent.items.map(i => i.insertText)).toEqual(['^intro-blk']);
      }

      // Dirty open target TextDocument overrides stale workspace sections/blocks
      dirtyDocs.set(
        root.joinPath('guide.md').asPlain().toString(),
        '# Guide\n\n## Dirty Heading\n\nFresh ^dirty-blk\n'
      );
      const dirtySec = provide(root.joinPath('folder/src.md'), '[[guide#Dir', {
        line: 0,
        character: 11,
      });
      expect(dirtySec.status).toBe('ok');
      if (dirtySec.status === 'ok') {
        expect(dirtySec.items.map(i => i.insertText)).toEqual([
          'Dirty Heading',
        ]);
      }
      const dirtyBlk = provide(root.joinPath('folder/src.md'), '[[guide#^dir', {
        line: 0,
        character: 12,
      });
      expect(dirtyBlk.status).toBe('ok');
      if (dirtyBlk.status === 'ok') {
        expect(dirtyBlk.items.map(i => i.insertText)).toEqual(['^dirty-blk']);
      }

      // Ambiguous target returns none, explicit folder path resolves uniquely
      expect(
        provide(root.joinPath('folder/src.md'), '[[dup#', {
          line: 0,
          character: 6,
        })
      ).toEqual({ status: 'none' });
      const explicitDup = provide(
        root.joinPath('folder/src.md'),
        '[[alpha/dup#',
        { line: 0, character: 12 }
      );
      expect(explicitDup.status).toBe('ok');
      if (explicitDup.status === 'ok') {
        expect(explicitDup.items.map(i => i.insertText)).toEqual([
          'Alpha Dup',
          'Alpha Sec',
        ]);
      }

      // Missing and out-of-workspace targets return none (plus no path leakage)
      expect(
        provide(root.joinPath('folder/src.md'), '[[nonexistent#', {
          line: 0,
          character: 14,
        })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('folder/src.md'), '[[secret#', {
          line: 0,
          character: 9,
        })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('folder/src.md'), '[[../../outside/secret#', {
          line: 0,
          character: 23,
        })
      ).toEqual({ status: 'none' });
      expect(liveSrc.length).toBeGreaterThan(0);
    } finally {
      tags.dispose();
      graph.dispose();
      ws.dispose();
    }
  });

  it('suppresses duplicate headings (including slug collisions) and duplicate block IDs while preserving unique ones', () => {
    const { root, ws, graph } = buildWorkspace({
      'src.md': '# Src\n',
      'dups.md': [
        '# Unique Title',
        '',
        '## Repeated',
        '',
        '## Repeated',
        '',
        '## Foo Bar',
        '',
        '## foo-bar',
        '',
        '## Unique Tail',
        '',
        'Line A ^dup-blk',
        '',
        'Line B ^dup-blk',
        '',
        'Line C ^uniq-blk',
        '',
      ].join('\n'),
    });
    const parser = createMarkdownParser();
    const tags = FoamTags.fromWorkspace(ws);
    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        tags,
        parser,
        getOptions: () => ({
          labelStyle: 'identifier',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });

      const secRes = provide(root.joinPath('src.md'), '[[dups#', {
        line: 0,
        character: 7,
      });
      expect(secRes.status).toBe('ok');
      if (secRes.status === 'ok') {
        expect(secRes.items.map(i => i.insertText)).toEqual([
          'Unique Title',
          'Unique Tail',
        ]);
      }

      const blkRes = provide(root.joinPath('src.md'), '[[dups#^', {
        line: 0,
        character: 8,
      });
      expect(blkRes.status).toBe('ok');
      if (blkRes.status === 'ok') {
        expect(blkRes.items.map(i => i.insertText)).toEqual(['^uniq-blk']);
      }
    } finally {
      tags.dispose();
      graph.dispose();
      ws.dispose();
    }
  });

  it('completes tags in body and YAML frontmatter with exact replacement ranges, accent matching, and bounds', () => {
    const files: Record<string, string> = {
      'src.md': '# Src\n',
      'tagged.md': [
        '---',
        'tags: [hướng-dẫn, project/alpha]',
        '---',
        '# Tagged',
        '',
        'Body #primary #secondary',
        '',
      ].join('\n'),
    };
    const { root, ws, graph } = buildWorkspace(files);
    const parser = createMarkdownParser();
    const tags = FoamTags.fromWorkspace(ws);
    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        tags,
        parser,
        getOptions: () => ({
          labelStyle: 'identifier',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });

      // Body hashtag + Vietnamese accent-insensitive matching
      const bodyTag = provide(root.joinPath('src.md'), 'Here #huong', {
        line: 0,
        character: 11,
      });
      expect(bodyTag).toEqual({
        status: 'ok',
        from: { line: 0, character: 6 },
        to: { line: 0, character: 11 },
        truncated: false,
        items: [
          expect.objectContaining({
            label: 'hướng-dẫn',
            insertText: 'hướng-dẫn',
            kind: 'tag',
          }),
        ],
      });

      // Mid-token cursor in body
      const midBody = provide(root.joinPath('src.md'), '#pri_extra', {
        line: 0,
        character: 4,
      });
      expect(midBody.status).toBe('ok');
      if (midBody.status === 'ok') {
        expect(midBody.from).toEqual({ line: 0, character: 1 });
        expect(midBody.to).toEqual({ line: 0, character: 10 });
        expect(midBody.items.map(i => i.insertText)).toContain('primary');
      }

      // YAML tags: value
      const yamlPlain = provide(root.joinPath('src.md'), '---\ntags: pri', {
        line: 1,
        character: 9,
      });
      expect(yamlPlain.status).toBe('ok');
      if (yamlPlain.status === 'ok') {
        expect(yamlPlain.from).toEqual({ line: 1, character: 6 });
        expect(yamlPlain.to).toEqual({ line: 1, character: 9 });
        expect(yamlPlain.items.map(i => i.insertText)).toEqual(['primary']);
      }

      // YAML tags: [value]
      const yamlBracket = provide(root.joinPath('src.md'), '---\ntags: [pro', {
        line: 1,
        character: 10,
      });
      expect(yamlBracket.status).toBe('ok');
      if (yamlBracket.status === 'ok') {
        expect(yamlBracket.from).toEqual({ line: 1, character: 7 });
        expect(yamlBracket.items.map(i => i.insertText)).toEqual([
          'project/alpha',
        ]);
      }

      // YAML tags: # and tags: #value replace leading # cleanly
      const yamlHash = provide(root.joinPath('src.md'), '---\ntags: #pri', {
        line: 1,
        character: 10,
      });
      expect(yamlHash.status).toBe('ok');
      if (yamlHash.status === 'ok') {
        expect(yamlHash.from).toEqual({ line: 1, character: 6 });
        expect(yamlHash.to).toEqual({ line: 1, character: 10 });
        expect(yamlHash.items.map(i => i.insertText)).toEqual(['primary']);
      }

      // Cursor BEFORE # in YAML `tags: #pkm` preserves trailing # without deleting it
      const yamlBeforeHash = provide(
        root.joinPath('src.md'),
        '---\ntags: #pkm',
        { line: 1, character: 6 }
      );
      expect(yamlBeforeHash.status).toBe('ok');
      if (yamlBeforeHash.status === 'ok') {
        expect(yamlBeforeHash.from).toEqual({ line: 1, character: 6 });
        expect(yamlBeforeHash.to).toEqual({ line: 1, character: 6 });
      }

      // YAML comma-separated values & dash-list items
      const yamlComma = provide(
        root.joinPath('src.md'),
        '---\ntags: primary, sec',
        { line: 1, character: 18 }
      );
      expect(yamlComma.status).toBe('ok');
      if (yamlComma.status === 'ok') {
        expect(yamlComma.from).toEqual({ line: 1, character: 15 });
        expect(yamlComma.items.map(i => i.insertText)).toEqual(['secondary']);
      }

      const yamlDash = provide(root.joinPath('src.md'), '---\ntags:\n  - sec', {
        line: 2,
        character: 7,
      });
      expect(yamlDash.status).toBe('ok');
      if (yamlDash.status === 'ok') {
        expect(yamlDash.from).toEqual({ line: 2, character: 4 });
        expect(yamlDash.items.map(i => i.insertText)).toEqual(['secondary']);
      }
    } finally {
      tags.dispose();
      graph.dispose();
      ws.dispose();
    }
  });
});

describe('P05-S2b final gate regressions', () => {
  function withProvider(
    files: Record<string, string>,
    run: (
      provide: ReturnType<typeof createCompletionProvider>,
      root: URI
    ) => void,
    roots = [URI.file('/workspace')],
    directoryMode: 'resolve' | 'disabled' = 'resolve'
  ) {
    const { root, ws, graph } = buildWorkspace(files, roots);
    const tags = FoamTags.fromWorkspace(ws);
    try {
      run(
        createCompletionProvider({
          workspace: ws,
          graph,
          tags,
          parser: createMarkdownParser(),
          getOptions: () => ({
            labelStyle: 'identifier',
            useAlias: 'never',
            linkFormat: 'wikilink',
            directoryMode,
          }),
        }),
        root
      );
    } finally {
      tags.dispose();
      graph.dispose();
      ws.dispose();
    }
  }

  it.each([
    ['[[target#Ov¦view]] after', 'Overview', 9, 15],
    ['[[target#^bl¦-old]] after', '^block', 9, 16],
    ['[[target#Ov¦view|alias]] after', 'Overview', 9, 15],
    ['#prim¦ZZ, after', 'primary', 1, 7],
    ['---\ntags: [#pri¦ZZ, secondary]\n---', 'primary', 7, 13],
    ['---\ntags:\n  - pri¦ZZ\n---', 'primary', 4, 9],
  ] as const)(
    'B01 replaces the complete token in %s',
    (marked, insertText, from, to) => {
      withProvider(
        {
          'src.md': '# Source',
          'target.md': '# Overview\n\nBody ^block\n\n#primary',
        },
        (provide, root) => {
          const before = marked.slice(0, marked.indexOf('¦'));
          const lines = before.split('\n');
          const line = lines.length - 1;
          const result = provide(
            root.joinPath('src.md'),
            marked.replace('¦', ''),
            {
              line,
              character: lines[line].length,
            }
          );
          expect(result).toMatchObject({
            status: 'ok',
            from: { line, character: from },
            to: { line, character: to },
            items: expect.arrayContaining([
              expect.objectContaining({ insertText }),
            ]),
          });
        }
      );
    }
  );

  it('B02 rejects raw ambiguity before filtering permissions or folding POSIX case', () => {
    withProvider(
      {
        'src.md': '# Source',
        'inside/dup.md': '# Inside',
        '/outside/dup.md': '# Outside',
        'a/case.md': '# Lower',
        'A/case.md': '# Upper',
      },
      (provide, root) => {
        const complete = (target: string) => {
          const text = `[[${target}#`;
          return provide(root.joinPath('src.md'), text, {
            line: 0,
            character: text.length,
          });
        };
        expect(complete('dup')).toEqual({ status: 'none' });
        expect(complete('case')).toEqual({ status: 'none' });
        expect(complete('./inside/dup')).toMatchObject({
          status: 'ok',
          items: [expect.objectContaining({ insertText: 'Inside' })],
        });
        expect(complete('./A/case')).toMatchObject({
          status: 'ok',
          items: [expect.objectContaining({ insertText: 'Upper' })],
        });
        expect(complete('../outside/dup')).toEqual({ status: 'none' });
      }
    );
  });

  it('B02 rejects ambiguous workspace-relative paths across roots', () => {
    withProvider(
      {
        'src.md': '# Source',
        'same.md': '# First',
        '/other/same.md': '# Second',
      },
      (provide, root) => {
        const complete = (target: string) => {
          const text = `[[${target}#`;
          return provide(root.joinPath('src.md'), text, {
            line: 0,
            character: text.length,
          });
        };
        expect(complete('/same')).toEqual({ status: 'none' });
        expect(complete('/other/same')).toMatchObject({
          status: 'ok',
          items: [expect.objectContaining({ insertText: 'Second' })],
        });
      },
      [URI.file('/workspace'), URI.file('/other')]
    );
  });

  it('B03 resolves the directory index suggested by S2a for headings and blocks', () => {
    withProvider(
      {
        'src.md': '# Source',
        'folder/index.md': '# Folder Title\n\nBody ^index-block',
      },
      (provide, root) => {
        const complete = (text: string) =>
          provide(root.joinPath('src.md'), text, {
            line: 0,
            character: text.length,
          });
        expect(complete('[[folder')).toMatchObject({
          status: 'ok',
          items: expect.arrayContaining([
            expect.objectContaining({ insertText: 'folder' }),
          ]),
        });
        expect(complete('[[folder#')).toMatchObject({
          status: 'ok',
          items: [expect.objectContaining({ insertText: 'Folder Title' })],
        });
        expect(complete('[[folder#^')).toMatchObject({
          status: 'ok',
          items: [expect.objectContaining({ insertText: '^index-block' })],
        });
      }
    );
  });

  it('B03 preserves disabled directory mode, ordinary note priority and ambiguous directories', () => {
    const files = {
      'src.md': '# Source',
      'folder/index.md': '# Directory',
      'folder.md': '# Ordinary',
      'a/dup/index.md': '# A',
      'b/dup/index.md': '# B',
      'only/index.md': '# Only',
    };
    const check = (
      provide: ReturnType<typeof createCompletionProvider>,
      root: URI
    ) => {
      const complete = (text: string) =>
        provide(root.joinPath('src.md'), text, {
          line: 0,
          character: text.length,
        });
      expect(complete('[[folder#')).toMatchObject({
        status: 'ok',
        items: [expect.objectContaining({ insertText: 'Ordinary' })],
      });
      expect(complete('[[dup#')).toEqual({ status: 'none' });
      expect(complete('[[only#')).toEqual({ status: 'none' });
    };
    withProvider(files, check, undefined, 'disabled');
    withProvider(files, (provide, root) => {
      expect(
        provide(root.joinPath('src.md'), '[[dup#', { line: 0, character: 6 })
      ).toEqual({ status: 'none' });
    });
  });

  it('B04 suppresses headings that cannot round-trip as the intended fragment', () => {
    withProvider(
      {
        'src.md': '# Source',
        'target.md':
          '# Valid\n\n## A | B\n\n## ^heading\n\n## End ]\n\n## Another valid',
      },
      (provide, root) => {
        const result = provide(root.joinPath('src.md'), '[[target#', {
          line: 0,
          character: 9,
        });
        expect(result).toMatchObject({
          status: 'ok',
          items: [
            expect.objectContaining({ insertText: 'Valid' }),
            expect.objectContaining({ insertText: 'Another valid' }),
          ],
        });
      }
    );
  });

  it('suggests tags only when at least one indexed location is permitted', () => {
    withProvider(
      {
        'src.md': '# Source\n\n#shared #inside',
        '/outside/private.md': '# Outside\n\n#shared #private',
      },
      (provide, root) => {
        const result = provide(root.joinPath('src.md'), '#', {
          line: 0,
          character: 1,
        });
        expect(result).toMatchObject({
          status: 'ok',
          items: [
            expect.objectContaining({ insertText: 'inside' }),
            expect.objectContaining({ insertText: 'shared' }),
          ],
        });
      }
    );
  });
});
