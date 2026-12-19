import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ExtensionContext, TextDocument } from 'vscode';
import {
  AttachmentResourceProvider,
  createMarkdownParser,
  defaultAttachmentExtensions,
  FoamGraph,
  FoamTags,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { Foam, IDataStore } from '@foam/core';
import type { TextPosition } from '../../shared/protocol';
import type { RevealCoordinatorDependencies } from '../editor-reveal';
import { MediaResolveError } from '../media-errors';
import activateLiveEditor from '../../index';

const captured = vi.hoisted(() => ({
  dependencies: undefined as RevealCoordinatorDependencies | undefined,
  execute: vi.fn(),
  openAndRevealCalls: [] as Array<{
    uri: URI;
    range?: unknown;
    viewColumn?: number;
  }>,
  registerCommand: vi.fn((_command: string, _handler: unknown) => ({
    dispose: vi.fn(),
  })),
  activeTabUri: undefined as URI | undefined,
  activeTextUri: undefined as URI | undefined,
  openEmbedTarget: undefined as ((uri: URI) => Promise<void>) | undefined,
  showQuickPick: vi.fn(),
  showWarningMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  stat: vi.fn(),
  getWorkspaceFolder: vi.fn(),
  resolveMediaResource: vi.fn(),
  openMediaViewerPanel: vi.fn(),
  openLink: undefined as
    | ((
        document: TextDocument,
        position: TextPosition,
        session?: { sessionId: string; signal: AbortSignal }
      ) => Promise<string>)
    | undefined,
  provideCompletion: undefined as
    | ((document: TextDocument, position: TextPosition) => Promise<unknown>)
    | undefined,
  provideHover: undefined as
    | ((document: TextDocument, position: TextPosition) => Promise<unknown>)
    | undefined,
  onDidChangeListeners: [] as Array<(event: unknown) => void>,
  onDidCloseListeners: [] as Array<(doc: TextDocument) => void>,
  textDocuments: [] as TextDocument[],
}));
vi.mock('vscode', () => ({
  commands: {
    executeCommand: captured.execute,
    registerCommand: captured.registerCommand,
  },
  window: {
    get activeTextEditor() {
      return captured.activeTextUri
        ? { document: { uri: captured.activeTextUri } }
        : undefined;
    },
    registerCustomEditorProvider: vi.fn(),
    visibleTextEditors: [],
    showQuickPick: captured.showQuickPick,
    showWarningMessage: captured.showWarningMessage,
    showErrorMessage: captured.showErrorMessage,
  },
  workspace: {
    get textDocuments() {
      return captured.textDocuments;
    },
    workspaceFolders: [],
    getWorkspaceFolder: captured.getWorkspaceFolder,
    fs: { stat: captured.stat },
    onDidChangeTextDocument: (listener: (event: unknown) => void) => {
      captured.onDidChangeListeners.push(listener);
      return { dispose: vi.fn() };
    },
    onDidCloseTextDocument: (listener: (doc: TextDocument) => void) => {
      captured.onDidCloseListeners.push(listener);
      return { dispose: vi.fn() };
    },
  },
  CancellationTokenSource: class {
    token = { isCancellationRequested: false };
    cancel() {
      this.token.isCancellationRequested = true;
    }
    dispose() {}
  },
  Disposable: class {
    dispose() {}
  },
  Range: class {},
}));
vi.mock('../../../../utils/vsc-utils', () => ({
  toVsCodeUri: (uri: URI) => uri.toString(),
  fromVsCodeUri: (uri: URI) => uri,
}));
vi.mock('../provider', () => ({
  openMediaViewerPanel: captured.openMediaViewerPanel,
  resolveMediaResource: captured.resolveMediaResource,
  LivePreviewEditorProvider: class {
    constructor(
      _ext: unknown,
      _resolve: unknown,
      _watch: unknown,
      openLink?: typeof captured.openLink,
      _reveal?: unknown,
      provideCompletion?: typeof captured.provideCompletion,
      provideHover?: typeof captured.provideHover,
      openEmbedTarget?: typeof captured.openEmbedTarget
    ) {
      captured.openLink = openLink;
      captured.provideCompletion = provideCompletion;
      captured.provideHover = provideHover;
      captured.openEmbedTarget = openEmbedTarget;
    }
  },
}));
vi.mock('../editor-reveal', () => ({
  createRevealCoordinator: (dependencies: RevealCoordinatorDependencies) => {
    captured.dependencies = dependencies;
    return {
      hasSession: () => false,
      openAndReveal: (uri: URI, range?: unknown, viewColumn?: number) => {
        captured.openAndRevealCalls.push({ uri, range, viewColumn });
        return dependencies.openInVsCode(uri, range as never, viewColumn);
      },
      dispose() {},
    };
  },
}));

function liveEditor(context: ExtensionContext, foamPromise: Promise<Foam>) {
  return activateLiveEditor(context, foamPromise, () => captured.activeTabUri);
}

it.each([
  ['foam-vscode.open-in-live-preview', 'foam.livePreviewEditor'],
  ['foam-vscode.open-in-text-editor', 'default'],
])(
  'routes %s from the explicit URI, native editor, or active tab',
  async (command, viewType) => {
    captured.execute.mockReset();
    captured.registerCommand.mockReset();
    const context = { subscriptions: [], extensionUri: undefined };
    await liveEditor(
      context as unknown as ExtensionContext,
      new Promise<Foam>(() => {})
    );
    const registration = captured.registerCommand.mock.calls.find(
      call => call[0] === command
    );
    expect(registration).toBeDefined();
    const handler = registration![1] as (uri?: URI) => Promise<void>;
    const explicit = URI.file('/workspace/explicit.MD');
    const native = URI.file('/native/active.md');
    const tab = URI.file('/preview/tab.md');
    try {
      captured.activeTextUri = native;
      captured.activeTabUri = tab;
      await handler(explicit);
      await handler();
      captured.activeTextUri = undefined;
      await handler();
      await handler(URI.file('/workspace/image.png'));
      await handler(URI.parse('untitled:/workspace/draft.md', null));
      await handler(URI.parse('https://example.com/note.md', null));
      captured.activeTabUri = undefined;
      await handler();
      expect(captured.execute.mock.calls).toEqual(
        [explicit, native, tab].map(uri => [
          'vscode.openWith',
          uri.toString(),
          viewType,
        ])
      );
    } finally {
      captured.activeTextUri = undefined;
      captured.activeTabUri = undefined;
    }
  }
);

it('wires embed targets through the Live Preview reveal coordinator', async () => {
  captured.execute.mockReset();
  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    new Promise<Foam>(() => {})
  );
  const target = URI.file('/workspace/embedded.md');
  expect(captured.openEmbedTarget).toBeTypeOf('function');
  await captured.openEmbedTarget!(target);
  expect(captured.execute).toHaveBeenCalledExactlyOnceWith(
    'vscode.openWith',
    target.toString(),
    'foam.livePreviewEditor'
  );
});

