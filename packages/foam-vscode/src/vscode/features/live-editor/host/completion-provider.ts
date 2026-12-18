import {
  completionAt,
  foldForMatching,
  getRootUriFor,
  isSubsequence,
  uriToWorkspacePath,
} from '@foam/core';
import type { FoamGraph, FoamWorkspace, URI } from '@foam/core';
import { createWikilinkCompletionCandidates } from '../../../../navigation/wikilink-completion';
import type { WikilinkCompletionOptions } from '../../../../navigation/wikilink-completion';
import {
  MAX_COMPLETION_ITEMS,
  MAX_COMPLETION_PAYLOAD_BYTES,
  MAX_COMPLETION_TEXT_LENGTH,
} from '../shared/protocol';
import type {
  CompletionItemWire,
  CompletionProvideResult,
  TextPosition,
} from '../shared/protocol';

export interface CompletionProviderDependencies {
  workspace: FoamWorkspace;
  graph: FoamGraph;
  getOptions(): Omit<WikilinkCompletionOptions, 'relativePath'>;
}

function isWithinRoot(uri: URI, root: URI): boolean {
  if (uri.scheme !== root.scheme || uri.authority !== root.authority) {
    return false;
  }
  const rootPath = root.path.replace(/\/$/, '') || '/';
  const path = uri.path;
  const compare =
    path.length >= 3 && path[2] === ':'
      ? (value: string) => value.toLowerCase()
      : (value: string) => value;
  const normalizedPath = compare(path);
  const normalizedRoot = compare(rootPath);
  return (
    normalizedPath === normalizedRoot ||
    normalizedPath.startsWith(
      normalizedRoot === '/' ? '/' : `${normalizedRoot}/`
    )
  );
}

function isPermittedUri(uri: URI, workspace: FoamWorkspace): boolean {
  return workspace.roots.some(root => isWithinRoot(uri, root));
}

function positionToOffset(
  text: string,
  position: TextPosition
): number | undefined {
  if (
    !Number.isSafeInteger(position.line) ||
    !Number.isSafeInteger(position.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return undefined;
  }
  const lines = text.split(/\r\n|\r|\n/);
  const targetLine = lines[position.line];
  if (targetLine === undefined || position.character > targetLine.length) {
    return undefined;
  }
  let offset = 0;
  let lineIndex = 0;
  let cursor = 0;
  while (lineIndex < position.line && cursor < text.length) {
    const lf = text.indexOf('\n', cursor);
    const cr = text.indexOf('\r', cursor);
    let breakAt: number;
    let breakLen: number;
    if (lf === -1 && cr === -1) {
      return undefined;
    } else if (cr !== -1 && (lf === -1 || cr < lf)) {
      breakAt = cr;
      breakLen = text[cr + 1] === '\n' ? 2 : 1;
    } else {
      breakAt = lf;
      breakLen = 1;
    }
    offset = breakAt + breakLen;
    cursor = offset;
    lineIndex++;
  }
  return offset + position.character;
}

function offsetToPosition(text: string, offset: number): TextPosition {
  const before = text.slice(0, offset);
  const lines = before.split(/\r\n|\r|\n/);
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1].length,
  };
}

function isSafeText(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_COMPLETION_TEXT_LENGTH &&
    !value.includes('\n') &&
    !value.includes('\r')
  );
}

function formatSafeRelativePath(uri: URI, workspace: FoamWorkspace): string {
  const relative = uriToWorkspacePath(uri, workspace);
  if (workspace.roots.length <= 1) {
    return relative;
  }
  const root = getRootUriFor(workspace, uri);
  return `${root.getBasename()}/${relative}`;
}

export function createCompletionProvider({
  workspace,
  graph,
  getOptions,
}: CompletionProviderDependencies) {
  return function provideCompletion(
    sourceUri: URI,
    text: string,
    position: TextPosition
  ): CompletionProvideResult {
    if (!sourceUri.isMarkdown() || !isPermittedUri(sourceUri, workspace)) {
      return { status: 'none' };
    }
    const offset = positionToOffset(text, position);
    if (offset === undefined) {
      return { status: 'none' };
    }

    const context = completionAt(text, offset);
    if (context?.kind !== 'link') {
      return { status: 'none' };
    }

    const from = offsetToPosition(text, context.start + 2);
    if (from.line !== position.line) {
      return { status: 'none' };
    }

    const options = getOptions();
    const rawCandidates = createWikilinkCompletionCandidates(workspace, graph, {
      ...options,
      relativePath: uri => formatSafeRelativePath(uri, workspace),
    });

    const foldedQuery = foldForMatching(context.query.trim());
    const items: CompletionItemWire[] = [];
    const encoder = new TextEncoder();
    // Account for array brackets and commas conservatively within payload budget.
    let totalBytes = 2;
    let truncated = false;

    for (const candidate of rawCandidates) {
      if (
        (candidate.kind === 'resource' || candidate.kind === 'alias') &&
        !isPermittedUri(candidate.uri, workspace)
      ) {
        continue;
      }

      if (foldedQuery.length > 0) {
        const matchTarget = foldForMatching(
          candidate.filterText ?? candidate.label
        );
        const matchInsert = foldForMatching(candidate.insertText);
        if (
          !isSubsequence(foldedQuery, matchTarget) &&
          !isSubsequence(foldedQuery, matchInsert)
        ) {
          continue;
        }
      }

      if (
        !isSafeText(candidate.label) ||
        !isSafeText(candidate.insertText) ||
        candidate.insertText.includes(']]')
      ) {
        continue;
      }

      const wireItem: CompletionItemWire = {
        label: candidate.label,
        insertText: candidate.insertText,
        kind:
          candidate.kind === 'resource'
            ? candidate.isDocument
              ? 'note'
              : 'attachment'
            : candidate.kind,
        ...(candidate.kind !== 'placeholder' && isSafeText(candidate.detail)
          ? { detail: candidate.detail }
          : {}),
        ...(candidate.filterText !== undefined &&
        isSafeText(candidate.filterText)
          ? { filterText: candidate.filterText }
          : {}),
      };

      const itemBytes = encoder.encode(JSON.stringify(wireItem)).byteLength + 1;
      if (
        items.length >= MAX_COMPLETION_ITEMS ||
        totalBytes + itemBytes > MAX_COMPLETION_PAYLOAD_BYTES
      ) {
        truncated = true;
        break;
      }
      totalBytes += itemBytes;
      items.push(wireItem);
    }

    return {
      status: 'ok',
      from,
      to: position,
      items,
      truncated,
    };
  };
}
