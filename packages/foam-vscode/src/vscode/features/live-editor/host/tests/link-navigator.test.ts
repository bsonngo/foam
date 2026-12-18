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
import type { TextRange } from '../../shared/protocol';
import { createLinkNavigator } from '../link-navigator';
import type {
  AmbiguousLinkContext,
  MissingLinkContext,
} from '../link-navigator';

interface OpenedTarget {
  uri: URI;
  range?: TextRange;
}

function setupWorkspace(
  files: Record<string, string>,
  openDocuments: Record<string, string> = {}
) {
  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const dataStore: IDataStore = {
    list: async () => Object.keys(files).map(p => root.joinPath(p)),
    read: async (uri: URI) => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      return files[rel] ?? null;
    },
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async (uri: URI) =>
      Object.hasOwn(files, uri.path.replace(/^\/workspace\//, '')),
  };
  const workspace = new FoamWorkspace([root], '.md');
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  for (const [rel, content] of Object.entries(files)) {
    const uri = root.joinPath(rel);
    workspace.set(parser.parse(uri, content));
  }
  const opened: OpenedTarget[] = [];
  const openLink = createLinkNavigator({
    workspace,
    parser,
    getOpenDocumentText: uri => {
      const rel = uri.path.replace(/^\/workspace\//, '');
      return Object.hasOwn(openDocuments, rel) ? openDocuments[rel] : undefined;
    },
    openUri: async (uri, range) => {
      opened.push({ uri, range });
    },
  });
  return { root, workspace, parser, opened, openLink };
}

describe('link navigator (P05-S1a)', () => {
  it('opens an existing [[note]] target', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'See [[target]] for details.',
      'target.md': '# Target',
    });

    const status = await openLink(
      root.joinPath('source.md'),
      'See [[target]] for details.',
      { line: 0, character: 8 }
    );

    expect(status).toBe('opened');
    expect(opened.map(o => o.uri.path)).toEqual(['/workspace/target.md']);
    expect(opened[0].range).toBeUndefined();
  });

  it('resolves a [[folder/note]] identifier', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'Go to [[sub/guide]].',
      'sub/guide.md': '# Guide',
    });

    const status = await openLink(
      root.joinPath('source.md'),
      'Go to [[sub/guide]].',
      { line: 0, character: 12 }
    );

    expect(status).toBe('opened');
    expect(opened.map(o => o.uri.path)).toEqual(['/workspace/sub/guide.md']);
  });

  it('resolves [[note|Alias]] to its actual target even when clicking on the alias', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'Read [[target|Custom Display Alias]].',
      'target.md': '# Target',
    });

    const status = await openLink(
      root.joinPath('source.md'),
      'Read [[target|Custom Display Alias]].',
      { line: 0, character: 20 }
    );

    expect(status).toBe('opened');
    expect(opened.map(o => o.uri.path)).toEqual(['/workspace/target.md']);
    expect(opened[0].range).toBeUndefined();
  });

  it('resolves relative Markdown links from the source note directory', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'notes/source.md': 'See [Sibling](sibling.md) and [Nested](sub/deep.md).',
      'notes/sibling.md': '# Sibling',
      'notes/sub/deep.md': '# Deep',
    });
    const text = 'See [Sibling](sibling.md) and [Nested](sub/deep.md).';

    expect(
      await openLink(root.joinPath('notes/source.md'), text, {
        line: 0,
        character: 8,
      })
    ).toBe('opened');
    expect(
      await openLink(root.joinPath('notes/source.md'), text, {
        line: 0,
        character: 35,
      })
    ).toBe('opened');
    expect(opened.map(o => o.uri.path)).toEqual([
      '/workspace/notes/sibling.md',
      '/workspace/notes/sub/deep.md',
    ]);
  });

  it('returns missing for nonexistent targets without creating or opening files', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'Missing [[does-not-exist]] and [Nope](nope.md).',
    });
    const text = 'Missing [[does-not-exist]] and [Nope](nope.md).';

    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 14,
      })
    ).toBe('missing');
    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 34,
      })
    ).toBe('missing');
    expect(opened).toEqual([]);
  });

  it('returns ambiguous instead of choosing randomly when multiple notes match', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'Ambiguous [[dup]].',
      'a/dup.md': '# A',
      'b/dup.md': '# B',
    });

    const status = await openLink(
      root.joinPath('source.md'),
      'Ambiguous [[dup]].',
      { line: 0, character: 13 }
    );

    expect(status).toBe('ambiguous');
    expect(opened).toEqual([]);
  });

  it('opens cross-note exact and slug heading references and reveals full Section.range including nested subsections and excluding next sibling', async () => {
    const targetDoc = [
      '# Intro',
      '',
      'Some text.',
      '',
      '## Deep Dive',
      '',
      'Details here.',
      '',
      '### Nested Sub',
      '',
      'Nested body.',
      '',
      '## Next Sibling',
      '',
      'Sibling body.',
    ].join('\n');
    const sourceDoc =
      '[[target#Deep Dive]] [[target#deep-dive]] [Go](target.md#deep-dive) [Enc](target.md#Deep%20Dive)';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': targetDoc,
    });

    for (const needle of [
      'target#Deep Dive',
      'target#deep-dive',
      'Go',
      'Enc',
    ]) {
      const status = await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf(needle),
      });
      expect(status).toBe('opened');
    }

    expect(opened).toHaveLength(4);
    for (const entry of opened) {
      expect(entry.uri.path).toBe('/workspace/target.md');
      expect(entry.range).toEqual({
        start: { line: 4, character: 0 },
        end: { line: 12, character: 0 },
      });
    }
  });

  it('reveals a section ending at EOF through the final line without expanding block links', async () => {
    const targetDoc = [
      '# Top',
      '',
      '## Final Section',
      '',
      'Paragraph one ^blk-end',
      '',
      'Final line at EOF.',
    ].join('\n');
    const sourceDoc = '[[target#Final Section]] [[target#^blk-end]]';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': targetDoc,
    });

    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('Final Section'),
      })
    ).toBe('opened');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('blk-end'),
      })
    ).toBe('opened');

    // Heading section spans from line 2 through EOF (exclusive end line 7)
    expect(opened[0].range).toEqual({
      start: { line: 2, character: 0 },
      end: { line: 7, character: 0 },
    });
    // Block link stays scoped to its own line (line 4), not the full section
    expect(opened[1].range?.start.line).toBe(4);
    expect(opened[1].range?.end.line).toBe(4);
  });

  it('opens cross-note block references and reveals Block.range', async () => {
    const targetDoc = '# Title\n\nFirst line.\n\nImportant paragraph ^blk-1\n';
    const sourceDoc = '[[target#^blk-1]] [Blk](target.md#^blk-1)';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': targetDoc,
    });

    for (const needle of ['target#^blk-1', 'Blk']) {
      const status = await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf(needle),
      });
      expect(status).toBe('opened');
    }

    expect(opened).toHaveLength(2);
    for (const entry of opened) {
      expect(entry.uri.path).toBe('/workspace/target.md');
      expect(entry.range?.start.line).toBe(4);
    }
  });

  it('resolves self-note heading and block links including [Label](#heading) against live source text', async () => {
    const indexedSource = '# Old\n';
    const liveSource =
      '[[#Local Heading]] [[#local-heading]] [[#^local-blk]] [Jump](#local-heading) [Blk](#^local-blk)\n\n## Local Heading\n\nLocal body ^local-blk\n';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': indexedSource,
    });

    for (const needle of ['#Local Heading', '#local-heading', 'Jump']) {
      const status = await openLink(root.joinPath('source.md'), liveSource, {
        line: 0,
        character: liveSource.indexOf(needle),
      });
      expect(status).toBe('opened');
    }
    for (const needle of ['#^local-blk', 'Blk']) {
      const status = await openLink(root.joinPath('source.md'), liveSource, {
        line: 0,
        character: liveSource.indexOf(needle),
      });
      expect(status).toBe('opened');
    }

    expect(opened).toHaveLength(5);
    expect(opened.slice(0, 3).map(o => o.range?.start.line)).toEqual([2, 2, 2]);
    expect(opened.slice(3, 5).map(o => o.range?.start.line)).toEqual([4, 4]);
    for (const entry of opened) {
      expect(entry.uri.path).toBe('/workspace/source.md');
    }
  });

  it('prefers dirty open TextDocument contents when locating fragments in a target note', async () => {
    const sourceDoc = '[[target#New Dirty Heading]] [[target#^dirty-blk]]';
    const { root, opened, openLink } = setupWorkspace(
      {
        'source.md': sourceDoc,
        'target.md': '# Old Disk Heading\n',
      },
      {
        'target.md':
          '# Old Disk Heading\n\n## New Dirty Heading\n\nDirty block ^dirty-blk\n',
      }
    );

    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('New Dirty'),
      })
    ).toBe('opened');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('dirty-blk'),
      })
    ).toBe('opened');

    expect(opened.map(o => o.range?.start.line)).toEqual([2, 4]);
  });

  it('treats duplicate headings and duplicate block IDs as ambiguous without revealing', async () => {
    const targetDoc =
      '# Dup Heading\n\n## Dup Heading\n\n## My Section\n\n## My-Section\n\nFirst ^dup-blk\n\nSecond ^dup-blk\n';
    const sourceDoc =
      '[[target#Dup Heading]] [[target#my-section]] [[target#^dup-blk]]';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': targetDoc,
    });

    for (const needle of ['Dup Heading', 'my-section', 'dup-blk']) {
      const status = await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf(needle),
      });
      expect(status).toBe('ambiguous');
    }
    expect(opened).toEqual([]);
  });

  it('opens an existing note without reveal when the requested heading or block is missing', async () => {
    const sourceDoc =
      '[[target#Missing Heading]] [[target#^missing-blk]] [Miss](target.md#missing)';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': '# Real Heading\n\nBody ^real-blk\n',
    });

    for (const needle of ['Missing Heading', 'missing-blk', 'Miss']) {
      const status = await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf(needle),
      });
      expect(status).toBe('opened');
    }

    expect(opened).toHaveLength(3);
    for (const entry of opened) {
      expect(entry.uri.path).toBe('/workspace/target.md');
      expect(entry.range).toBeUndefined();
    }
  });

  it('rejects fragment links with disallowed schemes, path traversal, or inside code blocks', async () => {
    const sourceDoc =
      '[Web](https://example.com#sec) [Up](../outside.md#sec) [[../outside#sec]] `[Inline](#sec)`\n\n```md\n[Fenced](#sec)\n```\n';
    const { root, opened, openLink } = setupWorkspace({
      'source.md': sourceDoc,
      'target.md': '# Sec',
    });

    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('Web'),
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('Up'),
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('../outside#sec'),
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 0,
        character: sourceDoc.indexOf('Inline'),
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), sourceDoc, {
        line: 3,
        character: 2,
      })
    ).toBe('unsupported');
    expect(opened).toEqual([]);
  });

  it('rejects external URLs, embeds, and disallowed paths or schemes', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md':
        '[Web](https://example.com) [File](file:///etc/passwd) [Up](../outside.md) ![[target]]',
      'target.md': '# Target',
    });
    const text =
      '[Web](https://example.com) [File](file:///etc/passwd) [Up](../outside.md) ![[target]]';

    for (const character of [3, 30, 58, 78]) {
      const status = await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character,
      });
      expect(status).toBe('unsupported');
    }
    expect(opened).toEqual([]);
  });

  it('fails closed on out-of-bounds positions, plain text, or source outside workspace', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md': 'Plain text only.',
      'target.md': '# Target',
    });

    expect(
      await openLink(root.joinPath('source.md'), 'Plain text only.', {
        line: 0,
        character: 5,
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), 'Plain text only.', {
        line: 5,
        character: 0,
      })
    ).toBe('unsupported');
    expect(
      await openLink(URI.file('/outside/source.md'), '[[target]]', {
        line: 0,
        character: 4,
      })
    ).toBe('unsupported');
    expect(opened).toEqual([]);
  });
});

