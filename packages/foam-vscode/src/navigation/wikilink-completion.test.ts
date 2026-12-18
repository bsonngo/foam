import { describe, expect, it } from 'vitest';
import {
  createMarkdownParser,
  FoamGraph,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { IDataStore } from '@foam/core';
import {
  createWikilinkCompletionCandidates,
  wikilinkRequiresAlias,
} from './wikilink-completion';

function buildFixture() {
  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const dataStore: IDataStore = {
    list: async () => [],
    read: async () => null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => false,
  };
  const ws = new FoamWorkspace([root], '.md');
  ws.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  ws.set(parser.parse(root.joinPath('plain.md'), '# plain\n'))
    .set(
      parser.parse(
        root.joinPath('custom-title.md'),
        '---\nalias: Nick One\n---\n# Human Title\n\n[[missing-target]]\n'
      )
    )
    .set(parser.parse(root.joinPath('alpha/dup.md'), '# Dup Alpha\n'))
    .set(parser.parse(root.joinPath('beta/dup.md'), '# Dup Beta\n'))
    .set(parser.parse(root.joinPath('topic/index.md'), '# Topic\n'))
    .set(parser.parse(root.joinPath('shadowed/index.md'), '# Shadowed Index\n'))
    .set(parser.parse(root.joinPath('shadowed.md'), '# Shadowed\n'))
    .set({
      uri: root.joinPath('files/manual.pdf'),
      type: 'attachment',
      title: 'manual.pdf',
      links: [],
      tags: [],
      sections: [],
      blocks: [],
      aliases: [],
      properties: {},
    });
  const graph = FoamGraph.fromWorkspace(ws);
  return { root, ws, graph };
}

describe('wikilink-completion pure helper (P05-S2a)', () => {
  it('produces resources, aliases, and placeholders in stable order with relativePath callback', () => {
    const { root, ws, graph } = buildFixture();
    try {
      const candidates = createWikilinkCompletionCandidates(ws, graph, {
        labelStyle: 'path',
        useAlias: 'whenPathDiffersFromTitle',
        linkFormat: 'wikilink',
        directoryMode: 'resolve',
        relativePath: uri => uri.path.replace('/workspace/', ''),
      });

      const kinds = candidates.map(c => c.kind);
      const firstAlias = kinds.indexOf('alias');
      const firstPlaceholder = kinds.indexOf('placeholder');
      expect(firstAlias).toBeGreaterThan(0);
      expect(firstPlaceholder).toBeGreaterThan(firstAlias);

      const titled = candidates.find(
        c =>
          c.kind === 'resource' &&
          c.uri.isEqual(root.joinPath('custom-title.md'))
      );
      expect(titled).toMatchObject({
        kind: 'resource',
        label: 'custom-title.md',
        detail: 'custom-title.md',
        sortText: '0-custom-title.md',
        insertText: 'custom-title|Human Title',
        isDocument: true,
        usesAlias: true,
      });

      const plain = candidates.find(
        c => c.kind === 'resource' && c.uri.isEqual(root.joinPath('plain.md'))
      );
      expect(plain).toMatchObject({
        kind: 'resource',
        insertText: 'plain',
        usesAlias: false,
      });
      expect(plain?.filterText).toBe('plain plain.md');

      const attachment = candidates.find(
        c =>
          c.kind === 'resource' &&
          c.uri.isEqual(root.joinPath('files/manual.pdf'))
      );
      expect(attachment).toMatchObject({
        kind: 'resource',
        label: 'manual.pdf',
        sortText: '1-manual.pdf',
        insertText: 'manual.pdf',
        isDocument: false,
        usesAlias: false,
      });

      const alias = candidates.find(c => c.kind === 'alias');
      expect(alias).toMatchObject({
        kind: 'alias',
        label: 'Nick One',
        insertText: 'custom-title|Nick One',
        detail: 'Alias of custom-title.md',
      });

      const placeholder = candidates.find(c => c.kind === 'placeholder');
      expect(placeholder).toEqual({
        kind: 'placeholder',
        label: 'missing-target',
        insertText: 'missing-target',
      });
    } finally {
      graph.dispose();
      ws.dispose();
    }
  });

  it('respects directoryMode, shadowing, labelStyle, useAlias, and linkFormat=link', () => {
    const { root, ws, graph } = buildFixture();
    try {
      const resolved = createWikilinkCompletionCandidates(ws, graph, {
        labelStyle: 'identifier',
        useAlias: 'whenPathDiffersFromTitle',
        linkFormat: 'link',
        directoryMode: 'resolve',
        relativePath: uri => uri.path.replace('/workspace/', ''),
      });
      const topic = resolved.find(
        c =>
          c.kind === 'resource' &&
          c.uri.isEqual(root.joinPath('topic/index.md'))
      );
      expect(topic).toMatchObject({
        label: 'topic',
        insertText: 'topic',
        usesAlias: false,
      });

      const shadowed = resolved.find(
        c =>
          c.kind === 'resource' &&
          c.uri.isEqual(root.joinPath('shadowed/index.md'))
      );
      expect(shadowed).toMatchObject({
        label: 'shadowed/index',
        insertText: 'shadowed/index',
        usesAlias: false,
      });

      const disabled = createWikilinkCompletionCandidates(ws, graph, {
        labelStyle: 'title',
        useAlias: 'never',
        linkFormat: 'wikilink',
        directoryMode: 'disabled',
        relativePath: uri => uri.path.replace('/workspace/', ''),
      });
      const topicDisabled = disabled.find(
        c =>
          c.kind === 'resource' &&
          c.uri.isEqual(root.joinPath('topic/index.md'))
      );
      expect(topicDisabled).toMatchObject({
        label: 'Topic',
        insertText: 'topic/index',
        usesAlias: false,
      });

      expect(
        wikilinkRequiresAlias(ws.get(root.joinPath('custom-title.md')), '.md')
      ).toBe(true);
      expect(
        wikilinkRequiresAlias(ws.get(root.joinPath('plain.md')), '.md')
      ).toBe(false);
    } finally {
      graph.dispose();
      ws.dispose();
    }
  });
});
