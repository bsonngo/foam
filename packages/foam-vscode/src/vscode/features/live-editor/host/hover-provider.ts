import {
  FoamWorkspace,
  MarkdownLink,
  Range,
  stripFrontMatter,
  toSlug,
} from '@foam/core';
import type { Resource, ResourceParser, URI } from '@foam/core';
import {
  MAX_EMBED_CONTENT_BYTES,
  MAX_HOVER_CANDIDATES,
  MAX_HOVER_CANDIDATE_LENGTH,
  MAX_HOVER_CONTENT_BYTES,
  MAX_HOVER_LINES,
  MAX_HOVER_PAYLOAD_BYTES,
  MAX_HOVER_SUBTITLE_LENGTH,
  MAX_HOVER_TITLE_LENGTH,
} from '../shared/protocol';
import type {
  HoverProvideResult,
  TextPosition,
  TextRange,
} from '../shared/protocol';
import {
  deduplicateResources,
  escapesWorkspace,
  findSelfMarkdownFragmentLink,
  hasDisallowedScheme,
  isPermittedUri,
  isSupportedTarget,
  isValidPosition,
  resolveBlockRange,
  resolveSectionRange,
  toTextRange,
} from './link-navigator';
import type {
  BoundedMarkdownRead,
  NoteEmbedOpenDocument,
} from './note-embed-resolver';

export interface HoverProviderDependencies {
  workspace: FoamWorkspace;
  parser: ResourceParser;
  isHoverEnabled: () => boolean;
  readMarkdown(uri: URI, maxBytes: number): Promise<BoundedMarkdownRead>;
  getOpenDocument(uri: URI): NoteEmbedOpenDocument | undefined;
  isCanonicalPathPermitted?(uri: URI): Promise<boolean>;
  exists?(uri: URI): boolean | Promise<boolean>;
  maxReadBytes?: number;
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n|\r/g, '\n');
}

function utf8ByteLength(text: string): number {
  let size = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return size;
}

function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const chBytes =
      code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + chBytes > maxBytes) {
      break;
    }
    bytes += chBytes;
    units += ch.length;
  }
  return text.slice(0, units);
}

function clampString(value: string, maxLength: number): string {
  const clean = value.replace(/\r\n|\r|\n/g, ' ').trim();
  return clean.length > maxLength
    ? `${clean.slice(0, Math.max(1, maxLength - 1))}…`
    : clean;
}

function toWorkspaceRelativePath(
  uri: URI,
  roots: readonly URI[]
): string | undefined {
  const plain = uri.asPlain();
  for (const root of roots) {
    if (plain.scheme !== root.scheme || plain.authority !== root.authority) {
      continue;
    }
    const rootPath = root.path.replace(/\/$/, '') || '/';
    const compare =
      plain.path.length >= 3 && plain.path[2] === ':'
        ? (v: string) => v.toLowerCase()
        : (v: string) => v;
    const normRoot = compare(rootPath);
    const normPath = compare(plain.path);
    const prefix = normRoot === '/' ? '/' : `${normRoot}/`;
    if (normPath.startsWith(prefix)) {
      const rel = plain.path.slice(prefix.length);
      if (rel) {
        return rel;
      }
    }
  }
  return undefined;
}

function findMatchedSectionLabel(
  resource: Resource,
  rawSection: string,
  allowPercentDecode: boolean
): string | undefined {
  const candidates = [rawSection];
  if (allowPercentDecode) {
    try {
      const decoded = decodeURIComponent(rawSection);
      if (decoded && decoded !== rawSection) {
        candidates.push(decoded);
      }
    } catch {
      // Ignore malformed percent-encoding.
    }
  }
  for (const reference of candidates) {
    const exact = resource.sections.filter(s => s.label === reference);
    if (exact.length === 1) return exact[0].label;
  }
  for (const reference of candidates) {
    const slug = resource.sections.filter(s => toSlug(s.label) === reference);
    if (slug.length === 1) return slug[0].label;
  }
  return undefined;
}

