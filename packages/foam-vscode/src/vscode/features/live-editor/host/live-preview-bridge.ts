import * as vscode from 'vscode';
import type { URI } from '@foam/core';
import type { TextRange } from '../shared/protocol';
import { toVsCodeUri } from '../../../utils/vsc-utils';

export const LIVE_PREVIEW_VIEW_TYPE = 'foam.livePreviewEditor';
export const LIVE_PREVIEW_OPEN_RESOURCE_COMMAND =
  '_foam.liveEditor.openResource';

export interface LivePreviewNavigationHandlers {
  hasSession(uri: URI): boolean;
  openAndReveal(
    uri: URI,
    range?: TextRange,
    viewColumn?: vscode.ViewColumn
  ): Promise<void>;
}

let activeHandlers: LivePreviewNavigationHandlers | undefined;

/**
 * Registers the Live Editor host's active session lookup and open-and-reveal
 * coordinator so other Foam features can reuse them without parallel state.
 */
export function registerLivePreviewNavigation(
  handlers: LivePreviewNavigationHandlers
): vscode.Disposable {
  activeHandlers = handlers;
  return {
    dispose: () => {
      if (activeHandlers === handlers) {
        activeHandlers = undefined;
      }
    },
  };
}

export function isMarkdownUri(uri: URI): boolean {
  return uri.asPlain().path.toLowerCase().endsWith('.md');
}

export function isActiveTabLivePreview(): boolean {
  const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  return (
    !!input &&
    typeof input === 'object' &&
    'viewType' in input &&
    input.viewType === LIVE_PREVIEW_VIEW_TYPE
  );
}

export function isActiveTabNativeMarkdown(): boolean {
  const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
  const input = activeTab?.input;
  if (
    input &&
    typeof input === 'object' &&
    'uri' in input &&
    input.uri != null &&
    !('viewType' in input) &&
    !('notebookType' in input)
  ) {
    const uri = input.uri as vscode.Uri;
    return uri.path.toLowerCase().endsWith('.md');
  }
  if (!activeTab) {
    return !!vscode.window.activeTextEditor?.document.uri.path
      .toLowerCase()
      .endsWith('.md');
  }
  return false;
}

export function hasLivePreviewSession(uri: URI): boolean {
  return activeHandlers?.hasSession(uri) ?? false;
}

export async function openInLivePreview(
  uri: URI,
  range?: TextRange,
  viewColumn?: vscode.ViewColumn
): Promise<void> {
  if (activeHandlers) {
    await activeHandlers.openAndReveal(uri, range, viewColumn);
    return;
  }
  if (viewColumn !== undefined) {
    await vscode.commands.executeCommand(
      'vscode.openWith',
      toVsCodeUri(uri.asPlain()),
      LIVE_PREVIEW_VIEW_TYPE,
      viewColumn
    );
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.openWith',
    toVsCodeUri(uri.asPlain()),
    LIVE_PREVIEW_VIEW_TYPE
  );
}
