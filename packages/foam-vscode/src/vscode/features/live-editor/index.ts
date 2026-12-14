import * as vscode from 'vscode';
import { LivePreviewEditorProvider } from './host/provider';

export default async function liveEditor(context: vscode.ExtensionContext) {
  const provider = new LivePreviewEditorProvider(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      'foam.livePreviewEditor',
      provider,
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: false },
      }
    )
  );
}
