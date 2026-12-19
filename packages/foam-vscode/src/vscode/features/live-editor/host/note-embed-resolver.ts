import {
  createMarkdownParser,
  FoamWorkspace,
  MarkdownLink,
  Resource,
  URI,
  toSlug,
} from '@foam/core';
import type { RenderContext, ResourceLink } from '@foam/core';
import { MAX_EMBED_CONTENT_BYTES } from '../shared/protocol';
import type { NoteEmbedRpcResult, NoteEmbedStatus } from '../shared/protocol';

export const NOTE_EMBED_MAX_CONTENT_BYTES = MAX_EMBED_CONTENT_BYTES;
export const NOTE_EMBED_MAX_DEPTH = 8;

export type { NoteEmbedReason, NoteEmbedStatus } from '../shared/protocol';

export interface NoteEmbedResult extends NoteEmbedRpcResult {
  /** Markdown source; this resolver does not produce renderable HTML. */
  content: string;
  /** Internal target identity; the RPC layer must not serialize this URI. */
  targetUri?: URI;
}

export interface NoteEmbedOpenDocument {
  uri: URI;
  getText(): string;
  isWithinLimit?(maxBytes: number): boolean;
}

export type BoundedMarkdownRead = string | null | { oversized: true };

export interface NoteEmbedResolverDependencies {
  workspace: FoamWorkspace;
  readMarkdown(uri: URI, maxBytes: number): Promise<BoundedMarkdownRead>;
  getOpenDocument(uri: URI): NoteEmbedOpenDocument | undefined;
  maxContentBytes?: number;
}

const markdownParser = createMarkdownParser();