it('opens Live Preview explicitly without associations or native selection', async () => {
  captured.execute.mockReset();
  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    new Promise<Foam>(() => {})
  );
  const uri = URI.file('/workspace/p05-unique-destination.md');
  await captured.dependencies!.openInVsCode(uri, {
    start: { line: 4, character: 0 },
    end: { line: 10, character: 0 },
  });
  expect(captured.execute.mock.calls).toEqual([
    ['vscode.openWith', uri.toString(), 'foam.livePreviewEditor'],
  ]);
});

it('routes ambiguous QuickPick selection through foam.livePreviewEditor without awaiting QuickPick in link.open', async () => {
  captured.execute.mockReset();
  captured.showQuickPick.mockReset();
  captured.stat.mockReset();
  captured.stat.mockResolvedValue({ type: 1 });

  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const files: Record<string, string> = {
    'p05-s1b-c-idx-src.md': 'See [[p05-s1b-c-idx-dup]].',
    'a/p05-s1b-c-idx-dup.md': '# Dup A',
    'b/p05-s1b-c-idx-dup.md': '# Dup B',
  };
  const dataStore: IDataStore = {
    list: async () => Object.keys(files).map(p => root.joinPath(p)),
    read: async (uri: URI) =>
      files[uri.path.replace(/^\/workspace\//, '')] ?? null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => true,
  };
  const workspace = new FoamWorkspace([root], '.md');
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  for (const [rel, content] of Object.entries(files)) {
    workspace.set(parser.parse(root.joinPath(rel), content));
  }

  let resolvePick!: (item: unknown) => void;
  captured.showQuickPick.mockImplementation(
    (items: Array<{ uri: URI; description: string }>) =>
      new Promise(resolve => {
        resolvePick = () => resolve(items[1]);
      })
  );

  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    Promise.resolve({ workspace, services: { parser } } as unknown as Foam)
  );

  const doc = {
    uri: root.joinPath('p05-s1b-c-idx-src.md'),
    version: 3,
    isClosed: false,
    getText: () => files['p05-s1b-c-idx-src.md'],
  } as unknown as TextDocument;

  const status = await captured.openLink!(
    doc,
    { line: 0, character: 8 },
    { sessionId: 'session-idx', signal: new AbortController().signal }
  );

  // link.open returns 'ambiguous' promptly before user picks
  expect(status).toBe('ambiguous');
  expect(captured.execute).not.toHaveBeenCalled();

  resolvePick(undefined);
  await vi.waitFor(() => {
    expect(captured.execute.mock.calls).toEqual([
      [
        'vscode.openWith',
        root.joinPath('b/p05-s1b-c-idx-dup.md').toString(),
        'foam.livePreviewEditor',
      ],
    ]);
  });
});

it('wires provideCompletion (6th LivePreviewEditorProvider arg) through to Host completion provider', async () => {
  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const ws = new FoamWorkspace([root], '.md');
  ws.set(parser.parse(root.joinPath('p05-s2a-src.md'), '# Src\n'));
  ws.set(
    parser.parse(
      root.joinPath('p05-s2a-target.md'),
      '---\ntags: p05-s2b-tag\n---\n# Target Note\n\n## Initial Heading\n\nBody ^init-blk\n'
    )
  );
  const graph = FoamGraph.fromWorkspace(ws);
  const tags = FoamTags.fromWorkspace(ws);

  try {
    const context = { subscriptions: [], extensionUri: undefined };
    await liveEditor(
      context as unknown as ExtensionContext,
      Promise.resolve({
        workspace: ws,
        graph,
        tags,
        services: { parser },
      } as unknown as Foam)
    );

    const doc = {
      uri: root.joinPath('p05-s2a-src.md'),
      getText: () => 'See [[p05-s2a',
    } as unknown as TextDocument;

    const result = (await captured.provideCompletion!(doc, {
      line: 0,
      character: 13,
    })) as { status: string; items?: Array<{ insertText: string }> };

    expect(result.status).toBe('ok');
    expect(result.items?.some(i => i.insertText === 'p05-s2a-target')).toBe(
      true
    );

    // P05-S2b: same-note heading and tag wiring through index.ts
    const headingDoc = {
      uri: root.joinPath('p05-s2a-src.md'),
      getText: () => '# Live Src Heading\n\n[[#Live',
    } as unknown as TextDocument;
    const headingRes = (await captured.provideCompletion!(headingDoc, {
      line: 2,
      character: 7,
    })) as {
      status: string;
      items?: Array<{ insertText: string; kind: string }>;
    };
    expect(headingRes.status).toBe('ok');
    expect(headingRes.items).toEqual([
      expect.objectContaining({
        insertText: 'Live Src Heading',
        kind: 'section',
      }),
    ]);

    const tagDoc = {
      uri: root.joinPath('p05-s2a-src.md'),
      getText: () => '#p05-s2b',
    } as unknown as TextDocument;
    const tagRes = (await captured.provideCompletion!(tagDoc, {
      line: 0,
      character: 8,
    })) as {
      status: string;
      items?: Array<{ insertText: string; kind: string }>;
    };
    expect(tagRes.status).toBe('ok');
    expect(tagRes.items).toEqual([
      expect.objectContaining({
        insertText: 'p05-s2b-tag',
        kind: 'tag',
      }),
    ]);
  } finally {
    tags.dispose();
    graph.dispose();
    ws.dispose();
  }
});

it('routes images to vscode.open, supported audio/video to foam.mediaViewer, safe FILE_TOO_LARGE fallback, and fails closed on security errors', async () => {
  captured.execute.mockReset();
  captured.stat.mockReset();
  captured.getWorkspaceFolder.mockReset();
  captured.resolveMediaResource.mockReset();
  captured.openMediaViewerPanel.mockReset();

  const root = URI.file('/workspace');
  captured.stat.mockResolvedValue({ type: 1 });
  captured.getWorkspaceFolder.mockReturnValue({ uri: root });

  const parser = createMarkdownParser();
  const sourceText =
    '[[p05-pic.png]] [[nested/photo.jpg]] [[demo.webm]] [[clip.mp4]] [[song.mp3]] [[big.mp4]] [[bad.mp4]] [[note]]';
  const ws = new FoamWorkspace([root], '.md');
  ws.registerProvider(
    new MarkdownResourceProvider(
      {
        list: async () => [],
        read: async () => null,
        write: async () => {},
        delete: async () => {},
        move: async () => {},
        exists: async () => true,
      },
      parser
    )
  );
  ws.registerProvider(
    new AttachmentResourceProvider(defaultAttachmentExtensions)
  );
  ws.set(parser.parse(root.joinPath('src.md'), sourceText));
  ws.set(parser.parse(root.joinPath('note.md'), '# Note\n'));
  for (const media of [
    'p05-pic.png',
    'nested/photo.jpg',
    'demo.webm',
    'clip.mp4',
    'song.mp3',
    'big.mp4',
    'bad.mp4',
  ]) {
    const uri = root.joinPath(media);
    ws.set({
      uri,
      type: /\.(png|jpg)$/i.test(media) ? 'image' : 'attachment',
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

  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    Promise.resolve({ workspace: ws, services: { parser } } as unknown as Foam)
  );
  const doc = {
    uri: root.joinPath('src.md'),
    version: 1,
    isClosed: false,
    getText: () => sourceText,
  } as unknown as TextDocument;
  const session = {
    sessionId: 's-media',
    signal: new AbortController().signal,
  };

  // 1. Images & non-foam.mediaViewer attachments (webm) -> native vscode.open
  for (const needle of ['p05-pic.png', 'nested/photo.jpg', 'demo.webm']) {
    expect(
      await captured.openLink!(
        doc,
        { line: 0, character: sourceText.indexOf(needle) + 1 },
        session
      )
    ).toBe('opened');
  }
  expect(captured.execute.mock.calls).toEqual([
    ['vscode.open', root.joinPath('p05-pic.png').toString()],
    ['vscode.open', root.joinPath('nested/photo.jpg').toString()],
    ['vscode.open', root.joinPath('demo.webm').toString()],
  ]);
  expect(captured.resolveMediaResource).not.toHaveBeenCalled();

  // 2. Supported MP4/MP3 -> resolveMediaResource + openMediaViewerPanel
  captured.execute.mockReset();
  const fakeVideo = { mime: 'video/mp4', bytes: new ArrayBuffer(4) };
  const fakeAudio = { mime: 'audio/mpeg', bytes: new ArrayBuffer(4) };
  captured.resolveMediaResource
    .mockResolvedValueOnce(fakeVideo)
    .mockResolvedValueOnce(fakeAudio);

  expect(
    await captured.openLink!(
      doc,
      { line: 0, character: sourceText.indexOf('clip.mp4') + 1 },
      session
    )
  ).toBe('opened');
  expect(
    await captured.openLink!(
      doc,
      { line: 0, character: sourceText.indexOf('song.mp3') + 1 },
      session
    )
  ).toBe('opened');
  expect(captured.openMediaViewerPanel.mock.calls).toEqual([
    [fakeVideo, 'clip.mp4'],
    [fakeAudio, 'song.mp3'],
  ]);
  expect(captured.execute).not.toHaveBeenCalled();

  // 3. FILE_TOO_LARGE -> safe fallback to vscode.open
  captured.execute.mockReset();
  captured.openMediaViewerPanel.mockReset();
  captured.resolveMediaResource.mockRejectedValueOnce(
    new MediaResolveError('FILE_TOO_LARGE')
  );
  expect(
    await captured.openLink!(
      doc,
      { line: 0, character: sourceText.indexOf('big.mp4') + 1 },
      session
    )
  ).toBe('opened');
  expect(captured.execute.mock.calls).toEqual([
    ['vscode.open', root.joinPath('big.mp4').toString()],
  ]);
  expect(captured.openMediaViewerPanel).not.toHaveBeenCalled();

  // 4. Security/signature failures MUST fail closed (never call vscode.open)
  for (const code of [
    'UNSUPPORTED_TYPE',
    'OUTSIDE_WORKSPACE',
    'UNSUPPORTED_SCHEME',
    'MALFORMED_DESTINATION',
    'NOT_FOUND',
    'FILE_CHANGED',
  ] as const) {
    captured.execute.mockReset();
    captured.resolveMediaResource.mockRejectedValueOnce(
      new MediaResolveError(code)
    );
    expect(
      await captured.openLink!(
        doc,
        { line: 0, character: sourceText.indexOf('bad.mp4') + 1 },
        session
      )
    ).toBe('error');
    expect(captured.execute).not.toHaveBeenCalled();
  }

  // 5. Markdown note still uses foam.livePreviewEditor
  captured.execute.mockReset();
  expect(
    await captured.openLink!(
      doc,
      { line: 0, character: sourceText.indexOf('note') + 1 },
      session
    )
  ).toBe('opened');
  expect(captured.execute.mock.calls).toEqual([
    [
      'vscode.openWith',
      root.joinPath('note.md').toString(),
      'foam.livePreviewEditor',
    ],
  ]);
});

it('wires provideHover into LivePreviewEditorProvider and resolves open documents', async () => {
  captured.provideHover = undefined;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'foam-hover-wire-'));
  try {
    await writeFile(path.join(tmpDir, 'source.md'), 'See [[target]].');
    await writeFile(
      path.join(tmpDir, 'target.md'),
      '# Target Note\n\nBody text.'
    );
    const root = URI.file(tmpDir);
    const parser = createMarkdownParser();
    const dataStore: IDataStore = {
      list: async () => [
        root.joinPath('source.md'),
        root.joinPath('target.md'),
      ],
      read: async uri =>
        uri.path.endsWith('target.md') ? '# Target Note\n\nBody text.' : null,
      write: async () => {},
      delete: async () => {},
      move: async () => {},
      exists: async () => true,
    };
    const workspace = new FoamWorkspace([root], '.md');
    workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
    workspace.set(parser.parse(root.joinPath('source.md'), 'See [[target]].'));
    workspace.set(
      parser.parse(root.joinPath('target.md'), '# Target Note\n\nBody text.')
    );
    const graph = FoamGraph.fromWorkspace(workspace);
    const tags = FoamTags.fromWorkspace(workspace);
    const context = { subscriptions: [], extensionUri: undefined };

    await liveEditor(
      context as unknown as ExtensionContext,
      Promise.resolve({
        workspace,
        graph,
        tags,
        services: { parser },
      } as unknown as Foam)
    );

    expect(typeof captured.provideHover).toBe('function');
    const doc = {
      uri: root.joinPath('source.md'),
      version: 1,
      isClosed: false,
      getText: () => 'See [[target]].',
    } as unknown as TextDocument;

    const result = await captured.provideHover!(doc, { line: 0, character: 6 });
    expect(result).toMatchObject({
      status: 'ok',
      kind: 'note',
      title: 'Target Note',
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

it('registers _foam.liveEditor.openResource and forwards optional viewColumn to vscode.openWith', async () => {
  captured.execute.mockReset();
  captured.registerCommand.mockReset();
  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    new Promise<Foam>(() => {})
  );

  const registration = captured.registerCommand.mock.calls.find(
    call => call[0] === '_foam.liveEditor.openResource'
  );
  expect(registration).toBeDefined();
  const handler = registration![1] as (
    uri: URI,
    range?: unknown,
    viewColumn?: number
  ) => Promise<void>;

  const uri = URI.file('/workspace/graph-target.md');
  await handler(uri, undefined, 1);
  expect(captured.execute).toHaveBeenCalledWith(
    'vscode.openWith',
    uri.toString(),
    'foam.livePreviewEditor',
    1
  );
});

it('guards _foam.liveEditor.openResource against invalid URIs, non-.md files, and malformed ranges', async () => {
  captured.execute.mockReset();
  captured.registerCommand.mockReset();
  captured.openAndRevealCalls.length = 0;
  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    new Promise<Foam>(() => {})
  );

  const registration = captured.registerCommand.mock.calls.find(
    call => call[0] === '_foam.liveEditor.openResource'
  );
  expect(registration).toBeDefined();
  const handler = registration![1] as (
    uri: unknown,
    range?: unknown,
    viewColumn?: number
  ) => Promise<void>;

  await handler(undefined);
  await handler({ path: '/workspace/not-a-uri.md' });
  await handler(URI.file('/workspace/pic.png'));
  expect(captured.execute).not.toHaveBeenCalled();
  expect(captured.openAndRevealCalls).toHaveLength(0);

  const mdUri = URI.file('/workspace/valid.md');
  await handler(mdUri, {
    start: { line: Number.NaN, character: 0 },
    end: { line: 1, character: 0 },
  });
  await handler(mdUri, { start: { line: 0 } });
  expect(captured.openAndRevealCalls).toEqual([
    { uri: mdUri, range: undefined, viewColumn: undefined },
    { uri: mdUri, range: undefined, viewColumn: undefined },
  ]);

  const validRange = {
    start: { line: 2, character: 1 },
    end: { line: 2, character: 5 },
  };
  await handler(mdUri, validRange, 1);
  expect(captured.openAndRevealCalls[2]).toEqual({
    uri: mdUri,
    range: validRange,
    viewColumn: 1,
  });
});

it('prompts for missing wikilinks, creates via foam-vscode.create-note with exclusiveWrite & sourceContext, refreshes workspace, and opens in Live Preview', async () => {
  captured.execute.mockReset();
  captured.showWarningMessage.mockReset();
  captured.showErrorMessage.mockReset();
  captured.openAndRevealCalls.length = 0;

  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const workspace = new FoamWorkspace([root], '.md');
  const dataStore: IDataStore = {
    list: async () => [root.joinPath('notes/source.md')],
    read: async () => null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => false,
  };
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  const fetchAndSet = vi.fn(async (uri: URI) =>
    parser.parse(uri, '# New Note')
  );
  workspace.fetchAndSet = fetchAndSet;
  workspace.set(
    parser.parse(
      root.joinPath('notes/source.md'),
      'See [[new-note#Sec|Alias]].'
    )
  );

  let resolveModal!: (value: string | undefined) => void;
  captured.showWarningMessage.mockImplementation(
    () =>
      new Promise<string | undefined>(resolve => {
        resolveModal = resolve;
      })
  );
  const createdUri = root.joinPath('new-note.md');
  captured.execute.mockImplementation(async (command: string) => {
    if (command === 'foam-vscode.create-note') {
      return { didCreateFile: true, uri: createdUri };
    }
    return undefined;
  });

  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    Promise.resolve({ workspace, services: { parser } } as unknown as Foam)
  );

  const doc = {
    uri: root.joinPath('notes/source.md'),
    version: 5,
    isClosed: false,
    getText: () => 'See [[new-note#Sec|Alias]].',
  } as unknown as TextDocument;

  const status = await captured.openLink!(
    doc,
    { line: 0, character: 8 },
    { sessionId: 'session-missing', signal: new AbortController().signal }
  );

  expect(status).toBe('missing');
  expect(captured.showWarningMessage).toHaveBeenCalledTimes(1);
  expect(captured.execute).not.toHaveBeenCalled();

  resolveModal('Create Note');
  await vi.waitFor(() => {
    expect(captured.openAndRevealCalls).toHaveLength(1);
  });

  const createCall = captured.execute.mock.calls.find(
    call => call[0] === 'foam-vscode.create-note'
  );
  expect(createCall).toBeDefined();
  expect(createCall![1]).toMatchObject({
    title: 'new-note',
    notePath: 'new-note.md',
    onFileExists: 'open',
    exclusiveWrite: true,
    sourceContext: {
      directory: root.joinPath('notes'),
      selectedText: '',
    },
  });
  expect(typeof createCall![1].validateSourceLink).toBe('function');
  expect(fetchAndSet).toHaveBeenCalledWith(createdUri);
  expect(captured.openAndRevealCalls[0]).toEqual({
    uri: createdUri,
    range: undefined,
    viewColumn: undefined,
  });
});

it('cancels missing-note creation when modal is dismissed or source document changes, and passes resolve-from-current-dir for relative Markdown links', async () => {
  captured.execute.mockReset();
  captured.showWarningMessage.mockReset();
  captured.openAndRevealCalls.length = 0;

  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const workspace = new FoamWorkspace([root], '.md');
  const dataStore: IDataStore = {
    list: async () => [root.joinPath('notes/source.md')],
    read: async () => null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => false,
  };
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  workspace.fetchAndSet = vi.fn(async uri => parser.parse(uri, '# Sub'));
  workspace.set(
    parser.parse(
      root.joinPath('notes/source.md'),
      'See [New](./sub/new.md) and [[cancel-me]].'
    )
  );

  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    Promise.resolve({ workspace, services: { parser } } as unknown as Foam)
  );

  // 1. Cancel on modal
  captured.showWarningMessage.mockResolvedValueOnce(undefined);
  let docText = 'See [New](./sub/new.md) and [[cancel-me]].';
  let docVersion = 1;
  const doc = {
    uri: root.joinPath('notes/source.md'),
    get version() {
      return docVersion;
    },
    isClosed: false,
    getText: () => docText,
  } as unknown as TextDocument;

  expect(
    await captured.openLink!(
      doc,
      { line: 0, character: 32 },
      { sessionId: 's-cancel', signal: new AbortController().signal }
    )
  ).toBe('missing');
  await vi.waitFor(() => {
    expect(captured.showWarningMessage).toHaveBeenCalledTimes(1);
  });
  expect(captured.execute).not.toHaveBeenCalled();

  // 2. Source edited before confirmation finishes
  let resolveSlow!: (v: string | undefined) => void;
  captured.showWarningMessage.mockImplementationOnce(
    () =>
      new Promise<string | undefined>(resolve => {
        resolveSlow = resolve;
      })
  );
  await captured.openLink!(
    doc,
    { line: 0, character: 32 },
    { sessionId: 's-edit', signal: new AbortController().signal }
  );
  docVersion = 2;
  docText = 'Edited away';
  for (const listener of captured.onDidChangeListeners) {
    listener({ document: doc, contentChanges: [{ text: 'x' }] });
  }
  resolveSlow('Create Note');
  await Promise.resolve();
  expect(captured.execute).not.toHaveBeenCalled();

  // 3. Relative Markdown link passes onRelativeNotePath: 'resolve-from-current-dir'
  docVersion = 3;
  docText = 'See [New](./sub/new.md) and [[cancel-me]].';
  const relTarget = root.joinPath('notes/sub/new.md');
  captured.showWarningMessage.mockResolvedValueOnce('Create Note');
  captured.execute.mockImplementation(async (cmd: string) =>
    cmd === 'foam-vscode.create-note'
      ? { didCreateFile: true, uri: relTarget }
      : undefined
  );
  await captured.openLink!(
    doc,
    { line: 0, character: 6 },
    { sessionId: 's-rel', signal: new AbortController().signal }
  );
  await vi.waitFor(() => {
    expect(captured.openAndRevealCalls).toHaveLength(1);
  });
  const relCall = captured.execute.mock.calls.find(
    call => call[0] === 'foam-vscode.create-note'
  );
  expect(relCall![1]).toMatchObject({
    notePath: './sub/new.md',
    onRelativeNotePath: 'resolve-from-current-dir',
    exclusiveWrite: true,
  });
});

it('handles uppercase .MD extension without doubling .md and distinguishes self-edit from user edit during create-note', async () => {
  captured.execute.mockReset();
  captured.showWarningMessage.mockReset();
  captured.openAndRevealCalls.length = 0;

  const root = URI.file('/workspace');
  const parser = createMarkdownParser();
  const workspace = new FoamWorkspace([root], '.md');
  const dataStore: IDataStore = {
    list: async () => [root.joinPath('source.md')],
    read: async () => null,
    write: async () => {},
    delete: async () => {},
    move: async () => {},
    exists: async () => false,
  };
  workspace.registerProvider(new MarkdownResourceProvider(dataStore, parser));
  const fetchAndSet = vi.fn(async (uri: URI) => parser.parse(uri, '# Note'));
  workspace.fetchAndSet = fetchAndSet;
  workspace.set(
    parser.parse(root.joinPath('source.md'), 'See [[new.MD]] and [[other]].')
  );

  const context = { subscriptions: [], extensionUri: undefined };
  await liveEditor(
    context as unknown as ExtensionContext,
    Promise.resolve({ workspace, services: { parser } } as unknown as Foam)
  );

  let docVersion = 1;
  let docText = 'See [[new.MD]] and [[other]].';
  const doc = {
    uri: root.joinPath('source.md'),
    get version() {
      return docVersion;
    },
    isClosed: false,
    getText: () => docText,
  } as unknown as TextDocument;

  // 1. Uppercase .MD extension + self-initiated #1327 link edit still opens note
  const upperUri = root.joinPath('new.MD');
  captured.showWarningMessage.mockResolvedValueOnce('Create Note');
  captured.execute.mockImplementationOnce(async () => {
    docVersion = 2;
    docText = 'See [[renamed]] and [[other]].';
    for (const listener of captured.onDidChangeListeners) {
      listener({
        document: doc,
        contentChanges: [
          {
            range: {
              start: { line: 0, character: 4 },
              end: { line: 0, character: 14 },
            },
            text: '[[renamed]]',
          },
        ],
      });
    }
    return { didCreateFile: true, uri: upperUri };
  });

  await captured.openLink!(
    doc,
    { line: 0, character: 8 },
    { sessionId: 's-upper', signal: new AbortController().signal }
  );
  await vi.waitFor(() => {
    expect(captured.openAndRevealCalls).toHaveLength(1);
  });
  expect(captured.execute.mock.calls[0][1]).toMatchObject({
    title: 'new',
    notePath: 'new.MD',
  });

  // 2. Real user edit on another line during createNote aborts refreshWorkspace & openNote
  docVersion = 3;
  docText = 'See [[renamed]] and [[other]].\nLine 2';
  const otherUri = root.joinPath('other.md');
  captured.showWarningMessage.mockResolvedValueOnce('Create Note');
  captured.execute.mockImplementationOnce(async () => {
    docVersion = 4;
    docText = 'See [[renamed]] and [[other]].\nUser edited line 2';
    for (const listener of captured.onDidChangeListeners) {
      listener({
        document: doc,
        contentChanges: [
          {
            range: {
              start: { line: 1, character: 0 },
              end: { line: 1, character: 6 },
            },
            text: 'User edited line 2',
          },
        ],
      });
    }
    return { didCreateFile: true, uri: otherUri };
  });

  await captured.openLink!(
    doc,
    { line: 0, character: 22 },
    { sessionId: 's-user-edit', signal: new AbortController().signal }
  );
  await vi.waitFor(() => {
    expect(
      captured.execute.mock.calls.filter(
        call => call[0] === 'foam-vscode.create-note'
      )
    ).toHaveLength(2);
  });
  expect(fetchAndSet).toHaveBeenCalledTimes(1);
  expect(captured.openAndRevealCalls).toHaveLength(1);
});

it('memoizes parser.parse per open (uri, version) and invalidates on version bump or document close', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'foam-parse-cache-'));
  try {
    const root = URI.file(dir);
    const sourcePath = path.join(dir, 'source.md');
    const targetPath = path.join(dir, 'target.md');
    await writeFile(sourcePath, '# Source\n\nSee [[target]].\n', 'utf8');
    await writeFile(targetPath, '# Target\n\nTarget body.\n', 'utf8');

    const parser = createMarkdownParser([]);
    const parseSpy = vi.spyOn(parser, 'parse');
    const workspace = new FoamWorkspace([root]);
    const dataStore = {
      list: async () => [URI.file(sourcePath), URI.file(targetPath)],
      read: async (uri: URI) => {
        if (uri.isEqual(URI.file(sourcePath))) {
          return '# Source\n\nSee [[target]].\n';
        }
        return '# Target\n\nTarget body.\n';
      },
    } as unknown as IDataStore;
    const mdProvider = new MarkdownResourceProvider(dataStore, parser);
    workspace.registerProvider(mdProvider);
    await workspace.fetchAndSet(URI.file(sourcePath));
    await workspace.fetchAndSet(URI.file(targetPath));

    const graph = FoamGraph.fromWorkspace(workspace);
    const tags = FoamTags.fromWorkspace(workspace);

    const context = { subscriptions: [], extensionUri: undefined };
    await liveEditor(
      context as unknown as ExtensionContext,
      Promise.resolve({
        workspace,
        graph,
        tags,
        services: { parser },
      } as unknown as Foam)
    );

    let docVersion = 1;
    let docText = '# Source\n\nSee [[target]].\n';
    const sourceDoc = {
      uri: URI.file(sourcePath),
      get version() {
        return docVersion;
      },
      isClosed: false,
      getText: () => docText,
      lineCount: 3,
      lineAt: (n: number) => {
        const lines = docText.split('\n');
        return { range: { end: { character: lines[n]?.length ?? 0 } } };
      },
    } as unknown as TextDocument;
    captured.textDocuments = [sourceDoc];
    captured.stat.mockResolvedValue({ type: 1 });
    parseSpy.mockClear();

    await captured.provideHover!(sourceDoc, { line: 2, character: 6 });
    await captured.provideCompletion!(sourceDoc, { line: 2, character: 8 });
    await captured.openLink!(sourceDoc, { line: 2, character: 6 });

    const sourceParsesAtV1 = parseSpy.mock.calls.filter(call =>
      call[0].isEqual(URI.file(sourcePath))
    );
    expect(sourceParsesAtV1).toHaveLength(1);

    docVersion = 2;
    docText = '# Source\n\nSee [[target]]. \n';
    await captured.provideHover!(sourceDoc, { line: 2, character: 6 });
    const sourceParsesAtV2 = parseSpy.mock.calls.filter(call =>
      call[0].isEqual(URI.file(sourcePath))
    );
    expect(sourceParsesAtV2).toHaveLength(2);

    for (const listener of captured.onDidCloseListeners) {
      listener(sourceDoc);
    }
    await captured.provideHover!(sourceDoc, { line: 2, character: 6 });
    const sourceParsesAfterClose = parseSpy.mock.calls.filter(call =>
      call[0].isEqual(URI.file(sourcePath))
    );
    expect(sourceParsesAfterClose).toHaveLength(3);
  } finally {
    captured.textDocuments = [];
    await rm(dir, { recursive: true, force: true });
  }
});
