import {
  completionAt,
  extractHashtags,
  foldForMatching,
  FoamWorkspace,
  getRootUriFor,
  isSubsequence,
  MarkdownLink,
  Range,
  toSlug,
  uriToWorkspacePath,
  withFoldedForm,
} from '@foam/core';
import type {
  CompletionContext,
  FoamGraph,
  FoamTags,
  Resource,
  ResourceParser,
  URI,
} from '@foam/core';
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
  tags?: FoamTags;
  parser?: ResourceParser;
  getOpenDocumentText?(uri: URI): string | undefined;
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

function hasDisallowedScheme(target: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//');
}

function deduplicateResources(resources: readonly Resource[]): Resource[] {
  const seen = new Set<string>();
  const unique: Resource[] = [];
  for (const resource of resources) {
    const uri = resource.uri.asPlain();
    const path = /^[\/][A-Za-z]:/.test(uri.path)
      ? uri.path.toLowerCase()
      : uri.path;
    const key = uri.with({ path }).toString();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(resource);
    }
  }
  return unique;
}

function resolveSectionOrBlockTarget(
  target: string,
  sourceUri: URI,
  text: string,
  workspace: FoamWorkspace,
  directoryMode: WikilinkCompletionOptions['directoryMode'],
  parser?: ResourceParser,
  getOpenDocumentText?: (uri: URI) => string | undefined
): Resource | null {
  if (target === '') {
    return parser ? parser.parse(sourceUri, text) : workspace.find(sourceUri);
  }
  if (hasDisallowedScheme(target)) {
    return null;
  }

  let resolved: Resource | null = null;
  if (FoamWorkspace.isIdentifier(target)) {
    if (target.split('/').includes('..')) {
      return null;
    }
    const byIdentifier = workspace.listByIdentifier(target);
    const candidates = deduplicateResources(
      byIdentifier.length || directoryMode !== 'resolve'
        ? byIdentifier
        : workspace.listByDirectoryIdentifier(target)
    );
    if (candidates.length !== 1) {
      return null;
    }
    resolved = candidates[0];
  } else {
    resolved = workspace.find(target, sourceUri);
    if (
      target.startsWith('/') &&
      workspace.roots.length > 1 &&
      !workspace.roots.some(root => isWithinRoot(root.forPath(target), root))
    ) {
      // A workspace-relative absolute path can refer to more than one root.
      const candidates = deduplicateResources(
        workspace.roots.flatMap(root => {
          const uri = root.joinPath(target);
          const found =
            workspace.find(uri) ??
            workspace.find(root.joinPath(target + workspace.defaultExtension));
          return found ? [found] : [];
        })
      );
      resolved = candidates.length === 1 ? candidates[0] : null;
    }
  }
  if (
    !resolved ||
    !resolved.uri.isMarkdown() ||
    !isPermittedUri(resolved.uri, workspace)
  ) {
    return null;
  }

  const plain = resolved.uri.asPlain();
  const openText = getOpenDocumentText?.(plain);
  if (openText !== undefined && parser) {
    return parser.parse(plain, openText);
  }
  return resolved;
}