function boundPreviewContent(rawContent: string): {
  content: string;
  truncated: boolean;
  extraLines?: number;
} {
  const normalized = normalizeLf(rawContent).trimEnd();
  if (!normalized) {
    return { content: '', truncated: false };
  }
  const allLines = normalized.split('\n');
  let truncated = false;
  let extraLines: number | undefined;
  let sliced = normalized;
  if (allLines.length > MAX_HOVER_LINES) {
    truncated = true;
    extraLines = allLines.length - MAX_HOVER_LINES;
    sliced = allLines.slice(0, MAX_HOVER_LINES).join('\n');
  }
  if (utf8ByteLength(sliced) > MAX_HOVER_CONTENT_BYTES) {
    truncated = true;
    sliced = truncateUtf8(sliced, MAX_HOVER_CONTENT_BYTES);
  }
  return extraLines === undefined
    ? { content: sliced, truncated }
    : { content: sliced, truncated, extraLines };
}

function fitPayloadBudget(
  result: Extract<
    HoverProvideResult,
    { status: 'ok'; kind: 'note' | 'section' | 'block' }
  >
): HoverProvideResult {
  if (utf8ByteLength(JSON.stringify(result)) <= MAX_HOVER_PAYLOAD_BYTES) {
    return result;
  }
  const overhead = utf8ByteLength(JSON.stringify({ ...result, content: '' }));
  const available = Math.max(0, MAX_HOVER_PAYLOAD_BYTES - overhead - 64);
  let trimmed = truncateUtf8(result.content, Math.floor(available / 2));
  while (
    trimmed.length > 0 &&
    utf8ByteLength(JSON.stringify({ ...result, content: trimmed })) >
      MAX_HOVER_PAYLOAD_BYTES
  ) {
    trimmed = trimmed.slice(0, Math.floor(trimmed.length * 0.8));
  }
  return { ...result, content: trimmed, truncated: true };
}

