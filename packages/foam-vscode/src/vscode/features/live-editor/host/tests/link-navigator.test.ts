import { describe, expect, it } from 'vitest';
import {
  createMarkdownParser,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { IDataStore } from '@foam/core';
import { createLinkNavigator } from '../link-navigator';

function setupWorkspace(files: Record<string, string>) {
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
  const opened: URI[] = [];
  const openLink = createLinkNavigator({
    workspace,
    parser,
    openUri: async uri => {
      opened.push(uri);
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
    expect(opened.map(u => u.path)).toEqual(['/workspace/target.md']);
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
    expect(opened.map(u => u.path)).toEqual(['/workspace/sub/guide.md']);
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
    expect(opened.map(u => u.path)).toEqual(['/workspace/target.md']);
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
    expect(opened.map(u => u.path)).toEqual([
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

  it('rejects heading and block fragments as unsupported instead of opening at top', async () => {
    const { root, opened, openLink } = setupWorkspace({
      'source.md':
        '[[target#Heading]] [[target#^blk1]] [Sec](target.md#Heading) [[#Local]]',
      'target.md': '# Heading\n\nText ^blk1',
    });
    const text =
      '[[target#Heading]] [[target#^blk1]] [Sec](target.md#Heading) [[#Local]]';

    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 5,
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 24,
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 40,
      })
    ).toBe('unsupported');
    expect(
      await openLink(root.joinPath('source.md'), text, {
        line: 0,
        character: 65,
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