function completionEnd(
  text: string,
  offset: number,
  from: number,
  context: CompletionContext
): number {
  const suffix = text.slice(offset).split(/\r\n|\r|\n/, 1)[0];
  if (context.kind === 'tag') {
    // Use the same tag grammar for the suffix as for the typed prefix.
    const start = text[from] === '#' ? from + 1 : from;
    if (start > offset) return offset;
    const tag = extractHashtags(`#${text.slice(start, offset)}${suffix}`)[0];
    return tag?.offset === 0
      ? Math.max(offset, start + tag.label.length)
      : offset;
  }

  // A closed wikilink defines the token boundary even when the heading has
  // spaces. Preserve its alias (and its fragment when completing the note).
  const closed = /^(?:(?!\[\[|\]\])[^\n])*\]\]/.exec(suffix)?.[0];
  if (closed) {
    const content = closed.slice(0, -2);
    const delimiter = context.kind === 'link' ? /\\?\||#/ : /\\?\|/;
    const end = content.search(delimiter);
    return offset + (end < 0 ? content.length : end);
  }
  // For an unfinished link, avoid consuming unrelated text after whitespace.
  return offset + (/^[^\s\[\]|#]*/.exec(suffix)?.[0].length ?? 0);
}

function isSafeSection(label: string): boolean {
  // The first ]] closes a wikilink, and a new [[ starts another one.
  if (
    !isSafeText(label) ||
    label.startsWith('^') ||
    label.includes('[[') ||
    label.includes(']]') ||
    label.endsWith(']')
  ) {
    return false;
  }
  const rawText = `[[#${label}]]`;
  const link = MarkdownLink.analyzeLink({
    type: 'wikilink',
    rawText,
    range: Range.create(0, 0, 0, rawText.length),
    isEmbed: false,
  });
  return (
    link.target === '' &&
    link.section === label &&
    link.blockId === '' &&
    link.alias === ''
  );
}

export function createCompletionProvider({
  workspace,
  graph,
  tags,
  parser,
  getOpenDocumentText,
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
    if (!context) {
      return { status: 'none' };
    }

    const fromOffset =
      context.kind === 'link'
        ? context.start + 2
        : context.kind === 'tag'
        ? context.frontmatter
          ? context.start
          : context.start + 1
        : context.start + 2 + context.target.length + 1;

    const from = offsetToPosition(text, fromOffset);
    if (from.line !== position.line) {
      return { status: 'none' };
    }
    const to = offsetToPosition(
      text,
      completionEnd(text, offset, fromOffset, context)
    );

    const foldedQuery = foldForMatching(context.query.trim());
    const items: CompletionItemWire[] = [];
    const encoder = new TextEncoder();
    // Account for array brackets and commas conservatively within payload budget.
    let totalBytes = 2;
    let truncated = false;

    const pushWireItem = (wireItem: CompletionItemWire): boolean => {
      if (
        !isSafeText(wireItem.label) ||
        !isSafeText(wireItem.insertText) ||
        wireItem.insertText.includes(']]')
      ) {
        return true;
      }
      const itemBytes = encoder.encode(JSON.stringify(wireItem)).byteLength + 1;
      if (
        items.length >= MAX_COMPLETION_ITEMS ||
        totalBytes + itemBytes > MAX_COMPLETION_PAYLOAD_BYTES
      ) {
        truncated = true;
        return false;
      }
      totalBytes += itemBytes;
      items.push(wireItem);
      return true;
    };

    const matchesQuery = (
      label: string,
      insertText: string,
      filterText?: string
    ): boolean => {
      if (foldedQuery.length === 0) {
        return true;
      }
      return (
        isSubsequence(foldedQuery, foldForMatching(filterText ?? label)) ||
        isSubsequence(foldedQuery, foldForMatching(insertText))
      );
    };

    if (context.kind === 'section' || context.kind === 'block') {
      const target = resolveSectionOrBlockTarget(
        context.target,
        sourceUri,
        text,
        workspace,
        getOptions().directoryMode,
        parser,
        getOpenDocumentText
      );
      if (!target) {
        return { status: 'none' };
      }

      if (context.kind === 'section') {
        const labelCounts = new Map<string, number>();
        const slugCounts = new Map<string, number>();
        for (const section of target.sections) {
          labelCounts.set(
            section.label,
            (labelCounts.get(section.label) ?? 0) + 1
          );
          const slug = toSlug(section.label);
          slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1);
        }
        for (const section of target.sections) {
          if (
            !isSafeSection(section.label) ||
            (labelCounts.get(section.label) ?? 0) !== 1 ||
            (slugCounts.get(toSlug(section.label)) ?? 0) !== 1
          ) {
            continue;
          }
          const folded = withFoldedForm(section.label);
          const filterText = folded !== section.label ? folded : undefined;
          if (!matchesQuery(section.label, section.label, filterText)) {
            continue;
          }
          const ok = pushWireItem({
            label: section.label,
            insertText: section.label,
            kind: 'section',
            ...(filterText && isSafeText(filterText) ? { filterText } : {}),
          });
          if (!ok) break;
        }
      } else {
        const blockCounts = new Map<string, number>();
        for (const block of target.blocks) {
          blockCounts.set(block.id, (blockCounts.get(block.id) ?? 0) + 1);
        }
        for (const block of target.blocks) {
          if ((blockCounts.get(block.id) ?? 0) !== 1) {
            continue;
          }
          const label = `^${block.id}`;
          if (!matchesQuery(label, label)) {
            continue;
          }
          const ok = pushWireItem({
            label,
            insertText: label,
            kind: 'block',
            ...(isSafeText(block.type) ? { detail: block.type } : {}),
          });
          if (!ok) break;
        }
      }

      return { status: 'ok', from, to, items, truncated };
    }

    if (context.kind === 'tag') {
      if (!tags) {
        return { status: 'none' };
      }
      const tagNames = [...tags.tags.keys()].sort((a, b) => a.localeCompare(b));
      for (const tag of tagNames) {
        if (
          !tags.tags
            .get(tag)
            ?.some(location => isPermittedUri(location.uri, workspace))
        ) {
          continue;
        }
        const folded = withFoldedForm(tag);
        const filterText = folded !== tag ? folded : undefined;
        if (!matchesQuery(tag, tag, filterText)) {
          continue;
        }
        const ok = pushWireItem({
          label: tag,
          insertText: tag,
          kind: 'tag',
          ...(filterText && isSafeText(filterText) ? { filterText } : {}),
        });
        if (!ok) break;
      }
      return { status: 'ok', from, to, items, truncated };
    }

    const options = getOptions();
    const rawCandidates = createWikilinkCompletionCandidates(workspace, graph, {
      ...options,
      relativePath: uri => formatSafeRelativePath(uri, workspace),
    });

    for (const candidate of rawCandidates) {
      if (
        (candidate.kind === 'resource' || candidate.kind === 'alias') &&
        !isPermittedUri(candidate.uri, workspace)
      ) {
        continue;
      }

      if (
        !matchesQuery(
          candidate.label,
          candidate.insertText,
          candidate.filterText
        )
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

      if (!pushWireItem(wireItem)) {
        break;
      }
    }

    return {
      status: 'ok',
      from,
      to,
      items,
      truncated,
    };
  };
}