export function createHoverProvider({
  workspace,
  parser,
  isHoverEnabled,
  readMarkdown,
  getOpenDocument,
  isCanonicalPathPermitted,
  exists,
  maxReadBytes = MAX_EMBED_CONTENT_BYTES,
}: HoverProviderDependencies) {
  return async function provideHover(
    sourceUri: URI,
    text: string,
    position: TextPosition
  ): Promise<HoverProvideResult> {
    if (!isHoverEnabled()) {
      return { status: 'none' };
    }
    if (
      !sourceUri.isMarkdown() ||
      !isPermittedUri(sourceUri, workspace) ||
      !isValidPosition(text, position)
    ) {
      return { status: 'none' };
    }

    const source = parser.parse(sourceUri, text);
    const link = source.links.find(candidate =>
      Range.containsPosition(candidate.range, position)
    );

    let linkType: 'wikilink' | 'link';
    let target: string;
    let section: string;
    let blockId: string;
    let linkRange: TextRange;

    if (!link) {
      const selfFragment = findSelfMarkdownFragmentLink(text, position);
      if (!selfFragment) {
        return { status: 'none' };
      }
      linkType = 'link';
      target = '';
      section = selfFragment.section;
      blockId = selfFragment.blockId;
      linkRange = selfFragment.range;
    } else {
      if (link.isEmbed || (link.type !== 'wikilink' && link.type !== 'link')) {
        return { status: 'none' };
      }
      let analyzed: ReturnType<typeof MarkdownLink.analyzeLink>;
      try {
        analyzed = MarkdownLink.analyzeLink(link);
      } catch {
        return { status: 'none' };
      }
      linkType = link.type;
      target = analyzed.target;
      section = analyzed.section;
      blockId = analyzed.blockId;
      linkRange = toTextRange(link.range);
    }

    const hasFragment = Boolean(section || blockId);
    if (!target && !hasFragment) {
      return { status: 'none' };
    }
    if (target && hasDisallowedScheme(target)) {
      return { status: 'none' };
    }

    let targetResource: Resource;
    let isSelfTarget = false;

    if (!target) {
      isSelfTarget = true;
      targetResource = source;
    } else {
      if (linkType === 'wikilink' && FoamWorkspace.isIdentifier(target)) {
        if (target.split('/').includes('..')) {
          return { status: 'none' };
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
          if (permittedCandidates.length === 0) {
            return { status: 'none' };
          }
          const candidates = permittedCandidates
            .slice(0, MAX_HOVER_CANDIDATES)
            .map(resource =>
              clampString(
                toWorkspaceRelativePath(resource.uri, workspace.roots) ??
                  resource.uri.getBasename(),
                MAX_HOVER_CANDIDATE_LENGTH
              )
            );
          return {
            status: 'ok',
            kind: 'ambiguous',
            range: linkRange,
            title: clampString(target, MAX_HOVER_TITLE_LENGTH),
            candidates,
            totalCandidates: permittedCandidates.length,
          };
        }
      } else if (escapesWorkspace(target, sourceUri, workspace)) {
        return { status: 'none' };
      }

      let targetUri: URI;
      try {
        targetUri = workspace.resolveLink(source, link!);
      } catch {
        return { status: 'none' };
      }

      if (targetUri.isPlaceholder()) {
        return {
          status: 'ok',
          kind: 'missing',
          range: linkRange,
          title: clampString(target, MAX_HOVER_TITLE_LENGTH),
          reason: 'note',
        };
      }

      const found = workspace.find(targetUri);
      if (!found) {
        return {
          status: 'ok',
          kind: 'missing',
          range: linkRange,
          title: clampString(target, MAX_HOVER_TITLE_LENGTH),
          reason: 'note',
        };
      }
      if (!isSupportedTarget(found) || !isPermittedUri(found.uri, workspace)) {
        return { status: 'none' };
      }
      if (!found.uri.isMarkdown() && exists) {
        let filePresent = false;
        try {
          filePresent = await exists(found.uri.asPlain());
        } catch {
          return { status: 'error' };
        }
        if (!filePresent) {
          return {
            status: 'ok',
            kind: 'missing',
            range: linkRange,
            title: clampString(target, MAX_HOVER_TITLE_LENGTH),
            reason: 'note',
          };
        }
      }
      targetResource = found;
    }

    const plainTargetUri = targetResource.uri.asPlain();
    if (isCanonicalPathPermitted) {
      const canonicalAllowed = await isCanonicalPathPermitted(plainTargetUri);
      if (!canonicalAllowed) {
        return { status: 'none' };
      }
    }

    const relPath = toWorkspaceRelativePath(plainTargetUri, workspace.roots);
    const subtitle = relPath
      ? clampString(relPath, MAX_HOVER_SUBTITLE_LENGTH)
      : undefined;

    if (!plainTargetUri.isMarkdown()) {
      const label = targetResource.type === 'image' ? 'Image' : 'Attachment';
      const displayPath = relPath ?? plainTargetUri.getBasename();
      return {
        status: 'ok',
        kind: 'media',
        range: linkRange,
        title: clampString(
          plainTargetUri.getBasename(),
          MAX_HOVER_TITLE_LENGTH
        ),
        subtitle: clampString(
          `${label} • ${displayPath}`,
          MAX_HOVER_SUBTITLE_LENGTH
        ),
      };
    }

    let targetText: string;
    let parsedTarget: Resource;

    if (isSelfTarget) {
      if (utf8ByteLength(text) > maxReadBytes) {
        return {
          status: 'ok',
          kind: blockId ? 'block' : 'section',
          range: linkRange,
          title: clampString(
            targetResource.title || plainTargetUri.getName(),
            MAX_HOVER_TITLE_LENGTH
          ),
          ...(subtitle ? { subtitle } : {}),
          content: '',
          truncated: true,
        };
      }
      targetText = text;
      parsedTarget = source;
    } else {
      const openDoc = getOpenDocument(plainTargetUri);
      if (
        openDoc?.uri.asPlain().isEqual(plainTargetUri) &&
        openDoc.isWithinLimit?.(maxReadBytes) === false
      ) {
        return {
          status: 'ok',
          kind: blockId ? 'block' : section ? 'section' : 'note',
          range: linkRange,
          title: clampString(
            targetResource.title || plainTargetUri.getName(),
            MAX_HOVER_TITLE_LENGTH
          ),
          ...(subtitle ? { subtitle } : {}),
          content: '',
          truncated: true,
        };
      }
      const loaded = openDoc?.uri.asPlain().isEqual(plainTargetUri)
        ? openDoc.getText()
        : await readMarkdown(plainTargetUri, maxReadBytes);
      if (loaded === null || loaded === undefined) {
        return {
          status: 'ok',
          kind: 'missing',
          range: linkRange,
          title: clampString(
            target || plainTargetUri.getName(),
            MAX_HOVER_TITLE_LENGTH
          ),
          reason: 'note',
        };
      }
      if (typeof loaded !== 'string' || utf8ByteLength(loaded) > maxReadBytes) {
        return {
          status: 'ok',
          kind: blockId ? 'block' : section ? 'section' : 'note',
          range: linkRange,
          title: clampString(
            targetResource.title || plainTargetUri.getName(),
            MAX_HOVER_TITLE_LENGTH
          ),
          ...(subtitle ? { subtitle } : {}),
          content: '',
          truncated: true,
        };
      }
      targetText = loaded;
      parsedTarget = parser.parse(plainTargetUri, targetText);
    }

    const noteTitle = parsedTarget.title || plainTargetUri.getName();
    const normalizedText = normalizeLf(targetText);
    const lines = normalizedText.split('\n');

    if (hasFragment) {
      if (blockId) {
        const blockRes = resolveBlockRange(parsedTarget, blockId);
        if (blockRes.status === 'ambiguous') {
          return {
            status: 'ok',
            kind: 'ambiguous',
            range: linkRange,
            title: clampString(
              `${target ? `${target}#` : '#'}^${blockId}`,
              MAX_HOVER_TITLE_LENGTH
            ),
            candidates: [],
            totalCandidates: 2,
          };
        }
        if (blockRes.status === 'missing') {
          return {
            status: 'ok',
            kind: 'missing',
            range: linkRange,
            title: clampString(
              `${target ? `${target}#` : '#'}^${blockId}`,
              MAX_HOVER_TITLE_LENGTH
            ),
            reason: 'fragment',
          };
        }

        const block = parsedTarget.blocks.find(b => b.id === blockId)!;
        let rawSlice: string;
        if (block.type === 'heading') {
          const headingLine = lines[block.range.start.line] ?? '';
          const label = headingLine
            .replace(/^#+\s*/, '')
            .replace(/\s\^[a-zA-Z0-9-]+$/, '');
          const secRes = resolveSectionRange(parsedTarget, label, false);
          if (secRes.status === 'ambiguous') {
            return {
              status: 'ok',
              kind: 'ambiguous',
              range: linkRange,
              title: clampString(
                `${target ? `${target}#` : '#'}^${blockId}`,
                MAX_HOVER_TITLE_LENGTH
              ),
              candidates: [],
              totalCandidates: 2,
            };
          }
          rawSlice =
            secRes.status === 'found'
              ? lines
                  .slice(secRes.range.start.line, secRes.range.end.line)
                  .join('\n')
              : headingLine;
        } else {
          rawSlice = lines
            .slice(blockRes.range.start.line, blockRes.range.end.line + 1)
            .join('\n');
        }
        const cleaned = rawSlice.replace(/\s\^[a-zA-Z0-9-]+$/gm, '');
        const bounded = boundPreviewContent(cleaned);
        return fitPayloadBudget({
          status: 'ok',
          kind: 'block',
          range: linkRange,
          title: clampString(
            `${noteTitle} › ^${blockId}`,
            MAX_HOVER_TITLE_LENGTH
          ),
          ...(subtitle ? { subtitle } : {}),
          ...bounded,
        });
      }

      const allowDecode = linkType === 'link';
      const secRes = resolveSectionRange(parsedTarget, section, allowDecode);
      if (secRes.status === 'ambiguous') {
        return {
          status: 'ok',
          kind: 'ambiguous',
          range: linkRange,
          title: clampString(
            `${target ? `${target}#` : '#'}${section}`,
            MAX_HOVER_TITLE_LENGTH
          ),
          candidates: [],
          totalCandidates: 2,
        };
      }
      if (secRes.status === 'missing') {
        return {
          status: 'ok',
          kind: 'missing',
          range: linkRange,
          title: clampString(
            `${target ? `${target}#` : '#'}${section}`,
            MAX_HOVER_TITLE_LENGTH
          ),
          reason: 'fragment',
        };
      }
      const matchedLabel =
        findMatchedSectionLabel(parsedTarget, section, allowDecode) ?? section;
      const rawSlice = lines
        .slice(secRes.range.start.line, secRes.range.end.line)
        .join('\n');
      const bounded = boundPreviewContent(rawSlice);
      return fitPayloadBudget({
        status: 'ok',
        kind: 'section',
        range: linkRange,
        title: clampString(
          `${noteTitle} › ${matchedLabel}`,
          MAX_HOVER_TITLE_LENGTH
        ),
        ...(subtitle ? { subtitle } : {}),
        ...bounded,
      });
    }

    const bodyWithoutFrontmatter = stripFrontMatter(normalizedText);
    const bounded = boundPreviewContent(bodyWithoutFrontmatter);
    return fitPayloadBudget({
      status: 'ok',
      kind: 'note',
      range: linkRange,
      title: clampString(noteTitle, MAX_HOVER_TITLE_LENGTH),
      ...(subtitle ? { subtitle } : {}),
      ...bounded,
    });
  };
}
