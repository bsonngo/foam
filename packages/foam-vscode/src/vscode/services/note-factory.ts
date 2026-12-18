import * as nodeFs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { SnippetString, ViewColumn, commands, window, workspace } from 'vscode';
import {
  Foam,
  FoamError,
  NoteCreationHooks,
  NoteCreationOutcome,
  NoteCreationTrigger,
  NoteTargetIntent,
  Resolver,
  Template,
  URI,
  createNote,
  isNone,
} from '@foam/core';
import {
  asAbsoluteWorkspaceUri,
  createDocAndFocus,
  deleteFile,
  fileExists,
  findSelectionContent,
  findUnsavedDocAt,
  getCurrentEditorDirectory,
  openUnsavedDocAndFocus,
  replaceSelection,
  writeFile,
} from './editor';
import { getFoamVsCodeConfig } from '../config';
import { toVsCodeUri } from '../utils/vsc-utils';
import { assertInsideWorkspace } from './untrusted-write';

export type OnFileExistStrategy =
  | 'open'
  | 'overwrite'
  | 'cancel'
  | 'ask'
  | ((
      filePath: URI,
      intent: NoteTargetIntent
    ) => Promise<URI | 'keep' | undefined>);

export type OnRelativePathStrategy =
  | 'resolve-from-root'
  | 'resolve-from-current-dir'
  | 'cancel'
  | 'ask'
  | ((filePath: URI) => Promise<URI | undefined>);

const createFnForOnRelativePathStrategy =
  (onRelativePath: OnRelativePathStrategy | undefined, sourceDirectory?: URI) =>
  async (existingFile: URI) => {
    if (isNone(onRelativePath)) {
      onRelativePath =
        getFoamVsCodeConfig('files.newNotePath') === 'root'
          ? 'resolve-from-root'
          : 'resolve-from-current-dir';
    }

    if (typeof onRelativePath === 'function') {
      return onRelativePath(existingFile);
    }

    switch (onRelativePath) {
      case 'resolve-from-current-dir':
        try {
          return (sourceDirectory ?? getCurrentEditorDirectory()).joinPath(
            existingFile.path
          );
        } catch (e) {
          return asAbsoluteWorkspaceUri(existingFile);
        }
      case 'resolve-from-root':
        return asAbsoluteWorkspaceUri(existingFile);
      case 'cancel':
        return undefined;
      case 'ask':
      default: {
        const newProposedPath = await askUserForFilepathConfirmation(
          existingFile
        );
        return newProposedPath && existingFile.forPath(newProposedPath);
      }
    }
  };

const createFnForOnFileExistsStrategy =
  (onFileExists: OnFileExistStrategy, skipDefaultOpen = false) =>
  async (existingFile: URI, intent: NoteTargetIntent) => {
    if (typeof onFileExists === 'function') {
      return onFileExists(existingFile, intent);
    }
    switch (onFileExists) {
      case 'open': {
        if (skipDefaultOpen) {
          return undefined;
        }
        const unsaved = findUnsavedDocAt(existingFile);
        await (unsaved
          ? window.showTextDocument(unsaved)
          : commands.executeCommand('vscode.open', toVsCodeUri(existingFile)));
        return;
      }
      case 'overwrite':
        // Overwrite never discards unsaved work: an open unsaved note
        // holding the path has nothing on disk to replace, so ask instead.
        if (findUnsavedDocAt(existingFile)) {
          return askForAnotherPath(existingFile);
        }
        if (intent === 'open-unsaved') {
          // The unsaved note replaces the file only when the user saves it.
          return 'keep';
        }
        await deleteFile(existingFile);
        return existingFile;
      case 'cancel':
        return undefined;
      case 'ask':
      default:
        return askForAnotherPath(existingFile);
    }
  };

async function askForAnotherPath(existingFile: URI): Promise<URI | undefined> {
  const newProposedPath = await askUserForFilepathConfirmation(existingFile);
  return newProposedPath && existingFile.forPath(newProposedPath);
}

async function askUserForFilepathConfirmation(
  defaultFilepath: URI
): Promise<string | undefined> {
  const fsPath = defaultFilepath.toFsPath();
  const defaultFilename = defaultFilepath.getBasename();
  const defaultExtension = defaultFilepath.getExtension();
  return window.showInputBox({
    prompt: `Enter the path for the new note`,
    value: fsPath,
    valueSelection: [
      fsPath.length - defaultFilename.length,
      fsPath.length - defaultExtension.length,
    ],
    validateInput: async value =>
      value.trim().length === 0
        ? 'Please enter a value'
        : !defaultFilepath.forPath(value).isAbsolute()
        ? 'Path needs to be absolute'
        : undefined,
  });
}

export interface CreateNoteOptions {
  trigger: NoteCreationTrigger;
  /** Resolver with all variables pre-configured. */
  resolver: Resolver;
  /** Loads the template; `undefined` uses the default new-note text. */
  loadTemplate: () => Promise<Template | undefined>;
  /** Target when the template does not set a `filepath`. */
  fallbackFilepath?: URI;
  onFileExists?: OnFileExistStrategy;
  onRelativePath?: OnRelativePathStrategy;
  /** Replace the editor selection with a link to the new note. Default true. */
  replaceSelectionWithLink?: boolean;
  /** Explicit editor context for callers without a TextEditor. */
  sourceContext?: { directory: URI; selectedText?: string };
  /** Hook invoked immediately before writing the target note. */
  beforeWrite?: (uri: URI) => Promise<void>;
  /**
   * Atomically creates the file without opening a Native TextEditor or
   * overwriting a competing file created after the existence check.
   */
  exclusiveWrite?: boolean;
}