function sameNote(a: URI, b: URI): boolean {
  return (
    a.scheme === b.scheme && a.authority === b.authority && a.path === b.path
  );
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

function escapedPath(
  target: string,
  source: URI,
  workspace: FoamWorkspace
): boolean {
  try {
    const candidate = target.startsWith('/')
      ? workspace.resolveUri(target, source)
      : source.getDirectory().joinPath(target);
    return !isPermittedUri(candidate, workspace);
  } catch {
    return true;
  }
}

function truncateUtf8(content: string, maxBytes: number): string {
  let byteLength = 0;
  let codeUnitLength = 0;
  for (const character of content) {
    const codePoint = character.codePointAt(0)!;
    const characterBytes =
      codePoint <= 0x7f
        ? 1
        : codePoint <= 0x7ff
        ? 2
        : codePoint <= 0xffff
        ? 3
        : 4;
    if (byteLength + characterBytes > maxBytes) {
      break;
    }
    byteLength += characterBytes;
    codeUnitLength += character.length;
  }
  return content.slice(0, codeUnitLength);
}

function byteLength(content: string): number {
  let size = 0;
  for (const character of content) {
    const codePoint = character.codePointAt(0)!;
    size +=
      codePoint <= 0x7f
        ? 1
        : codePoint <= 0x7ff
        ? 2
        : codePoint <= 0xffff
        ? 3
        : 4;
  }
  return size;
}

function sliceLines(content: string, start: number, end: number): string {
  return content.split('\n').slice(start, end).join('\n');
}

type SectionResult =
  | {
      status: 'found';
      range: { start: { line: number }; end: { line: number } };
    }
  | { status: 'missing' }
  | { status: 'ambiguous' };

type FragmentResult =
  | { status: 'found'; content: string }
  | { status: 'missing' }
  | { status: 'ambiguous' };

function sectionResult(resource: Resource, reference: string): SectionResult {
  const exactMatches = resource.sections.filter(
    section => section.label === reference
  );
  if (exactMatches.length > 1) {
    return { status: 'ambiguous' };
  }
  if (exactMatches.length === 0) {
    const slugMatches = resource.sections.filter(
      section => toSlug(section.label) === reference
    );
    if (slugMatches.length > 1) {
      return { status: 'ambiguous' };
    }
    if (slugMatches.length === 0) {
      return { status: 'missing' };
    }
  }

  const section = Resource.findSection(resource, reference);
  if (!section) {
    return { status: 'missing' };
  }
  return { status: 'found', range: section.range };
}

function resolveFragment(
  resource: Resource,
  text: string,
  section: string,
  blockId: string
): FragmentResult {
  const rows = text.split('\n');
  if (blockId) {
    const matches = resource.blocks.filter(block => block.id === blockId);
    if (matches.length > 1) {
      return { status: 'ambiguous' };
    }
    const block = Resource.findBlock(resource, blockId);
    if (!block) {
      return { status: 'missing' };
    }
    if (block.type === 'heading') {
      const heading = rows[block.range.start.line];
      const label = heading
        .replace(/^#+\s*/, '')
        .replace(/\s\^[a-zA-Z0-9-]+$/, '');
      const sectionLookup = sectionResult(resource, label);
      if (sectionLookup.status === 'ambiguous') {
        return sectionLookup;
      }
      if (sectionLookup.status === 'found') {
        return {
          status: 'found',
          content: sliceLines(
            text,
            sectionLookup.range.start.line,
            sectionLookup.range.end.line
          ).replace(/\s\^[a-zA-Z0-9-]+$/gm, ''),
        };
      }
      return {
        status: 'found',
        content: heading.replace(/\s\^[a-zA-Z0-9-]+$/, ''),
      };
    }
    return {
      status: 'found',
      content: sliceLines(
        text,
        block.range.start.line,
        block.range.end.line + 1
      ).replace(/\s\^[a-zA-Z0-9-]+$/gm, ''),
    };
  }

  const found = sectionResult(resource, section);
  if (found.status !== 'found') {
    return found;
  }
  return {
    status: 'found',
    content: sliceLines(text, found.range.start.line, found.range.end.line),
  };
}

export function createNoteEmbedResolver({
  workspace,
  readMarkdown,
  getOpenDocument,
  maxContentBytes = NOTE_EMBED_MAX_CONTENT_BYTES,
}: NoteEmbedResolverDependencies) {
  const emptyResult = (
    status: NoteEmbedStatus,
    reason?: NoteEmbedResult['reason'],
    targetUri?: URI,
    displayTitle?: string
  ): NoteEmbedResult => ({
    status,
    content: '',
    reason,
    targetUri,
    displayTitle,
  });

  function findTarget(
    target: string,
    source: Resource
  ):
    | { status: 'found'; resource: Resource }
    | {
        status: 'missing' | 'ambiguous' | 'unsafe';
        reason?: NoteEmbedResult['reason'];
      } {
    if (!target) {
      return {
        status: 'found',
        resource: workspace.find(source.uri) ?? source,
      };
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//')) {
      return { status: 'unsafe', reason: 'scheme' };
    }

    if (FoamWorkspace.isIdentifier(target)) {
      if (target.split('/').includes('..')) {
        return { status: 'unsafe', reason: 'path' };
      }
      const resources = workspace
        .listByIdentifier(target)
        .filter(resource => resource.uri.isMarkdown());
      const candidates = resources.length
        ? resources
        : workspace
            .listByDirectoryIdentifier(target)
            .filter(resource => resource.uri.isMarkdown());
      if (candidates.length > 1) {
        return { status: 'ambiguous', reason: 'note' };
      }
      if (candidates.length === 1) {
        if (!isPermittedUri(candidates[0].uri, workspace)) {
          return { status: 'unsafe', reason: 'path' };
        }
        return { status: 'found', resource: candidates[0] };
      }
      return { status: 'missing', reason: 'note' };
    }

    const resource = workspace.find(target, source.uri);
    if (resource) {
      if (!isPermittedUri(resource.uri, workspace)) {
        return { status: 'unsafe', reason: 'path' };
      }
      if (!resource.uri.isMarkdown()) {
        return { status: 'missing', reason: 'note' };
      }
      return { status: 'found', resource };
    }
    if (escapedPath(target, source.uri, workspace)) {
      return { status: 'unsafe', reason: 'path' };
    }
    return { status: 'missing', reason: 'note' };
  }

  return async function resolveNoteEmbed(
    source: Resource,
    link: ResourceLink,
    context?: RenderContext
  ): Promise<NoteEmbedResult> {
    if (link.type !== 'wikilink' || !link.rawText.startsWith('![[')) {
      return emptyResult('unsafe');
    }

    let analyzed: ReturnType<typeof MarkdownLink.analyzeLink>;
    try {
      analyzed = MarkdownLink.analyzeLink(link);
    } catch {
      return emptyResult('unsafe');
    }

    if (!isPermittedUri(source.uri, workspace)) {
      return emptyResult('unsafe', 'path');
    }

    const foundTarget = findTarget(analyzed.target, source);
    if (foundTarget.status !== 'found') {
      return emptyResult(foundTarget.status, foundTarget.reason);
    }

    const resource = foundTarget.resource;
    const fragment = analyzed.blockId
      ? `^${analyzed.blockId}`
      : analyzed.section;
    const targetUri = resource.uri.with({ fragment });
    const displayTitle = analyzed.alias || resource.uri.getName();
    const isSelf = sameNote(source.uri, resource.uri);

    if (isSelf && !fragment) {
      return emptyResult('cycle', undefined, targetUri, displayTitle);
    }
    const ancestors = context?.current() ?? [];
    const targetAncestors = ancestors.filter(ancestor =>
      sameNote(ancestor, resource.uri)
    );
    const firstSelfFragment =
      isSelf &&
      !!fragment &&
      targetAncestors.length <= 1 &&
      targetAncestors.every(ancestor => ancestor.isEqual(source.uri));
    if (targetAncestors.length > 0 && !firstSelfFragment) {
      return emptyResult('cycle', undefined, targetUri, displayTitle);
    }
    const depth = Math.max(1, ancestors.length);
    if (depth >= NOTE_EMBED_MAX_DEPTH) {
      return emptyResult('depth', undefined, targetUri, displayTitle);
    }

    if (!Number.isInteger(maxContentBytes) || maxContentBytes < 1) {
      return emptyResult('error', 'read', targetUri, displayTitle);
    }

    try {
      const openDocument = getOpenDocument(resource.uri);
      if (
        openDocument?.uri.isEqual(resource.uri) &&
        openDocument.isWithinLimit?.(maxContentBytes) === false
      ) {
        return emptyResult('truncated', undefined, targetUri, displayTitle);
      }
      const text = openDocument?.uri.isEqual(resource.uri)
        ? openDocument.getText()
        : await readMarkdown(resource.uri, maxContentBytes);
      if (text === null || text === undefined) {
        return emptyResult('missing', 'note', targetUri, displayTitle);
      }
      if (typeof text !== 'string') {
        return emptyResult('truncated', undefined, targetUri, displayTitle);
      }
      if (byteLength(text) > maxContentBytes) {
        return {
          status: 'truncated',
          content: truncateUtf8(text, maxContentBytes),
          targetUri,
          displayTitle,
        };
      }
      let content = text;
      if (fragment) {
        const parsed = markdownParser.parse(resource.uri, text);
        const selected = resolveFragment(
          parsed,
          text,
          analyzed.section,
          analyzed.blockId
        );
        if (selected.status === 'ambiguous') {
          return emptyResult('ambiguous', 'fragment', targetUri, displayTitle);
        }
        if (selected.status === 'missing') {
          return emptyResult('missing', 'fragment', targetUri, displayTitle);
        }
        content = selected.content;
      }

      if (byteLength(content) > maxContentBytes) {
        return {
          status: 'truncated',
          content: truncateUtf8(content, maxContentBytes),
          targetUri,
          displayTitle,
        };
      }
      return { status: 'ok', content, targetUri, displayTitle };
    } catch {
      return emptyResult('error', 'read', targetUri, displayTitle);
    }
  };
}
