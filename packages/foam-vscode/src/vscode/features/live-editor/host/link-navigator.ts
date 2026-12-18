import { FoamWorkspace, MarkdownLink, Range } from '@foam/core';
import type { ResourceParser, URI } from '@foam/core';
import type { LinkOpenStatus, TextPosition } from '../shared/protocol';

export interface LinkNavigatorDependencies {
  workspace: FoamWorkspace;
  parser: ResourceParser;
  openUri(uri: URI): Promise<void>;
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

function isValidPosition(text: string, position: TextPosition): boolean {
  if (
    !Number.isSafeInteger(position.line) ||
    !Number.isSafeInteger(position.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return false;
  }
  const lines = text.split(/\r\n|\r|\n/);
  const line = lines[position.line];
  return line !== undefined && position.character <= line.length;
}

function hasDisallowedScheme(target: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//');
}

function escapesWorkspace(
  target: string,
  sourceUri: URI,
  workspace: FoamWorkspace
): boolean {
  try {
    const candidate = target.startsWith('/')
      ? workspace.resolveUri(target, sourceUri)
      : sourceUri.getDirectory().joinPath(target);
    return !isPermittedUri(candidate, workspace);
  } catch {
    return true;
  }
}

export function createLinkNavigator({
  workspace,
  parser,
  openUri,
}: LinkNavigatorDependencies) {
  return async function openLink(
    sourceUri: URI,
    text: string,
    position: TextPosition
  ): Promise<LinkOpenStatus> {
    if (
      !sourceUri.isMarkdown() ||
      !isPermittedUri(sourceUri, workspace) ||
      !isValidPosition(text, position)
    ) {
      return 'unsupported';
    }

    const source = parser.parse(sourceUri, text);
    const link = source.links.find(candidate =>
      Range.containsPosition(candidate.range, position)
    );
    if (
      !link ||
      link.isEmbed ||
      (link.type !== 'wikilink' && link.type !== 'link')
    ) {
      return 'unsupported';
    }

    let analyzed: ReturnType<typeof MarkdownLink.analyzeLink>;
    try {
      analyzed = MarkdownLink.analyzeLink(link);
    } catch {
      return 'unsupported';
    }

    if (
      analyzed.section ||
      analyzed.blockId ||
      !analyzed.target ||
      hasDisallowedScheme(analyzed.target)
    ) {
      return 'unsupported';
    }

    if (
      link.type === 'wikilink' &&
      FoamWorkspace.isIdentifier(analyzed.target)
    ) {
      if (analyzed.target.split('/').includes('..')) {
        return 'unsupported';
      }
      const byIdentifier = workspace
        .listByIdentifier(analyzed.target)
        .filter(resource => resource.uri.isMarkdown());
      const candidates = byIdentifier.length
        ? byIdentifier
        : workspace
            .listByDirectoryIdentifier(analyzed.target)
            .filter(resource => resource.uri.isMarkdown());
      if (candidates.length > 1) {
        return 'ambiguous';
      }
    } else if (escapesWorkspace(analyzed.target, sourceUri, workspace)) {
      return 'unsupported';
    }

    let targetUri: URI;
    try {
      targetUri = workspace.resolveLink(source, link);
    } catch {
      return 'error';
    }

    if (targetUri.fragment) {
      return 'unsupported';
    }
    if (targetUri.isPlaceholder()) {
      return 'missing';
    }

    const targetResource = workspace.find(targetUri);
    if (!targetResource) {
      return 'missing';
    }
    if (
      !targetResource.uri.isMarkdown() ||
      !isPermittedUri(targetResource.uri, workspace)
    ) {
      return 'unsupported';
    }

    try {
      await openUri(targetResource.uri.asPlain());
      return 'opened';
    } catch {
      return 'error';
    }
  };
}
