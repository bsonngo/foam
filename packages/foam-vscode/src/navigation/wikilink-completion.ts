import type { FoamGraph, FoamWorkspace, Resource, URI } from '@foam/core';
import { withFoldedForm } from '@foam/core';

export interface WikilinkCompletionOptions {
  labelStyle: 'path' | 'title' | 'identifier';
  useAlias: 'never' | 'whenPathDiffersFromTitle';
  linkFormat: 'wikilink' | 'link';
  directoryMode: 'resolve' | 'disabled';
  relativePath(uri: URI): string;
}

export type WikilinkCompletionCandidate =
  | {
      kind: 'resource';
      label: string;
      detail: string;
      sortText: string;
      filterText?: string;
      insertText: string;
      uri: URI;
      isDocument: boolean;
      usesAlias: boolean;
    }
  | {
      kind: 'alias';
      label: string;
      detail: string;
      filterText?: string;
      insertText: string;
      uri: URI;
    }
  | {
      kind: 'placeholder';
      label: string;
      filterText?: string;
      insertText: string;
    };

const normalize = (text: string) => text.toLocaleLowerCase().trim();

export function wikilinkRequiresAlias(
  resource: Resource,
  defaultExtension: string
): boolean {
  // Compare filename (without extension) to title
  const nameWithoutExt = resource.uri.getName();
  const titleWithoutExt = resource.title.endsWith(defaultExtension)
    ? resource.title.slice(0, -defaultExtension.length)
    : resource.title;
  return normalize(nameWithoutExt) !== normalize(titleWithoutExt);
}

/**
 * Generates pure wikilink completion candidates (resources, aliases, placeholders)
 * shared by both the Markdown TextEditor CompletionItemProvider and the Live Preview Host.
 */
export function createWikilinkCompletionCandidates(
  ws: FoamWorkspace,
  graph: FoamGraph,
  options: WikilinkCompletionOptions
): WikilinkCompletionCandidate[] {
  const resources: WikilinkCompletionCandidate[] = ws.list().map(resource => {
    const isDocument = ['attachment', 'image'].indexOf(resource.type) === -1;

    // For index files (index.md, README.md), prefer the directory name as the completion
    // identifier (e.g. [[bar]] instead of [[bar/index]]), unless a regular file already
    // claims that name (e.g. bar.md exists), in which case fall back to the file identifier.
    const directoryIdentifier =
      isDocument && options.directoryMode === 'resolve'
        ? ws.getDirectoryIdentifier(resource.uri)
        : null;
    const identifier =
      directoryIdentifier && !ws.find(directoryIdentifier)
        ? directoryIdentifier
        : ws.getIdentifier(resource.uri);

    const relative = options.relativePath(resource.uri);
    const label = !isDocument
      ? identifier
      : options.labelStyle === 'path'
      ? relative
      : options.labelStyle === 'title'
      ? resource.title
      : identifier;

    const sortText = isDocument ? `0-${label}` : `1-${label}`;
    // A path label starts with its folders, so a filter that only matches
    // from the start could not find the note by the identifier it links
    // with. The path follows for filters that match anywhere.
    // VS Code's filter ignores case but not accents, so each part is
    // followed by its form without accents. That form comes second, as
    // the filter ranks a match lower the further into the text it starts.
    const foldedFilter =
      isDocument && options.labelStyle === 'path'
        ? `${withFoldedForm(identifier)} ${withFoldedForm(label)}`
        : withFoldedForm(label);
    const filterText = foldedFilter !== label ? foldedFilter : undefined;

    const usesAlias =
      isDocument &&
      options.linkFormat !== 'link' &&
      options.useAlias !== 'never' &&
      wikilinkRequiresAlias(resource, ws.defaultExtension);

    const insertText = usesAlias
      ? `${identifier}|${resource.title}`
      : identifier;

    return {
      kind: 'resource',
      label,
      detail: relative,
      sortText,
      ...(filterText !== undefined ? { filterText } : {}),
      insertText,
      uri: resource.uri,
      isDocument,
      usesAlias,
    };
  });

  const aliases: WikilinkCompletionCandidate[] = ws.list().flatMap(resource =>
    resource.aliases.map(alias => {
      const identifier = ws.getIdentifier(resource.uri);
      const insertText = `${identifier}|${alias.title}`;
      const foldedFilter = withFoldedForm(alias.title);
      const filterText =
        foldedFilter !== alias.title ? foldedFilter : undefined;

      return {
        kind: 'alias',
        label: alias.title,
        detail: `Alias of ${options.relativePath(resource.uri)}`,
        ...(filterText !== undefined ? { filterText } : {}),
        insertText,
        uri: resource.uri,
      };
    })
  );

  const placeholders: WikilinkCompletionCandidate[] = Array.from(
    graph.placeholders.values()
  ).map(uri => {
    const foldedFilter = withFoldedForm(uri.path);
    const filterText = foldedFilter !== uri.path ? foldedFilter : undefined;
    return {
      kind: 'placeholder',
      label: uri.path,
      ...(filterText !== undefined ? { filterText } : {}),
      insertText: uri.path,
    };
  });

  return [...resources, ...aliases, ...placeholders];
}
