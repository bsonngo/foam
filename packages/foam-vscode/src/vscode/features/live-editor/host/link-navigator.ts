import { FoamWorkspace, MarkdownLink, Range, toSlug } from '@foam/core';
import type { Resource, ResourceParser, URI } from '@foam/core';
import type {
  LinkOpenStatus,
  TextPosition,
  TextRange,
} from '../shared/protocol';

export interface LinkNavigatorDependencies {
  workspace: FoamWorkspace;
  parser: ResourceParser;
  openUri(uri: URI, range?: TextRange): Promise<void>;
  getOpenDocumentText?(
    uri: URI
  ): string | undefined | Promise<string | undefined>;
}

const SELF_MD_FRAGMENT_LINK =
  /\[[^\]\r\n]+\]\((?:<(#[^>\r\n]+)>|(#[^)\s\r\n]+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;

const BLOCK_ID_FRAGMENT = /^\^([a-zA-Z0-9-]+)$/;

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

function isInFencedCodeBlock(lines: string[], targetLine: number): boolean {
  let activeFence: { char: string; length: number } | undefined;
  for (let i = 0; i <= targetLine; i++) {
    const match = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (!match) {
      continue;
    }
    const fence = match[1];
    if (!activeFence) {
      activeFence = { char: fence[0], length: fence.length };
    } else if (
      fence[0] === activeFence.char &&
      fence.length >= activeFence.length &&
      /^\s*$/.test(lines[i].slice(match[0].length))
    ) {
      activeFence = undefined;
    }
  }
  return activeFence !== undefined;
}

function isInsideInlineCode(line: string, column: number): boolean {
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < line.length && line[i + tickCount] === '`') {
        tickCount++;
      }
      const openEnd = i + tickCount;
      const closer = '`'.repeat(tickCount);
      let closeStart = line.indexOf(closer, openEnd);
      while (
        closeStart >= 0 &&
        (line[closeStart - 1] === '`' || line[closeStart + tickCount] === '`')
      ) {
        closeStart = line.indexOf(closer, closeStart + 1);
      }
      if (closeStart >= 0) {
        if (column >= i && column < closeStart + tickCount) {
          return true;
        }
        i = closeStart + tickCount;
        continue;
      }
      i = openEnd;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * Foam Core's markdown parser skips direct Markdown links whose resolved path
 * equals the source note's own path (e.g. `[Label](#heading)`). This small
 * Host adapter locates such self-note fragment links without modifying Core.
 */
function findSelfMarkdownFragmentLink(
  text: string,
  position: TextPosition
): { section: string; blockId: string } | undefined {
  const lines = text.split(/\r\n|\r|\n/);
  const line = lines[position.line];
  if (
    line === undefined ||
    isInFencedCodeBlock(lines, position.line) ||
    isInsideInlineCode(line, position.character)
  ) {
    return undefined;
  }
  SELF_MD_FRAGMENT_LINK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SELF_MD_FRAGMENT_LINK.exec(line)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (position.character < start || position.character > end) {
      continue;
    }
    if (start > 0 && line[start - 1] === '!') {
      continue;
    }
    const rawFragment = (match[1] ?? match[2] ?? '').slice(1);
    if (!rawFragment) {
      return undefined;
    }
    const blockMatch = BLOCK_ID_FRAGMENT.exec(rawFragment);
    return {
      section: blockMatch ? '' : rawFragment,
      blockId: blockMatch?.[1] ?? '',
    };
  }
  return undefined;
}

function toTextRange(range: Range): TextRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

type FragmentResolution =
  | { status: 'found'; range: TextRange }
  | { status: 'missing' }
  | { status: 'ambiguous' };

function resolveSectionRange(
  resource: Resource,
  rawSection: string,
  allowPercentDecode: boolean
): FragmentResolution {
  const candidates = [rawSection];
  if (allowPercentDecode) {
    try {
      const decoded = decodeURIComponent(rawSection);
      if (decoded && decoded !== rawSection) {
        candidates.push(decoded);
      }
    } catch {
      // Malformed percent-encoding falls back to literal matching.
    }
  }

  for (const reference of candidates) {
    const exactMatches = resource.sections.filter(
      section => section.label === reference
    );
    if (exactMatches.length > 1) {
      return { status: 'ambiguous' };
    }
    if (exactMatches.length === 1) {
      return {
        status: 'found',
        range: toTextRange(exactMatches[0].range),
      };
    }
  }

  for (const reference of candidates) {
    const slugMatches = resource.sections.filter(
      section => toSlug(section.label) === reference
    );
    if (slugMatches.length > 1) {
      return { status: 'ambiguous' };
    }
    if (slugMatches.length === 1) {
      return {
        status: 'found',
        range: toTextRange(slugMatches[0].range),
      };
    }
  }

  return { status: 'missing' };
}

function resolveBlockRange(
  resource: Resource,
  blockId: string
): FragmentResolution {
  const matches = resource.blocks.filter(block => block.id === blockId);
  if (matches.length > 1) {
    return { status: 'ambiguous' };
  }
  if (matches.length === 1) {
    return { status: 'found', range: toTextRange(matches[0].range) };
  }
  return { status: 'missing' };
}

export function createLinkNavigator({
  workspace,
  parser,
  openUri,
  getOpenDocumentText,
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

    let linkType: 'wikilink' | 'link';
    let target: string;
    let section: string;
    let blockId: string;

    if (!link) {
      const selfFragment = findSelfMarkdownFragmentLink(text, position);
      if (!selfFragment) {
        return 'unsupported';
      }
      linkType = 'link';
      target = '';
      section = selfFragment.section;
      blockId = selfFragment.blockId;
    } else {
      if (link.isEmbed || (link.type !== 'wikilink' && link.type !== 'link')) {
        return 'unsupported';
      }

      let analyzed: ReturnType<typeof MarkdownLink.analyzeLink>;
      try {
        analyzed = MarkdownLink.analyzeLink(link);
      } catch {
        return 'unsupported';
      }

      linkType = link.type;
      target = analyzed.target;
      section = analyzed.section;
      blockId = analyzed.blockId;
    }

    const hasFragment = Boolean(section || blockId);
    if (!target && !hasFragment) {
      return 'unsupported';
    }
    if (target && hasDisallowedScheme(target)) {
      return 'unsupported';
    }

    let targetResource: Resource;
    if (!target) {
      // Self-note fragment link (`[[#Heading]]`, `[[#^block-id]]`, `[Label](#heading)`).
      targetResource = source;
    } else {
      if (linkType === 'wikilink' && FoamWorkspace.isIdentifier(target)) {
        if (target.split('/').includes('..')) {
          return 'unsupported';
        }
        const byIdentifier = workspace
          .listByIdentifier(target)
          .filter(resource => resource.uri.isMarkdown());
        const candidates = byIdentifier.length
          ? byIdentifier
          : workspace
              .listByDirectoryIdentifier(target)
              .filter(resource => resource.uri.isMarkdown());
        if (candidates.length > 1) {
          return 'ambiguous';
        }
      } else if (escapesWorkspace(target, sourceUri, workspace)) {
        return 'unsupported';
      }

      let targetUri: URI;
      try {
        targetUri = workspace.resolveLink(source, link!);
      } catch {
        return 'error';
      }

      if (targetUri.isPlaceholder()) {
        return 'missing';
      }

      const found = workspace.find(targetUri);
      if (!found) {
        return 'missing';
      }
      if (!found.uri.isMarkdown() || !isPermittedUri(found.uri, workspace)) {
        return 'unsupported';
      }
      targetResource = found;
    }

    let revealRange: TextRange | undefined;
    if (hasFragment) {
      let parsedTarget = targetResource;
      if (target && getOpenDocumentText) {
        try {
          const openText = await getOpenDocumentText(
            targetResource.uri.asPlain()
          );
          if (typeof openText === 'string') {
            parsedTarget = parser.parse(targetResource.uri.asPlain(), openText);
          }
        } catch {
          return 'error';
        }
      }

      const resolution = blockId
        ? resolveBlockRange(parsedTarget, blockId)
        : resolveSectionRange(parsedTarget, section, linkType === 'link');
      if (resolution.status === 'ambiguous') {
        return 'ambiguous';
      }
      if (resolution.status === 'found') {
        revealRange = resolution.range;
      }
      // If fragment is missing on an existing note, open the note without an incorrect reveal.
    }

    try {
      await openUri(targetResource.uri.asPlain(), revealRange);
      return 'opened';
    } catch {
      return 'error';
    }
  };
}
