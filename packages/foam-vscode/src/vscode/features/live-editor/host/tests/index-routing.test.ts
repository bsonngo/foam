import { expect, it, vi } from 'vitest';
import type { ExtensionContext } from 'vscode';
import { URI } from '@foam/core';
import type { Foam } from '@foam/core';
import type { RevealCoordinatorDependencies } from '../editor-reveal';
import liveEditor from '../../index';

const captured = vi.hoisted(() => ({
  dependencies: undefined as RevealCoordinatorDependencies | undefined,
  execute: vi.fn(),
}));
vi.mock('vscode', () => ({
  commands: { executeCommand: captured.execute },
  window: { registerCustomEditorProvider: vi.fn(), visibleTextEditors: [] },
  Disposable: class {
    dispose() {}
  },
  Range: class {},
}));
vi.mock('../../../../utils/vsc-utils', () => ({
  toVsCodeUri: (uri: URI) => uri.toString(),
  fromVsCodeUri: (uri: URI) => uri,
}));
vi.mock('../provider', () => ({ LivePreviewEditorProvider: class {} }));
vi.mock('../editor-reveal', () => ({
  createRevealCoordinator: (dependencies: RevealCoordinatorDependencies) => {
    captured.dependencies = dependencies;
    return { dispose() {} };
  },
}));

it('opens Live Preview explicitly without associations or native selection', async () => {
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
