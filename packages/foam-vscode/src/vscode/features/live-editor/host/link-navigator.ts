import {
  FoamWorkspace,
  MarkdownLink,
  Range,
  ResourceLink,
  toSlug,
} from '@foam/core';
import type { Resource, ResourceParser, URI } from '@foam/core';
import type {
  LinkOpenStatus,
  TextPosition,
  TextRange,
} from '../shared/protocol';

export interface AmbiguousLinkContext {
  sourceUri: URI;
  linkRange: TextRange;
  rawTarget: string;
  fragment: { section: string; blockId: string };
  candidates: readonly Resource[];
  openCandidate(
    selectedUri: URI,
    canProceed?: () => boolean
  ): Promise<LinkOpenStatus>;
}

export interface MissingLinkContext {
  sourceUri: URI;
  link: ResourceLink;
  linkRange: TextRange;
  rawTarget: string;
  linkType: 'wikilink' | 'link';
  fragment: { section: string; blockId: string };
}

export interface LinkNavigatorDependencies {
  workspace: FoamWorkspace;
  parser: ResourceParser;
  openUri(uri: URI, range?: TextRange): Promise<void>;
  getOpenDocumentText?(
    uri: URI
  ): string | undefined | Promise<string | undefined>;
  exists?(uri: URI): boolean | Promise<boolean>;
  onAmbiguousLink?(context: AmbiguousLinkContext): void;
  onMissingLink?(context: MissingLinkContext): void;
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

export function isPermittedUri(uri: URI, workspace: FoamWorkspace): boolean {
  return workspace.roots.some(root => isWithinRoot(uri, root));
}

export function isSupportedTarget(resource: Resource): boolean {
  return (
    resource.uri.isMarkdown() ||
    resource.type === 'image' ||
    resource.type === 'attachment'
  );
}

export function isValidPosition(text: string, position: TextPosition): boolean {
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

export function hasDisallowedScheme(target: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//');
}

const INVALID_WINDOWS_FILENAME_CHARS = /[<>:"\\|?*\x00-\x1f]/;
const RESERVED_WINDOWS_NAMES =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function isValidMissingNoteTarget(
  target: string,
  defaultExtension = '.md'
): boolean {
  if (!target || target.includes('\\') || hasDisallowedScheme(target)) {
    return false;
  }
  const trimmed = target.startsWith('./')
    ? target.slice(2)
    : target.startsWith('/')
    ? target.slice(1)
    : target;
  if (!trimmed || trimmed.endsWith('/')) {
    return false;
  }
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      segment.startsWith('.') ||
      segment.endsWith('.') ||
      segment.endsWith(' ') ||
      INVALID_WINDOWS_FILENAME_CHARS.test(segment) ||
      RESERVED_WINDOWS_NAMES.test(segment)
    ) {
      return false;
    }
  }
  const lastSegment = segments[segments.length - 1];
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex >= 0) {
    const ext = lastSegment.slice(dotIndex).toLowerCase();
    const expectedExt = (defaultExtension || '.md').toLowerCase();
    if (ext !== expectedExt && ext !== '.md') {
      return false;
    }
  }
  return true;
}

export function escapesWorkspace(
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
export function findSelfMarkdownFragmentLink(
  text: string,
  position: TextPosition
): { section: string; blockId: string; range: TextRange } | undefined {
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
      range: {
        start: { line: position.line, character: start },
        end: { line: position.line, character: end },
      },
    };
  }
  return undefined;
}

export function toTextRange(range: Range): TextRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

export type FragmentResolution =
  | { status: 'found'; range: TextRange }
  | { status: 'missing' }
  | { status: 'ambiguous' };

