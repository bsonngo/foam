import type * as vscode from 'vscode';
import type { RpcResponse } from '../shared/protocol';

/** Browser extension hosts cannot verify filesystem realpaths. */
export class ImageResolveError extends Error {
  readonly code = 'UNSUPPORTED_SCHEME';

  constructor() {
    super('This image location is not supported.');
  }
}

export async function resolveImageResource(
  _documentUri: vscode.Uri,
  _workspaceFolder: vscode.WorkspaceFolder | undefined,
  _destination: string
): Promise<
  Extract<RpcResponse, { method: 'image.resolve'; ok: true }>['result']
> {
  throw new ImageResolveError();
}