class ExclusiveWriteExistsError extends Error {
  constructor(readonly uri: URI) {
    super(`Note already exists: ${uri.toString()}`);
  }
}

function findClosingBrace(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Materializes VS Code snippet placeholder defaults and unescapes snippet
 * tokens so non-interactive exclusive disk writes never persist raw `${1:...}`
 * or `\$` syntax.
 */
function materializeSnippetDefaults(content: string): string {
  let out = '';
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '\\' && i + 1 < content.length) {
      const next = content[i + 1];
      if (next === '$' || next === '}' || next === '\\') {
        out += next;
        i++;
        continue;
      }
    }
    if (ch === '$' && i + 1 < content.length) {
      if (content[i + 1] === '{') {
        const close = findClosingBrace(content, i + 2);
        if (close >= 0) {
          const inner = content.slice(i + 2, close);
          const choice = /^\d+\|([^|]*)\|$/.exec(inner);
          if (choice) {
            out += choice[1].split(',')[0] ?? '';
            i = close;
            continue;
          }
          const colon = inner.indexOf(':');
          if (colon >= 0 && /^\d+$/.test(inner.slice(0, colon))) {
            out += materializeSnippetDefaults(inner.slice(colon + 1));
            i = close;
            continue;
          }
          if (/^\d+$/.test(inner)) {
            i = close;
            continue;
          }
        }
      } else {
        const tabstop = /^\d+/.exec(content.slice(i + 1));
        if (tabstop) {
          i += tabstop[0].length;
          continue;
        }
      }
    }
    out += ch;
  }
  return out;
}

async function writeExclusiveNote(uri: URI, content: string, roots: URI[]) {
  const materialized = materializeSnippetDefaults(content);
  await assertInsideWorkspace(uri, roots);
  const fsPromises = nodeFs.promises;
  if (uri.scheme === 'file' && fsPromises) {
    const fsPath = uri.toFsPath();
    await fsPromises.mkdir(path.dirname(fsPath), { recursive: true });
    await assertInsideWorkspace(uri, roots);
    let handle: FileHandle;
    try {
      handle = await fsPromises.open(fsPath, 'wx');
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'EEXIST'
      ) {
        throw new ExclusiveWriteExistsError(uri);
      }
      throw error;
    }
    try {
      await handle.writeFile(materialized, 'utf8');
    } finally {
      await handle.close();
    }
    return;
  }
  if (await fileExists(uri)) {
    throw new ExclusiveWriteExistsError(uri);
  }
  await writeFile(uri, materialized);
}

export const NoteFactory = {
  /**
   * Runs the core note creation flow with VS Code behavior: the strategies
   * above for existing and relative targets, the note opened in an editor
   * as a snippet, and the selection (if any) replaced with a link to it.
   */
  createNote: async (
    foam: Foam,
    options: CreateNoteOptions
  ): Promise<{ didCreateFile: boolean; uri: URI | undefined }> => {
    const { replaceSelectionWithLink = true, exclusiveWrite = false } = options;
    const selectedContent = options.sourceContext
      ? undefined
      : findSelectionContent();
    const hooks: NoteCreationHooks = {
      loadTemplate: options.loadTemplate,
      fileExists: async uri => {
        // Every candidate, before `onFileExists` may delete a file there.
        if (exclusiveWrite || !workspace.isTrusted) {
          await assertInsideWorkspace(uri, foam.workspace.roots);
        }
        return (await fileExists(uri)) || findUnsavedDocAt(uri) !== undefined;
      },
      onFileExists: createFnForOnFileExistsStrategy(
        options.onFileExists,
        exclusiveWrite
      ),
      onRelativePath: createFnForOnRelativePathStrategy(
        options.onRelativePath,
        options.sourceContext?.directory
      ),
      writeNote: async (uri, content) => {
        await options.beforeWrite?.(uri);
        if (exclusiveWrite) {
          await writeExclusiveNote(uri, content, foam.workspace.roots);
          return;
        }
        if (!workspace.isTrusted) {
          await assertInsideWorkspace(uri, foam.workspace.roots);
        }
        return createDocAndFocus(
          new SnippetString(content),
          uri,
          selectedContent ? ViewColumn.Beside : ViewColumn.Active
        );
      },
      onDidCreate: async uri => {
        if (replaceSelectionWithLink && selectedContent !== undefined) {
          await replaceSelection(
            selectedContent.document,
            selectedContent.selection,
            `[[${uri.getName()}]]`
          );
        }
      },
      openUnsaved: exclusiveWrite
        ? undefined
        : async (content, uri) =>
            openUnsavedDocAndFocus(
              new SnippetString(content),
              uri,
              selectedContent ? ViewColumn.Beside : ViewColumn.Active
            ),
    };

    let outcome: NoteCreationOutcome;
    try {
      outcome = await createNote(
        {
          foam,
          trigger: options.trigger,
          resolver: options.resolver,
          fallbackFilepath: options.fallbackFilepath,
          isTrusted: exclusiveWrite ? false : workspace.isTrusted,
        },
        hooks
      );
    } catch (err) {
      if (err instanceof ExclusiveWriteExistsError) {
        return { didCreateFile: false, uri: err.uri };
      }
      if (err instanceof FoamError && err.code === 'invalid_input') {
        throw new Error(
          `${err.message}. The workspace is in Restricted Mode: trust it to allow this.`
        );
      }
      throw err;
    }

    switch (outcome.status) {
      case 'created':
        return { didCreateFile: true, uri: outcome.uri };
      case 'exists':
        return { didCreateFile: false, uri: outcome.uri };
      case 'cancelled':
      case 'opened-unsaved':
        return { didCreateFile: false, uri: undefined };
    }
  },
};