export function resolveSectionRange(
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

export function resolveBlockRange(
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

function uriKey(uri: URI): string {
  const plain = uri.asPlain();
  const path =
    plain.path.length >= 3 && plain.path[2] === ':'
      ? plain.path.toLowerCase()
      : plain.path;
  return `${plain.scheme}://${plain.authority}${path}`;
}

export function deduplicateResources(
  resources: readonly Resource[]
): Resource[] {
  const seen = new Set<string>();
  const unique: Resource[] = [];
  for (const resource of resources) {
    const key = uriKey(resource.uri);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(resource);
    }
  }
  return unique;
}

export function createLinkNavigator({
  workspace,
  parser,
  openUri,
  getOpenDocumentText,
  exists,
  onAmbiguousLink,
  onMissingLink,
}: LinkNavigatorDependencies) {
  async function resolveFragmentForTarget(
    targetResource: Resource,
    options: {
      hasTarget: boolean;
      section: string;
      blockId: string;
      linkType: 'wikilink' | 'link';
    },
    canProceed?: () => boolean
  ): Promise<
    | { ok: true; range?: TextRange }
    | { ok: false; status: 'ambiguous' | 'stale' | 'error' }
  > {
    let parsedTarget = targetResource;
    if (options.hasTarget && getOpenDocumentText) {
      try {
        const openText = await getOpenDocumentText(
          targetResource.uri.asPlain()
        );
        if (canProceed && !canProceed()) {
          return { ok: false, status: 'stale' };
        }
        if (typeof openText === 'string') {
          parsedTarget = parser.parse(targetResource.uri.asPlain(), openText);
        }
      } catch {
        return { ok: false, status: 'error' };
      }
    }

    const resolution = options.blockId
      ? resolveBlockRange(parsedTarget, options.blockId)
      : resolveSectionRange(
          parsedTarget,
          options.section,
          options.linkType === 'link'
        );
    if (resolution.status === 'ambiguous') {
      return { ok: false, status: 'ambiguous' };
    }
    return {
      ok: true,
      range: resolution.status === 'found' ? resolution.range : undefined,
    };
  }

  return async function openLink(
    sourceUri: URI,
    text: string,
    position: TextPosition,
    onAmbiguous?: (context: AmbiguousLinkContext) => void,
    onMissing?: (context: MissingLinkContext) => void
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
        const byIdentifier = deduplicateResources(
          workspace.listByIdentifier(target)
        );
        const rawCandidates = byIdentifier.length
          ? byIdentifier
          : deduplicateResources(workspace.listByDirectoryIdentifier(target));
        if (rawCandidates.length > 1) {
          const permittedCandidates = rawCandidates.filter(
            resource =>
              isSupportedTarget(resource) &&
              isPermittedUri(resource.uri, workspace)
          );
          if (permittedCandidates.length > 1) {
            const notify = onAmbiguous ?? onAmbiguousLink;
            if (notify) {
              const allowedKeys = new Set(
                permittedCandidates.map(resource => uriKey(resource.uri))
              );
              const linkRange = toTextRange(link!.range);
              notify({
                sourceUri: sourceUri.asPlain(),
                linkRange,
                rawTarget: target,
                fragment: { section, blockId },
                candidates: permittedCandidates,
                openCandidate: async (selectedUri, canProceed) => {
                  if (canProceed && !canProceed()) {
                    return 'stale';
                  }
                  const plainSelected = selectedUri.asPlain();
                  const selectedKey = uriKey(plainSelected);
                  if (!allowedKeys.has(selectedKey)) {
                    return 'unsupported';
                  }
                  const current = workspace.find(plainSelected);
                  if (
                    !current ||
                    !current.uri.asPlain().isEqual(plainSelected)
                  ) {
                    return 'missing';
                  }
                  if (
                    !isSupportedTarget(current) ||
                    !isPermittedUri(current.uri, workspace)
                  ) {
                    return 'unsupported';
                  }
                  if (exists) {
                    let filePresent = false;
                    try {
                      filePresent = await exists(current.uri.asPlain());
                    } catch {
                      return 'error';
                    }
                    if (!filePresent) {
                      return 'missing';
                    }
                  }
                  if (canProceed && !canProceed()) {
                    return 'stale';
                  }

                  let candidateRange: TextRange | undefined;
                  if (hasFragment && current.uri.isMarkdown()) {
                    const fragmentResult = await resolveFragmentForTarget(
                      current,
                      { hasTarget: true, section, blockId, linkType },
                      canProceed
                    );
                    if (!fragmentResult.ok) {
                      return fragmentResult.status;
                    }
                    candidateRange = fragmentResult.range;
                  }

                  if (canProceed && !canProceed()) {
                    return 'stale';
                  }
                  const latest = workspace.find(plainSelected);
                  if (!latest || !latest.uri.asPlain().isEqual(plainSelected)) {
                    return 'missing';
                  }
                  if (
                    !isSupportedTarget(latest) ||
                    !isPermittedUri(latest.uri, workspace)
                  ) {
                    return 'unsupported';
                  }
                  try {
                    await openUri(latest.uri.asPlain(), candidateRange);
                    return 'opened';
                  } catch {
                    return 'error';
                  }
                },
              });
            }
            return 'ambiguous';
          }
          // Raw Foam lookup was ambiguous; never silently auto-open a remaining candidate.
          return permittedCandidates.length === 1 ? 'ambiguous' : 'unsupported';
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

      const notifyMissing = () => {
        if (
          link &&
          !(link.type === 'link' && ResourceLink.isUnresolvedReference(link)) &&
          isValidMissingNoteTarget(target, workspace.defaultExtension)
        ) {
          (onMissing ?? onMissingLink)?.({
            sourceUri: sourceUri.asPlain(),
            link,
            linkRange: toTextRange(link.range),
            rawTarget: target,
            linkType,
            fragment: { section, blockId },
          });
        }
      };

      if (targetUri.isPlaceholder()) {
        notifyMissing();
        return 'missing';
      }

      const found = workspace.find(targetUri);
      if (!found) {
        notifyMissing();
        return 'missing';
      }
      if (!isSupportedTarget(found) || !isPermittedUri(found.uri, workspace)) {
        return 'unsupported';
      }
      if (!found.uri.isMarkdown() && exists) {
        let filePresent = false;
        try {
          filePresent = await exists(found.uri.asPlain());
        } catch {
          return 'error';
        }
        if (!filePresent) {
          return 'missing';
        }
      }
      targetResource = found;
    }

    let revealRange: TextRange | undefined;
    if (hasFragment && targetResource.uri.isMarkdown()) {
      const fragmentResult = await resolveFragmentForTarget(targetResource, {
        hasTarget: Boolean(target),
        section,
        blockId,
        linkType,
      });
      if (!fragmentResult.ok) {
        return fragmentResult.status;
      }
      revealRange = fragmentResult.range;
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
