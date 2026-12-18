import { FoamWorkspace, getRootUriFor, uriToWorkspacePath } from '@foam/core';
import type { Resource, URI } from '@foam/core';
import type { LinkOpenStatus } from '../shared/protocol';
import type { AmbiguousLinkContext } from './link-navigator';

export interface AmbiguousLinkPickItem {
  label: string;
  description: string;
  uri: URI;
}

export interface AmbiguousLinkPickerOptions {
  placeHolder: string;
  matchOnDescription: true;
}

export interface AmbiguousLinkPickerDependencies {
  workspace: FoamWorkspace;
  showPicker(
    items: readonly AmbiguousLinkPickItem[],
    options: AmbiguousLinkPickerOptions,
    signal: AbortSignal
  ): Promise<AmbiguousLinkPickItem | undefined>;
  onError?(error: unknown): void;
}

export interface AmbiguousLinkRequest {
  sessionId: string;
  sessionSignal: AbortSignal;
  sourceVersion: number;
  isSourceValid: () => boolean;
  watchSourceChange?: (onChange: () => void) => () => void;
  context: AmbiguousLinkContext;
  onComplete?: (status: LinkOpenStatus | 'cancelled') => void;
}

function normalizeRootName(path: string, name: string): string {
  return path.length >= 3 && path[2] === ':' ? name.toLowerCase() : name;
}

function getRootDisplayLabel(root: URI, roots: readonly URI[]): string {
  const baseName = root.getBasename();
  const normalizedBase = normalizeRootName(root.path, baseName);
  const hasCollision = roots.some(
    other =>
      !other.isEqual(root) &&
      normalizeRootName(other.path, other.getBasename()) === normalizedBase
  );
  if (!hasCollision) {
    return baseName;
  }
  const otherPaths = roots
    .filter(other => !other.isEqual(root))
    .map(other => other.path);
  return (
    FoamWorkspace.getShortestIdentifier(root.path, otherPaths) ||
    root.path.replace(/^\/+/, '') ||
    baseName
  );
}

/**
 * Formats a distinguishing workspace-relative path for a candidate note.
 * In multi-root workspaces, prefixes the root folder name — or the shortest
 * distinguishing root path suffix when multiple roots share a folder basename.
 */
export function formatAmbiguousCandidateDescription(
  uri: URI,
  workspace: FoamWorkspace
): string {
  const relative = uriToWorkspacePath(uri, workspace);
  if (workspace.roots.length <= 1) {
    return relative;
  }
  const root = getRootUriFor(workspace, uri);
  const rootLabel = getRootDisplayLabel(root, workspace.roots);
  return `${rootLabel}/${relative}`;
}

export function buildAmbiguousLinkItems(
  candidates: readonly Resource[],
  workspace: FoamWorkspace
): AmbiguousLinkPickItem[] {
  return candidates.map(resource => ({
    label: `$(file) ${resource.title}`,
    description: formatAmbiguousCandidateDescription(resource.uri, workspace),
    uri: resource.uri,
  }));
}

function formatPlaceHolder(context: AmbiguousLinkContext): string {
  const suffix = context.fragment.blockId
    ? `#^${context.fragment.blockId}`
    : context.fragment.section
    ? `#${context.fragment.section}`
    : '';
  return `Select note to open for "[[${context.rawTarget}${suffix}]]"`;
}

function operationKey(request: AmbiguousLinkRequest): string {
  const { sourceUri, linkRange, rawTarget } = request.context;
  return [
    request.sessionId,
    sourceUri.asPlain().toString(),
    String(request.sourceVersion),
    `${linkRange.start.line}:${linkRange.start.character}-${linkRange.end.line}:${linkRange.end.character}`,
    rawTarget,
  ].join('\0');
}

export function createAmbiguousLinkPicker({
  workspace,
  showPicker,
  onError,
}: AmbiguousLinkPickerDependencies) {
  interface ActiveOperation {
    id: number;
    key: string;
    controller: AbortController;
    cleanup(): void;
  }

  let nextOpId = 1;
  let active: ActiveOperation | undefined;

  function abortActive(): void {
    if (!active) {
      return;
    }
    const previous = active;
    active = undefined;
    previous.controller.abort();
    previous.cleanup();
  }

  return {
    schedule(request: AmbiguousLinkRequest): void {
      if (request.sessionSignal.aborted || !request.isSourceValid()) {
        request.onComplete?.('stale');
        return;
      }

      const key = operationKey(request);
      if (active && !active.controller.signal.aborted && active.key === key) {
        return;
      }

      abortActive();

      const opId = nextOpId++;
      const controller = new AbortController();
      let cleaned = false;
      let disposeSourceWatch: (() => void) | undefined;

      const onCancelTrigger = () => {
        if (active?.id === opId) {
          active = undefined;
        }
        controller.abort();
        cleanup();
      };

      const cleanup = () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        request.sessionSignal.removeEventListener('abort', onCancelTrigger);
        try {
          disposeSourceWatch?.();
        } catch {
          // Listener disposal must not throw into caller cleanup.
        }
        disposeSourceWatch = undefined;
      };

      request.sessionSignal.addEventListener('abort', onCancelTrigger, {
        once: true,
      });
      if (request.watchSourceChange) {
        try {
          disposeSourceWatch = request.watchSourceChange(onCancelTrigger);
        } catch {
          // Fall back to explicit isSourceValid() revalidation if watcher fails.
        }
      }

      active = { id: opId, key, controller, cleanup };

      const isCurrent = () =>
        active?.id === opId &&
        !controller.signal.aborted &&
        !request.sessionSignal.aborted &&
        request.isSourceValid();

      void (async () => {
        try {
          const items = buildAmbiguousLinkItems(
            request.context.candidates,
            workspace
          );
          const picked = await showPicker(
            items,
            {
              placeHolder: formatPlaceHolder(request.context),
              matchOnDescription: true,
            },
            controller.signal
          );
          if (!picked) {
            request.onComplete?.(
              controller.signal.aborted || request.sessionSignal.aborted
                ? 'stale'
                : 'cancelled'
            );
            return;
          }
          if (!isCurrent()) {
            request.onComplete?.('stale');
            return;
          }
          const status = await request.context.openCandidate(
            picked.uri,
            isCurrent
          );
          request.onComplete?.(status);
        } catch (error) {
          onError?.(error);
          request.onComplete?.('error');
        } finally {
          cleanup();
          if (active?.id === opId) {
            active = undefined;
          }
        }
      })();
    },

    dispose(): void {
      abortActive();
    },
  };
}

export type AmbiguousLinkPicker = ReturnType<typeof createAmbiguousLinkPicker>;
