/* @unit-ready */
import { workspace, window } from 'vscode';
import { createTestNote, createTestWorkspace } from '../../../test/test-utils';
import {
  cleanWorkspace,
  closeEditors,
  createNote,
  getUriInWorkspace,
} from '../../../test/test-utils-vscode';
import { ConnectionsTreeDataProvider } from './connections';
import { MapBasedMemento, toVsCodeUri } from '../../utils/vsc-utils';
import { FoamGraph } from '@foam/core';
import {
  ResourceRangeTreeItem,
  ResourceTreeItem,
} from '../../utils/tree-views/tree-view-utils';
import {
  LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
  LIVE_PREVIEW_VIEW_TYPE,
  registerLivePreviewNavigation,
} from '../live-editor/host/live-preview-bridge';

describe('Backlinks panel', () => {
  beforeAll(async () => {
    await cleanWorkspace();
    await createNote(noteA);
    await createNote(noteB);
    await createNote(noteC);
  });

  // TODO: this should really just be the workspace folder, use that once #806 is fixed
  const rootUri = getUriInWorkspace('just-a-ref.md');
  const ws = createTestWorkspace();

  const noteA = createTestNote({
    root: rootUri,
    uri: './note-a.md',
  });
  const noteB = createTestNote({
    root: rootUri,
    uri: './note-b.md',
    links: [{ slug: 'note-a' }, { slug: 'note-a#section' }],
  });
  const noteC = createTestNote({
    root: rootUri,
    uri: './note-c.md',
    links: [{ slug: 'note-a' }],
  });
  ws.set(noteA).set(noteB).set(noteC);
  const graph = FoamGraph.fromWorkspace(ws, true);

  const provider = new ConnectionsTreeDataProvider(
    ws,
    graph,
    new MapBasedMemento(),
    false
  );

  afterAll(async () => {
    graph.dispose();
    ws.dispose();
    provider.dispose();
    await cleanWorkspace();
  });

  beforeEach(async () => {
    await closeEditors();
    provider.target = undefined;
  });

  it.skip('targets active editor', async () => {
    const docA = await workspace.openTextDocument(toVsCodeUri(noteA.uri));
    const docB = await workspace.openTextDocument(toVsCodeUri(noteB.uri));

    await window.showTextDocument(docA);
    expect(provider.target).toEqual(noteA.uri);

    await window.showTextDocument(docB);
    expect(provider.target).toEqual(noteB.uri);
  });

  it('shows linking resources alphaetically by name', async () => {
    provider.target = noteA.uri;
    await provider.refresh();
    const notes = (await provider.getChildren()) as ResourceTreeItem[];
    expect(notes.map(n => n.resource.uri.path)).toEqual([
      noteB.uri.path,
      noteC.uri.path,
    ]);
  });
  it('shows references in range order', async () => {
    provider.target = noteA.uri;
    await provider.refresh();
    const notes = (await provider.getChildren()) as ResourceTreeItem[];
    const linksFromB = (await provider.getChildren(
      notes[0]
    )) as ResourceRangeTreeItem[];
    expect(linksFromB.map(l => l.range)).toEqual(
      noteB.links
        .map(l => l.range)
        .sort((a, b) => a.start.character - b.start.character)
    );
  });
  it('navigates to the document if clicking on note', async () => {
    provider.target = noteA.uri;
    await provider.refresh();
    const notes = (await provider.getChildren()) as ResourceTreeItem[];
    expect(notes[0].command).toMatchObject({
      command: 'vscode.open',
      arguments: [expect.objectContaining({ path: noteB.uri.path })],
    });
    const links = (await provider.getChildren(notes[0])) as ResourceTreeItem[];
    expect(links[0].command).toMatchObject({
      command: 'vscode.open',
      arguments: [
        expect.objectContaining({ path: noteB.uri.path }),
        expect.objectContaining({ selection: expect.anything() }),
      ],
    });
  });
  it('navigates to document with link selection if clicking on backlink', async () => {
    provider.target = noteA.uri;
    await provider.refresh();
    const notes = (await provider.getChildren()) as ResourceTreeItem[];
    const linksFromB = (await provider.getChildren(
      notes[0]
    )) as ResourceRangeTreeItem[];
    expect(linksFromB[0].command).toMatchObject({
      command: 'vscode.open',
      arguments: [
        expect.objectContaining({ path: noteB.uri.path }),
        {
          selection: expect.arrayContaining([]),
        },
      ],
    });
  });
  it('remembers the show choice across instances', async () => {
    const memento = new MapBasedMemento();
    const first = new ConnectionsTreeDataProvider(ws, graph, memento, false);
    await first.show.update('backlinks');
    first.dispose();

    const second = new ConnectionsTreeDataProvider(ws, graph, memento, false);
    expect(second.show.get()).toEqual('backlinks');
    second.dispose();
  });

  describe('include filter', () => {
    const setup = () => {
      const localRootUri = getUriInWorkspace('hide-non-note-root.md');
      const localWs = createTestWorkspace();
      // target note links to an image and an attachment (forward links),
      // and is itself linked from another note (backlink — a regular note)
      const target = createTestNote({
        root: localRootUri,
        uri: './target.md',
        links: [{ to: './photo.png' }, { to: './spec.pdf' }],
      });
      const linkingNote = createTestNote({
        root: localRootUri,
        uri: './linker.md',
        links: [{ slug: 'target' }],
      });
      const image = createTestNote({
        root: localRootUri,
        uri: './photo.png',
        type: 'image',
      });
      const attachment = createTestNote({
        root: localRootUri,
        uri: './spec.pdf',
        type: 'attachment',
      });
      localWs.set(target).set(linkingNote).set(image).set(attachment);
      const localGraph = FoamGraph.fromWorkspace(localWs, true);
      const localProvider = new ConnectionsTreeDataProvider(
        localWs,
        localGraph,
        new MapBasedMemento(),
        false
      );
      localProvider.target = target.uri;
      const cleanup = () => {
        localProvider.dispose();
        localGraph.dispose();
        localWs.dispose();
      };
      return { localProvider, linkingNote, image, attachment, cleanup };
    };

    it('hides image and attachment links when include is notes-only', async () => {
      const { localProvider, linkingNote, image, attachment, cleanup } =
        setup();
      await localProvider.include.update('notes-only');
      await localProvider.refresh();
      const items = (await localProvider.getChildren()) as ResourceTreeItem[];
      const paths = items.map(i => i.resource.uri.path);
      expect(paths).toContain(linkingNote.uri.path);
      expect(paths).not.toContain(image.uri.path);
      expect(paths).not.toContain(attachment.uri.path);
      cleanup();
    });

    it('shows image and attachment links when include is all (default)', async () => {
      const { localProvider, linkingNote, image, attachment, cleanup } =
        setup();
      await localProvider.refresh();
      const items = (await localProvider.getChildren()) as ResourceTreeItem[];
      const paths = items.map(i => i.resource.uri.path);
      expect(paths).toContain(linkingNote.uri.path);
      expect(paths).toContain(image.uri.path);
      expect(paths).toContain(attachment.uri.path);
      cleanup();
    });
  });

  it('refreshes upon changes in the workspace', async () => {
    let notes: ResourceTreeItem[] = [];
    provider.target = noteA.uri;
    await provider.refresh();
    notes = (await provider.getChildren()) as ResourceTreeItem[];
    expect(notes.length).toEqual(2);

    const noteD = createTestNote({
      root: rootUri,
      uri: './note-d.md',
    });
    ws.set(noteD);
    await provider.refresh();
    notes = (await provider.getChildren()) as ResourceTreeItem[];
    expect(notes.length).toEqual(2);

    const noteDBis = createTestNote({
      root: rootUri,
      uri: './note-d.md',
      links: [{ slug: 'note-a' }],
    });
    ws.set(noteDBis);
    await provider.refresh();
    notes = (await provider.getChildren()) as ResourceTreeItem[];
    expect(notes.map(n => n.resource.uri.path)).toEqual(
      [noteB.uri, noteC.uri, noteD.uri].map(uri => uri.path)
    );
  });

  describe('Live Preview routing (P05-S4.2)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('routes .md backlinks and forward links to Live Preview when active tab is Live Preview, keeping non-.md on vscode.open', async () => {
      const localRootUri = getUriInWorkspace('lp-routing-root.md');
      const localWs = createTestWorkspace();
      const target = createTestNote({
        root: localRootUri,
        uri: './target.md',
        links: [{ to: './photo.png' }, { slug: 'forward-note' }],
      });
      const forwardNote = createTestNote({
        root: localRootUri,
        uri: './forward-note.md',
      });
      const linker = createTestNote({
        root: localRootUri,
        uri: './linker.md',
        links: [{ slug: 'target' }],
      });
      const image = createTestNote({
        root: localRootUri,
        uri: './photo.png',
        type: 'image',
      });
      localWs.set(target).set(forwardNote).set(linker).set(image);
      const localGraph = FoamGraph.fromWorkspace(localWs, true);
      const localProvider = new ConnectionsTreeDataProvider(
        localWs,
        localGraph,
        new MapBasedMemento(),
        false
      );
      localProvider.target = target.uri;
      await localProvider.refresh();

      vi.spyOn(window.tabGroups, 'activeTabGroup', 'get').mockReturnValue({
        activeTab: {
          input: {
            uri: toVsCodeUri(target.uri),
            viewType: LIVE_PREVIEW_VIEW_TYPE,
          },
          label: 'target.md',
        },
        tabs: [],
      } as any);

      try {
        const parents =
          (await localProvider.getChildren()) as ResourceTreeItem[];
        const linkerParent = parents.find(p =>
          p.resource.uri.isEqual(linker.uri)
        )!;
        const forwardParent = parents.find(p =>
          p.resource.uri.isEqual(forwardNote.uri)
        )!;
        const imageParent = parents.find(p =>
          p.resource.uri.isEqual(image.uri)
        )!;

        expect(linkerParent.command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [linker.uri],
        });
        // Forward-link parent is a .md resource too.
        expect(forwardParent.command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [forwardNote.uri],
        });
        // Non-.md stays on vscode.open.
        expect(imageParent.command?.command).toBe('vscode.open');

        // Backlink occurrence jumps to linker.uri + range in Live Preview.
        const linkerChildren = (await localProvider.getChildren(
          linkerParent
        )) as ResourceRangeTreeItem[];
        expect(linkerChildren[0].command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [linker.uri, linkerChildren[0].range],
        });

        // Forward-link occurrence targets active .md (target.uri) + range in Live Preview.
        const forwardChildren = (await localProvider.getChildren(
          forwardParent
        )) as ResourceRangeTreeItem[];
        expect(forwardChildren[0].command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [target.uri, forwardChildren[0].range],
        });

        // Forward-link to non-.md image originates in target.md, which IS .md,
        // wait: clicking the occurrence jumps to the link inside target.md (a .md file)!
        const imageChildren = (await localProvider.getChildren(
          imageParent
        )) as ResourceRangeTreeItem[];
        expect(imageChildren[0].command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [target.uri, imageChildren[0].range],
        });
      } finally {
        localProvider.dispose();
        localGraph.dispose();
        localWs.dispose();
      }
    });

    it('routes .md items with an active Live Preview session even when active tab is a Native TextEditor', async () => {
      vi.spyOn(window.tabGroups, 'activeTabGroup', 'get').mockReturnValue({
        activeTab: {
          input: { uri: toVsCodeUri(noteA.uri) },
          label: 'note-a.md',
        },
        tabs: [],
      } as any);
      const reg = registerLivePreviewNavigation({
        hasSession: uri => uri.isEqual(noteB.uri),
        openAndReveal: async () => {},
      });

      try {
        provider.target = noteA.uri;
        await provider.refresh();
        const notes = (await provider.getChildren()) as ResourceTreeItem[];
        const itemB = notes.find(n => n.resource.uri.isEqual(noteB.uri))!;
        const itemC = notes.find(n => n.resource.uri.isEqual(noteC.uri))!;

        expect(itemB.command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [noteB.uri],
        });
        expect(itemC.command?.command).toBe('vscode.open');

        const childrenB = (await provider.getChildren(
          itemB
        )) as ResourceRangeTreeItem[];
        expect(childrenB[0].command?.command).toBe(
          LIVE_PREVIEW_OPEN_RESOURCE_COMMAND
        );

        const childrenC = (await provider.getChildren(
          itemC
        )) as ResourceRangeTreeItem[];
        expect(childrenC[0].command?.command).toBe('vscode.open');
      } finally {
        reg.dispose();
      }
    });

    it('keeps routing .md items to Live Preview when Graph panel is focused and provider.target has a Live Preview session', async () => {
      vi.spyOn(window.tabGroups, 'activeTabGroup', 'get').mockReturnValue({
        activeTab: {
          input: { viewType: 'foam-graph' },
          label: 'Foam Graph',
        },
        tabs: [],
      } as any);
      const reg = registerLivePreviewNavigation({
        hasSession: uri => uri.isEqual(noteA.uri),
        openAndReveal: async () => {},
      });

      try {
        provider.target = noteA.uri;
        await provider.refresh();
        const notes = (await provider.getChildren()) as ResourceTreeItem[];
        const itemB = notes.find(n => n.resource.uri.isEqual(noteB.uri))!;
        const itemC = notes.find(n => n.resource.uri.isEqual(noteC.uri))!;

        expect(itemB.command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [noteB.uri],
        });
        expect(itemC.command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [noteC.uri],
        });
        const childrenB = (await provider.getChildren(
          itemB
        )) as ResourceRangeTreeItem[];
        expect(childrenB[0].command).toMatchObject({
          command: LIVE_PREVIEW_OPEN_RESOURCE_COMMAND,
          arguments: [noteB.uri, childrenB[0].range],
        });
      } finally {
        reg.dispose();
      }

      // Native TextEditor target (no Live Preview session) while Graph is focused keeps vscode.open.
      provider.target = noteA.uri;
      await provider.refresh();
      const nativeNotes = (await provider.getChildren()) as ResourceTreeItem[];
      const nativeB = nativeNotes.find(n => n.resource.uri.isEqual(noteB.uri))!;
      expect(nativeB.command?.command).toBe('vscode.open');
    });
  });
});
