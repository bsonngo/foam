import { expect, it, vi } from 'vitest';
import type { ExtensionContext, TextDocument } from 'vscode';
import {
  createMarkdownParser,
  FoamWorkspace,
  MarkdownResourceProvider,
  URI,
} from '@foam/core';
import type { Foam, IDataStore } from '@foam/core';
import type { TextPosition } from '../../shared/protocol';
import type { RevealCoordinatorDependencies } from '../editor-reveal';
import liveEditor from '../../index';

const captured = vi.hoisted(() => ({
  dependencies: undefined as RevealCoordinatorDependencies | undefined,
  execute: vi.fn(),
  showQuickPick: vi.fn(),
  stat: vi.fn(),
  openLink: undefined as
    | ((
        document: TextDocument,
        position: TextPosition,
        session?: { sessionId: string; signal: AbortSignal }
      ) => Promise<string>)
    | undefined,
  onDidChangeListeners: [] as Array<(event: unknown) => void>,
}));
vi.mock('vscode', () => ({
  commands: { executeCommand: captured.execute },
  window: {
    registerCustomEditorProvider: vi.fn(),
    visibleTextEditors: [],
    showQuickPick: captured.showQuickPick,
  },
  workspace: {
    textDocuments: [],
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
  LivePreviewEditorProvider: class {
    constructor(
      _ext: unknown,
      _resolve: unknown,
      _watch: unknown,
      openLink?: typeof captured.openLink
    ) {
      captured.openLink = openLink;
    }
  },
}));
vi.mock('../editor-reveal', () => ({
  createRevealCoordinator: (dependencies: RevealCoordinatorDependencies) => {
    captured.dependencies = dependencies;
    return {
      openAndReveal: (uri: URI, range?: unknown) =>
        dependencies.openInVsCode(uri, range as never),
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
