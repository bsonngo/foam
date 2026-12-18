import { describe, expect, it } from 'vitest';
import {
  createMarkdownParser,
  FoamGraph,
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
  it('returns none outside wikilinks and for section/block/tag contexts (S2a scope)', () => {
    const { root, ws, graph } = buildWorkspace({
      'src.md': 'Plain [[note#Sec]] [[note#^blk]] #tag',
      'note.md': '# Note\n\n## Sec\n\nBody ^blk\n',
    });
    try {
      const provide = createCompletionProvider({
        workspace: ws,
        graph,
        getOptions: () => ({
          labelStyle: 'path',
          useAlias: 'never',
          linkFormat: 'wikilink',
          directoryMode: 'resolve',
        }),
      });
      const text = 'Plain [[note#Sec]] [[note#^blk]] #tag';
      expect(
        provide(root.joinPath('src.md'), text, { line: 0, character: 3 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '[[note#S', { line: 0, character: 8 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '[[note#^b', { line: 0, character: 9 })
      ).toEqual({ status: 'none' });
      expect(
        provide(root.joinPath('src.md'), '#ta', { line: 0, character: 3 })
      ).toEqual({ status: 'none' });
    } finally {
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