describe('link navigator ambiguous links (P05-S1b-C)', () => {
  it('invokes onAmbiguous with deterministically ordered candidates and never opens arbitrarily', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'p05-s1b-c-source.md': 'See [[p05-s1b-c-dup]].',
      'zeta/p05-s1b-c-dup.md': '# Dup',
      'alpha/p05-s1b-c-dup.md': '# Dup',
    });

    const contexts: AmbiguousLinkContext[] = [];
    const status = await openLink(
      root.joinPath('p05-s1b-c-source.md'),
      'See [[p05-s1b-c-dup]].',
      { line: 0, character: 8 },
      ctx => {
        contexts.push(ctx);
      }
    );

    expect(status).toBe('ambiguous');
    expect(opened).toEqual([]);
    expect(contexts).toHaveLength(1);
    const ctx = contexts[0];
    expect(ctx.rawTarget).toBe('p05-s1b-c-dup');
    expect(ctx.candidates.map(c => c.uri.path)).toEqual([
      '/workspace/alpha/p05-s1b-c-dup.md',
      '/workspace/zeta/p05-s1b-c-dup.md',
    ]);

    expect(await ctx.openCandidate(ctx.candidates[1].uri)).toBe('opened');
    expect(opened.map(o => o.uri.path)).toEqual([
      '/workspace/zeta/p05-s1b-c-dup.md',
    ]);
  });

  it('invokes onAmbiguous for ambiguous directory index candidates', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'p05-s1b-c-dir-source.md': 'See [[p05-s1b-c-topic]].',
      'team-b/p05-s1b-c-topic/index.md': '# Topic B',
      'team-a/p05-s1b-c-topic/index.md': '# Topic A',
    });

    let captured: AmbiguousLinkContext | undefined;
    const status = await openLink(
      root.joinPath('p05-s1b-c-dir-source.md'),
      'See [[p05-s1b-c-topic]].',
      { line: 0, character: 10 },
      ctx => {
        captured = ctx;
      }
    );

    expect(status).toBe('ambiguous');
    expect(opened).toEqual([]);
    expect(captured?.candidates.map(c => c.uri.path)).toEqual([
      '/workspace/team-a/p05-s1b-c-topic/index.md',
      '/workspace/team-b/p05-s1b-c-topic/index.md',
    ]);

    expect(await captured!.openCandidate(captured!.candidates[0].uri)).toBe(
      'opened'
    );
    expect(opened.map(o => o.uri.path)).toEqual([
      '/workspace/team-a/p05-s1b-c-topic/index.md',
    ]);
  });

  it('bypasses onAmbiguous for explicit unambiguous paths', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'p05-s1b-c-explicit.md':
        '[[alpha/p05-s1b-c-dup]] [Rel](beta/p05-s1b-c-dup.md) [[./alpha/p05-s1b-c-dup]]',
      'alpha/p05-s1b-c-dup.md': '# Alpha',
      'beta/p05-s1b-c-dup.md': '# Beta',
    });
    const text =
      '[[alpha/p05-s1b-c-dup]] [Rel](beta/p05-s1b-c-dup.md) [[./alpha/p05-s1b-c-dup]]';
    let ambiguousCalls = 0;

    for (const needle of [
      'alpha/p05-s1b-c-dup',
      'Rel',
      './alpha/p05-s1b-c-dup',
    ]) {
      const status = await openLink(
        root.joinPath('p05-s1b-c-explicit.md'),
        text,
        { line: 0, character: text.indexOf(needle) + 1 },
        () => {
          ambiguousCalls++;
        }
      );
      expect(status).toBe('opened');
    }

    expect(ambiguousCalls).toBe(0);
    expect(opened.map(o => o.uri.path)).toEqual([
      '/workspace/alpha/p05-s1b-c-dup.md',
      '/workspace/beta/p05-s1b-c-dup.md',
      '/workspace/alpha/p05-s1b-c-dup.md',
    ]);
  });

  it('does not silently auto-open the last remaining candidate when filtering an ambiguous result', async () => {
    const { root, workspace, parser, opened, openLink } = setupWorkspace({
      'p05-s1b-c-filter.md': 'See [[p05-s1b-c-mixed]].',
      'inside/p05-s1b-c-mixed.md': '# Inside',
    });
    // Add an out-of-workspace markdown resource with the same basename.
    workspace.set(
      parser.parse(URI.file('/outside/p05-s1b-c-mixed.md'), '# Outside')
    );

    let ambiguousCalls = 0;
    const status = await openLink(
      root.joinPath('p05-s1b-c-filter.md'),
      'See [[p05-s1b-c-mixed]].',
      { line: 0, character: 10 },
      () => {
        ambiguousCalls++;
      }
    );

    expect(status).toBe('ambiguous');
    expect(ambiguousCalls).toBe(0);
    expect(opened).toEqual([]);
  });

  it('reuses S1b-A fragment resolution (heading, block, dirty doc, missing, duplicate) on selected ambiguous candidate', async () => {
    const alphaDisk = [
      '# Alpha',
      '',
      '## Deep Section',
      '',
      'Body line.',
      '',
      '### Nested',
      '',
      'Nested body.',
      '',
      '## Sibling',
      '',
      'Not included.',
    ].join('\n');
    const betaDisk = '# Beta\n\nOld body.\n';
    const betaDirty = [
      '# Beta',
      '',
      '## Dirty Heading',
      '',
      'Dirty block paragraph ^p05-blk-1',
      '',
      '## Dup Heading',
      '',
      '## Dup Heading',
      '',
      'First ^p05-dup-blk',
      '',
      'Second ^p05-dup-blk',
    ].join('\n');
    const sourceText = [
      '[[p05-s1b-c-frag#Deep Section]]',
      '[[p05-s1b-c-frag#Dirty Heading]]',
      '[[p05-s1b-c-frag#^p05-blk-1]]',
      '[[p05-s1b-c-frag#Missing Section]]',
      '[[p05-s1b-c-frag#Dup Heading]]',
      '[[p05-s1b-c-frag#^p05-dup-blk]]',
    ].join(' ');

    const { root, opened, openLink } = setupWorkspace(
      {
        'p05-s1b-c-frag-src.md': sourceText,
        'alpha/p05-s1b-c-frag.md': alphaDisk,
        'beta/p05-s1b-c-frag.md': betaDisk,
      },
      {
        'beta/p05-s1b-c-frag.md': betaDirty,
      }
    );

    const pickAndOpen = async (needle: string, index: number) => {
      let ctx: AmbiguousLinkContext | undefined;
      const status = await openLink(
        root.joinPath('p05-s1b-c-frag-src.md'),
        sourceText,
        { line: 0, character: sourceText.indexOf(needle) + 2 },
        c => {
          ctx = c;
        }
      );
      expect(status).toBe('ambiguous');
      expect(ctx).toBeDefined();
      return ctx!.openCandidate(ctx!.candidates[index].uri);
    };

    // Valid heading on alpha (index 0) -> full Section.range
    expect(await pickAndOpen('Deep Section', 0)).toBe('opened');
    expect(opened[0]).toEqual({
      uri: root.joinPath('alpha/p05-s1b-c-frag.md'),
      range: {
        start: { line: 2, character: 0 },
        end: { line: 10, character: 0 },
      },
    });

    // Dirty heading on beta (index 1)
    expect(await pickAndOpen('Dirty Heading', 1)).toBe('opened');
    expect(opened[1].uri.path).toBe('/workspace/beta/p05-s1b-c-frag.md');
    expect(opened[1].range?.start.line).toBe(2);

    // Dirty block on beta (index 1)
    expect(await pickAndOpen('^p05-blk-1', 1)).toBe('opened');
    expect(opened[2].uri.path).toBe('/workspace/beta/p05-s1b-c-frag.md');
    expect(opened[2].range?.start.line).toBe(4);
    expect(opened[2].range?.end.line).toBe(4);

    // Missing fragment on alpha (index 0) -> opens without reveal
    expect(await pickAndOpen('Missing Section', 0)).toBe('opened');
    expect(opened[3]).toEqual({
      uri: root.joinPath('alpha/p05-s1b-c-frag.md'),
      range: undefined,
    });

    // Duplicate heading and duplicate block ID on beta -> 'ambiguous', no open/reveal
    expect(await pickAndOpen('Dup Heading', 1)).toBe('ambiguous');
    expect(await pickAndOpen('^p05-dup-blk', 1)).toBe('ambiguous');
    expect(opened).toHaveLength(4);
  });

  it('rejects candidates not in the original set, deleted/renamed candidates, or cancellation during async validation', async () => {
    const root = URI.file('/workspace');
    const parser = createMarkdownParser();
    const files: Record<string, string> = {
      'p05-s1b-c-reval.md': '[[p05-s1b-c-cand]]',
      'a/p05-s1b-c-cand.md': '# A',
      'b/p05-s1b-c-cand.md': '# B',
      'c/other.md': '# Other',
    };
    const dataStore: IDataStore = {
      list: async () => Object.keys(files).map(p => root.joinPath(p)),
      read: async (uri: URI) =>
        files[uri.path.replace(/^\/workspace\//, '')] ?? null,
      write: async () => {},
      delete: async () => {},
      move: async () => {},
      exists: async (uri: URI) =>
        Object.hasOwn(files, uri.path.replace(/^\/workspace\//, '')),
    };
    const workspace = new FoamWorkspace([root], '.md');
    workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
    for (const [rel, content] of Object.entries(files)) {
      workspace.set(parser.parse(root.joinPath(rel), content));
    }

    const opened: OpenedTarget[] = [];
    let releaseExists: ((value: boolean) => void) | undefined;
    let existsCalls = 0;
    const openLink = createLinkNavigator({
      workspace,
      parser,
      exists: async () => {
        existsCalls++;
        if (releaseExists) {
          return new Promise<boolean>(resolve => {
            releaseExists = resolve;
          });
        }
        return true;
      },
      openUri: async (uri, range) => {
        opened.push({ uri, range });
      },
    });

    let captured: AmbiguousLinkContext | undefined;
    await openLink(
      root.joinPath('p05-s1b-c-reval.md'),
      '[[p05-s1b-c-cand]]',
      { line: 0, character: 5 },
      c => {
        captured = c;
      }
    );

    // 1. URI not in original candidate set is rejected
    expect(await captured!.openCandidate(root.joinPath('c/other.md'))).toBe(
      'unsupported'
    );
    expect(
      await captured!.openCandidate(URI.file('/outside/p05-s1b-c-cand.md'))
    ).toBe('unsupported');

    // 2. Candidate deleted/renamed from workspace before open is rejected
    workspace.delete(root.joinPath('a/p05-s1b-c-cand.md'));
    expect(
      await captured!.openCandidate(root.joinPath('a/p05-s1b-c-cand.md'))
    ).toBe('missing');

    // 3. Cancellation occurring during awaited exists() blocks navigation
    let stillValid = true;
    releaseExists = () => {};
    const pendingOpen = captured!.openCandidate(
      root.joinPath('b/p05-s1b-c-cand.md'),
      () => stillValid
    );
    await Promise.resolve();
    stillValid = false;
    releaseExists(true);
    expect(await pendingOpen).toBe('stale');
    expect(existsCalls).toBe(1);
    expect(opened).toEqual([]);
  });
});

describe('link navigator media & attachments (P05-S2a follow-up)', () => {
  function setupMediaWorkspace(
    markdownFiles: Record<string, string>,
    mediaFiles: string[],
    options: { exists?: (uri: URI) => boolean | Promise<boolean> } = {}
  ) {
    const root = URI.file('/workspace');
    const parser = createMarkdownParser();
    const attachmentProvider = new AttachmentResourceProvider(
      defaultAttachmentExtensions
    );
    const dataStore: IDataStore = {
      list: async () => [
        ...Object.keys(markdownFiles).map(p => root.joinPath(p)),
        ...mediaFiles.map(p =>
          p.startsWith('/') ? URI.file(p) : root.joinPath(p)
        ),
      ],
      read: async (uri: URI) =>
        markdownFiles[uri.path.replace(/^\/workspace\//, '')] ?? null,
      write: async () => {},
      delete: async () => {},
      move: async () => {},
      exists: async (uri: URI) => {
        const rel = uri.path.replace(/^\/workspace\//, '');
        return Object.hasOwn(markdownFiles, rel) || mediaFiles.includes(rel);
      },
    };
    const workspace = new FoamWorkspace([root], '.md');
    workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
    workspace.registerProvider(attachmentProvider);
    for (const [rel, content] of Object.entries(markdownFiles)) {
      workspace.set(parser.parse(root.joinPath(rel), content));
    }
    for (const media of mediaFiles) {
      const uri = media.startsWith('/')
        ? URI.file(media)
        : root.joinPath(media);
      const isImg = /\.(png|jpe?g|gif|svg|webp)$/i.test(uri.path);
      workspace.set({
        uri,
        type: isImg ? 'image' : 'attachment',
        title: uri.getBasename(),
        aliases: [],
        properties: {},
        sections: [],
        blocks: [],
        links: [],
        tags: [],
        footnotes: [],
        tasks: [],
      });
    }
    const opened: OpenedTarget[] = [];
    const openLink = createLinkNavigator({
      workspace,
      parser,
      exists: options.exists,
      openUri: async (uri, range) => {
        opened.push({ uri, range });
      },
    });
    return { root, workspace, opened, openLink };
  }

  it('opens image and audio/video wikilinks and Markdown links including nested paths and spaces without fragment reveal', async () => {
    const sourceText = [
      '[[p05-pic.png]]',
      '[[nested/photo.jpg]]',
      '[Img](nested/photo.jpg)',
      '[Spaced](<assets/my photo.png>)',
      '[[assets/my photo.png]]',
      '[[clip.mp4]]',
      '[[song.mp3]]',
      '[[tone.wav]]',
      '[[demo.webm]]',
      '[[p05-pic.png#ignored]]',
    ].join(' ');
    const { root, opened, openLink } = setupMediaWorkspace(
      { 'src.md': sourceText },
      [
        'p05-pic.png',
        'nested/photo.jpg',
        'assets/my photo.png',
        'clip.mp4',
        'song.mp3',
        'tone.wav',
        'demo.webm',
      ]
    );

    const needles = [
      'p05-pic.png',
      'nested/photo.jpg',
      'Img',
      'Spaced',
      'assets/my photo.png',
      'clip.mp4',
      'song.mp3',
      'tone.wav',
      'demo.webm',
      'p05-pic.png#ignored',
    ];
    for (const needle of needles) {
      const status = await openLink(root.joinPath('src.md'), sourceText, {
        line: 0,
        character: sourceText.indexOf(needle) + 1,
      });
      expect(status).toBe('opened');
    }

    expect(opened.map(o => o.uri.path)).toEqual([
      '/workspace/p05-pic.png',
      '/workspace/nested/photo.jpg',
      '/workspace/nested/photo.jpg',
      '/workspace/assets/my photo.png',
      '/workspace/assets/my photo.png',
      '/workspace/clip.mp4',
      '/workspace/song.mp3',
      '/workspace/tone.wav',
      '/workspace/demo.webm',
      '/workspace/p05-pic.png',
    ]);
    for (const entry of opened) {
      expect(entry.range).toBeUndefined();
    }
  });

  it('rejects missing, deleted-on-disk, and outside-workspace media safely without opening', async () => {
    let existsResult = true;
    const sourceText =
      '[[missing.png]] [[deleted.png]] [Out](../../outside.png) [[secret.png]]';
    const { root, opened, openLink } = setupMediaWorkspace(
      { 'notes/src.md': sourceText },
      ['deleted.png', '/outside/secret.png'],
      { exists: () => existsResult }
    );

    expect(
      await openLink(root.joinPath('notes/src.md'), sourceText, {
        line: 0,
        character: sourceText.indexOf('missing.png') + 1,
      })
    ).toBe('missing');

    existsResult = false;
    expect(
      await openLink(root.joinPath('notes/src.md'), sourceText, {
        line: 0,
        character: sourceText.indexOf('deleted.png') + 1,
      })
    ).toBe('missing');
    existsResult = true;

    expect(
      await openLink(root.joinPath('notes/src.md'), sourceText, {
        line: 0,
        character: sourceText.indexOf('Out') + 1,
      })
    ).toBe('unsupported');

    expect(
      await openLink(root.joinPath('notes/src.md'), sourceText, {
        line: 0,
        character: sourceText.indexOf('secret.png') + 1,
      })
    ).toBe('unsupported');

    expect(opened).toEqual([]);
  });

  it('triggers onAmbiguous for duplicate media filenames and opens only the user-selected candidate', async () => {
    const sourceText = '[[dup.png]]';
    const { root, opened, openLink } = setupMediaWorkspace(
      { 'src.md': sourceText },
      ['a/dup.png', 'b/dup.png']
    );

    let ctx: AmbiguousLinkContext | undefined;
    const status = await openLink(
      root.joinPath('src.md'),
      sourceText,
      { line: 0, character: 3 },
      c => {
        ctx = c;
      }
    );
    expect(status).toBe('ambiguous');
    expect(opened).toEqual([]);
    expect(ctx?.candidates.map(c => c.uri.path)).toEqual([
      '/workspace/a/dup.png',
      '/workspace/b/dup.png',
    ]);

    expect(await ctx!.openCandidate(ctx!.candidates[1].uri)).toBe('opened');
    expect(opened).toEqual([
      { uri: root.joinPath('b/dup.png'), range: undefined },
    ]);
  });
});

describe('link navigator missing note callback (P05-S1b-B)', () => {
  it('emits onMissingLink synchronously for valid missing Markdown wikilinks and Markdown links including dirty source', async () => {
    const dirtySource = [
      '[[missing]]',
      '[[missing#Heading|Alias]]',
      '[[missing#^blk-1]]',
      '[[folder/new-note]]',
      '[Rel](missing.md)',
      '[Nested](./sub/new-note.md)',
    ].join(' ');
    const { root, opened, openLink } = setupWorkspace({
      'notes/source.md': '# Indexed without links',
    });

    const emitted: MissingLinkContext[] = [];
    const needles = [
      'missing]]',
      'Alias',
      'blk-1',
      'folder/new-note',
      'Rel',
      'Nested',
    ];
    for (const needle of needles) {
      const status = await openLink(
        root.joinPath('notes/source.md'),
        dirtySource,
        { line: 0, character: dirtySource.indexOf(needle) + 1 },
        undefined,
        ctx => {
          emitted.push(ctx);
        }
      );
      expect(status).toBe('missing');
    }

    expect(opened).toEqual([]);
    expect(
      emitted.map(e => ({
        rawTarget: e.rawTarget,
        linkType: e.linkType,
        fragment: e.fragment,
        rawText: e.link.rawText,
      }))
    ).toEqual([
      {
        rawTarget: 'missing',
        linkType: 'wikilink',
        fragment: { section: '', blockId: '' },
        rawText: '[[missing]]',
      },
      {
        rawTarget: 'missing',
        linkType: 'wikilink',
        fragment: { section: 'Heading', blockId: '' },
        rawText: '[[missing#Heading|Alias]]',
      },
      {
        rawTarget: 'missing',
        linkType: 'wikilink',
        fragment: { section: '', blockId: 'blk-1' },
        rawText: '[[missing#^blk-1]]',
      },
      {
        rawTarget: 'folder/new-note',
        linkType: 'wikilink',
        fragment: { section: '', blockId: '' },
        rawText: '[[folder/new-note]]',
      },
      {
        rawTarget: 'missing.md',
        linkType: 'link',
        fragment: { section: '', blockId: '' },
        rawText: '[Rel](missing.md)',
      },
      {
        rawTarget: './sub/new-note.md',
        linkType: 'link',
        fragment: { section: '', blockId: '' },
        rawText: '[Nested](./sub/new-note.md)',
      },
    ]);
  });

  it('does not emit onMissingLink for non-Markdown links, escapes, disallowed schemes, or invalid Windows filenames', async () => {
    const sourceText = [
      '[[missing.png]]',
      '[Pdf](doc.pdf)',
      '[Escape](../escape.md)',
      '[Http](https://example.com)',
      '[File](file:///c:/outside.md)',
      '[[bad:name]]',
      '[[bad*name]]',
      '[[bad?name]]',
      '[[CON]]',
      '[[nul.md]]',
      '[[trailing.]]',
      '[[trailing ]]',
      '[Backslash](a\\b.md)',
    ].join(' ');
    const { root, openLink } = setupWorkspace({
      'notes/source.md': sourceText,
    });

    const emitted: MissingLinkContext[] = [];
    const needles = [
      'missing.png',
      'Pdf',
      'Escape',
      'Http',
      'File',
      'bad:name',
      'bad*name',
      'bad?name',
      'CON',
      'nul.md',
      'trailing.',
      'trailing ',
      'Backslash',
    ];
    for (const needle of needles) {
      const status = await openLink(
        root.joinPath('notes/source.md'),
        sourceText,
        { line: 0, character: sourceText.indexOf(needle) + 1 },
        undefined,
        ctx => {
          emitted.push(ctx);
        }
      );
      expect(['missing', 'unsupported']).toContain(status);
    }

    expect(emitted).toEqual([]);
  });
});
