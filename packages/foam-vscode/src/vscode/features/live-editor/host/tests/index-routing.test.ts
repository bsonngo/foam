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
import liveEditor from '../../index';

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
  showQuickPick: vi.fn(),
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
}));
vi.mock('vscode', () => ({
  commands: {
    executeCommand: captured.execute,
    registerCommand: captured.registerCommand,
  },
  window: {
    registerCustomEditorProvider: vi.fn(),
    visibleTextEditors: [],
    showQuickPick: captured.showQuickPick,
  },
  workspace: {
    textDocuments: [],
    workspaceFolders: [],
    getWorkspaceFolder: captured.getWorkspaceFolder,
    fs: { stat: captured.stat },
    onDidChangeTextDocument: (listener: (event: unknown) => void) => {
      captured.onDidChangeListeners.push(listener);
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
      provideHover?: typeof captured.provideHover
    ) {
      captured.openLink = openLink;
      captured.provideCompletion = provideCompletion;
      captured.provideHover = provideHover;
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
