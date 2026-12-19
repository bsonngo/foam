/// <reference lib="dom" />

import { defaultKeymap, historyKeymap, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  foldGutter,
  foldKeymap,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state';
import type { ChangeSet, Range as CmRange, Text } from '@codemirror/state';
import {
  closeHoverTooltips,
  Decoration,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
} from '@codemirror/view';
import type { DecorationSet, EditorViewConfig } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { MAX_MEDIA_BYTES } from '../shared/protocol';
import type {
  MediaSaveParams,
  MediaSaveResult,
  TextPosition,
  TextRange,
} from '../shared/protocol';
import { createEditorHistory, isLocalChange } from './document-sync';
import { foamCompletion } from './completion';
import type { CompletionRequester } from './completion';
import { foamHover } from './hover';
import type { HoverRequester } from './hover';
import {
  blockTables,
  createLivePreview,
  createBlockTables,
  livePreview,
} from './rendering';
import {
  dragSelectionExtension,
  isDragSelecting,
} from './rendering/drag-selection';
import { blockImages } from './rendering/block-images';
import { imageSyntax, imageSyntaxInteraction } from './rendering/image-syntax';
import type { ImageLoader } from './rendering/image-widget';
import { blockMedia } from './rendering/media';
import { mediaEmbedSyntax } from './rendering/media';
import { mediaLinkInteractions } from './rendering/media-links';
import type { MediaLoader } from './rendering/media-widget';
import { codeLanguage } from './rendering/languages';
import { linkNavigationExtension } from './rendering/link-navigation';
import { wikilinkSyntax } from './rendering/links';
import { mathSourceState, mathSyntax } from './rendering/math';
import { blockMath } from './rendering/math-blocks';
import { mermaidSourceState } from './rendering/mermaid';
import type { MermaidRenderer } from './rendering/mermaid';
import { blockMermaid, createBlockMermaid } from './rendering/mermaid-blocks';
import { createNoteEmbeds, noteEmbedSyntax } from './rendering/note-embed';
import type {
  NoteEmbedLoader,
  NoteEmbedSubscription,
} from './rendering/note-embed';
import { tagSyntax } from './rendering/tags';

const setRevealHighlight = StateEffect.define<TextRange | null>();

const revealHighlightMark = Decoration.mark({ class: 'foam-reveal-highlight' });

function buildRevealDecorations(doc: Text, range: TextRange): DecorationSet {
  if (doc.lines === 0) {
    return Decoration.none;
  }
  const startLine = Math.max(1, Math.min(range.start.line + 1, doc.lines));
  const rawEndLine =
    range.end.character === 0 && range.end.line > range.start.line
      ? range.end.line
      : range.end.line + 1;
  const endLine = Math.max(startLine, Math.min(rawEndLine, doc.lines));
  const marks: CmRange<Decoration>[] = [];
  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    const line = doc.line(lineNo);
    if (line.text.trim().length > 0 && line.from < line.to) {
      marks.push(revealHighlightMark.range(line.from, line.to));
    }
  }
  return Decoration.set(marks);
}

const revealHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setRevealHighlight)) {
        return effect.value
          ? buildRevealDecorations(tr.state.doc, effect.value)
          : Decoration.none;
      }
    }
    if (tr.docChanged || tr.selection) {
      return Decoration.none;
    }
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--vscode-editor-background)',
    color: 'var(--vscode-editor-foreground)',
    fontSize: 'var(--vscode-editor-font-size)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--vscode-editor-font-family)',
  },
  '.cm-content': {
    caretColor: 'var(--vscode-editorCursor-foreground)',
  },
  '.cm-content ::selection': {
    backgroundColor: 'var(--vscode-editor-selectionBackground)',
  },
});

const highlightStyle = HighlightStyle.define([
  { tag: tags.heading, class: 'foam-token-heading' },
  { tag: tags.link, textDecoration: 'underline' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.modifier,
      tags.atom,
      tags.tagName,
    ],
    color: 'var(--foam-token-keyword)',
  },
  { tag: tags.self, color: 'var(--foam-token-keyword)' },
  { tag: tags.operator, color: 'var(--foam-token-operator, inherit)' },
  {
    tag: [tags.punctuation, tags.bracket],
    color: 'var(--foam-token-punctuation, inherit)',
  },
  {
    tag: tags.bool,
    color: 'var(--foam-token-boolean, var(--foam-token-keyword))',
  },
  {
    tag: [tags.literal, tags.inserted],
    color: 'var(--foam-token-literal)',
  },
  { tag: [tags.number, tags.unit], color: 'var(--foam-token-number)' },
  {
    tag: [tags.typeName, tags.className, tags.namespace],
    color: 'var(--foam-token-type)',
  },
  {
    tag: [
      tags.string,
      tags.special(tags.string),
      tags.attributeValue,
      tags.deleted,
      tags.regexp,
      tags.escape,
    ],
    color: 'var(--foam-token-string)',
  },
  { tag: tags.color, color: 'var(--foam-token-literal)' },
  {
    tag: tags.variableName,
    color: 'var(--foam-token-variable, inherit)',
  },
  {
    tag: tags.definition(tags.variableName),
    color: 'var(--foam-token-name)',
  },
  {
    tag: [tags.propertyName, tags.attributeName],
    color: 'var(--foam-token-property)',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.definition(tags.variableName)),
      tags.function(tags.propertyName),
    ],
    color: 'var(--foam-token-function)',
  },
  { tag: [tags.comment, tags.meta], color: 'var(--foam-token-comment)' },
  {
    tag: tags.invalid,
    color: 'var(--vscode-editorError-foreground, var(--foam-token-string))',
  },
]);

const markdownConfig = { base: markdownLanguage, codeLanguages: codeLanguage };

const webviewDragSelection = ViewPlugin.define(view => {
  const content = view.contentDOM;
  const doc = content.ownerDocument;
  const win = doc.defaultView!;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let start: PointerEvent | undefined;
  let selecting = false;
  let moved = false;
  let releaseTimer: number | undefined;

  function clear() {
    const pointerId = start?.pointerId;
    start = undefined;
    selecting = moved = false;
    win.clearTimeout(releaseTimer);
    releaseTimer = undefined;
    if (pointerId !== undefined && content.hasPointerCapture(pointerId)) {
      content.releasePointerCapture(pointerId);
    }
  }

  function finish() {
    const needsMouseup = selecting && moved;
    clear();
    if (needsMouseup) {
      doc.dispatchEvent(
        new MouseEvent('mouseup', { button: 0, buttons: 0, cancelable: true })
      );
    }
  }

  function finishAfterNativeMouseup() {
    if (start && releaseTimer === undefined) {
      // The compatibility mouseup can follow pointerup and lostpointercapture.
      releaseTimer = win.setTimeout(finish, 0);
    }
  }

  content.addEventListener(
    'pointerdown',
    event => {
      if (
        !event.isPrimary ||
        event.pointerType !== 'mouse' ||
        event.button !== 0
      ) {
        return;
      }
      finish();
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !target.closest('.cm-line') ||
        target.closest(
          '[contenteditable="false"], [draggable="true"], a, button, input, select, textarea, label, audio, video, .foam-link, .foam-wikilink'
        )
      ) {
        return;
      }
      const selection = view.state.selection.main;
      if (!selection.empty) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null || (pos >= selection.from && pos <= selection.to)) {
          return;
        }
      }
      start = event;
    },
    options
  );
  doc.addEventListener(
    'mousedown',
    event => {
      // CodeMirror prevents mousedown when it takes over mouse selection.
      if (start && event.button === 0 && event.target === start.target) {
        selecting = event.defaultPrevented;
      }
    },
    options
  );
  doc.addEventListener(
    'pointermove',
    event => {
      if (!start || event.pointerId !== start.pointerId || !selecting) {
        return;
      }
      if (!(event.buttons & 1)) {
        finishAfterNativeMouseup();
      } else if (
        !moved &&
        (event.clientX !== start.clientX || event.clientY !== start.clientY)
      ) {
        moved = true;
        try {
          // CodeMirror can replace the line and inline decorations during a drag.
          content.setPointerCapture(event.pointerId);
        } catch (error) {
          // The pointer can already be inactive when capture is requested.
          if (
            !(error instanceof DOMException) ||
            error.name !== 'NotFoundError'
          ) {
            throw error;
          }
        }
      }
    },
    options
  );
  const onPointerEnd = (event: PointerEvent) => {
    if (event.pointerId === start?.pointerId) {
      finishAfterNativeMouseup();
    }
  };
  doc.addEventListener('pointerup', onPointerEnd, options);
  doc.addEventListener('pointercancel', onPointerEnd, options);
  content.addEventListener('lostpointercapture', onPointerEnd, options);
  doc.addEventListener(
    'mouseup',
    event => {
      if (start && event.button === 0) {
        clear();
      }
    },
    { ...options, capture: true }
  );
  win.addEventListener('blur', finishAfterNativeMouseup, options);
  content.addEventListener('blur', finishAfterNativeMouseup, options);

  return {
    destroy() {
      listeners.abort();
      clear();
    },
  };
});

export const previewMode = [
  markdown({
    ...markdownConfig,
    extensions: [
      wikilinkSyntax,
      tagSyntax,
      mediaEmbedSyntax,
      mathSyntax,
      noteEmbedSyntax,
    ],
  }),
  dragSelectionExtension,
  imageSyntax,
  imageSyntaxInteraction,
  mathSourceState,
  blockMath,
  mermaidSourceState,
  blockMermaid,
  blockTables,
  livePreview,
  EditorView.editorAttributes.of({ class: 'foam-live-preview' }),
];

export const sourceMode = [
  markdown(markdownConfig),
  foldGutter(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
];

function previewModeWithImages(
  images: ImageLoader,
  media?: MediaLoader,
  openMedia?: (destination: string) => Promise<void>,
  mermaidRenderer?: MermaidRenderer
) {
  return [
    ...previewMode.map(extension => {
      if (extension === livePreview) return createLivePreview(images);
      if (extension === blockMermaid && mermaidRenderer) {
        return createBlockMermaid(mermaidRenderer);
      }
      return extension;
    }),
    blockImages(images),
    ...(media ? [blockMedia(media)] : []),
    ...(media && openMedia ? [mediaLinkInteractions(media, openMedia)] : []),
  ];
}

export function editorKeymap(onSave: () => Promise<void>) {
  // VS Code forwards keydown events that reach the webview window.
  const consume = { preventDefault: true, stopPropagation: true };
  return [
    Prec.highest(
      keymap.of([
        { key: 'Mod-z', run: undo, ...consume },
        { key: 'Mod-y', run: redo, ...consume },
        { key: 'Mod-Shift-z', run: redo, ...consume },
        { mac: 'Ctrl-z', run: undo, ...consume },
        { mac: 'Ctrl-y', run: redo, ...consume },
        { mac: 'Ctrl-Shift-z', run: redo, ...consume },
        {
          key: 'Mod-s',
          ...consume,
          run: () => {
            void onSave();
            return true;
          },
        },
      ])
    ),
    keymap.of([
      ...defaultKeymap,
      ...foldKeymap,
      ...historyKeymap.filter(({ run }) => run !== undo && run !== redo),
    ]),
  ];
}

export type MediaSaver = (params: MediaSaveParams) => Promise<MediaSaveResult>;

function extractMediaFiles(transfer: DataTransfer | null | undefined): File[] {
  if (!transfer) {
    return [];
  }
  if (transfer.files && transfer.files.length > 0) {
    return Array.from(transfer.files);
  }
  const collected: File[] = [];
  if (transfer.items) {
    for (const item of Array.from(transfer.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          collected.push(file);
        }
      }
    }
  }
  return collected;
}

function hasExternalFiles(transfer: DataTransfer | null | undefined): boolean {
  return Boolean(
    transfer?.types && Array.from(transfer.types).includes('Files')
  );
}

async function insertSavedMediaFiles(
  view: EditorView,
  saveMedia: MediaSaver,
  files: readonly File[],
  dropPos?: number
): Promise<void> {
  let nextDropPos = dropPos;
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (!view.dom.isConnected || view.state.readOnly) {
      return;
    }
    if (file.size === 0 || file.size > MAX_MEDIA_BYTES) {
      continue;
    }
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      continue;
    }
    if (!view.dom.isConnected || view.state.readOnly) {
      return;
    }
    let result: MediaSaveResult;
    try {
      result = await saveMedia({
        ...(file.name ? { fileName: file.name } : {}),
        ...(file.type ? { mimeType: file.type } : {}),
        data,
      });
    } catch {
      continue;
    }
    if (!result.ok || !view.dom.isConnected || view.state.readOnly) {
      continue;
    }
    const prefix = index > 0 ? '\n' : '';
    const insert = `${prefix}${result.markdown}`;
    if (nextDropPos !== undefined) {
      const pos = Math.max(0, Math.min(nextDropPos, view.state.doc.length));
      view.dispatch({
        changes: { from: pos, to: pos, insert },
        selection: { anchor: pos + insert.length },
        scrollIntoView: true,
      });
      nextDropPos = pos + insert.length;
    } else {
      const selection = view.state.selection.main;
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert },
        selection: { anchor: selection.from + insert.length },
        scrollIntoView: true,
      });
    }
  }
}

function mediaPasteDropExtension(saveMedia: MediaSaver) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly) {
        return false;
      }
      const files = extractMediaFiles(event.clipboardData);
      if (files.length === 0) {
        return false;
      }
      event.preventDefault();
      void insertSavedMediaFiles(view, saveMedia, files);
      return true;
    },
    dragover(event, view) {
      if (view.state.readOnly || !hasExternalFiles(event.dataTransfer)) {
        return false;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
      return true;
    },
    drop(event, view) {
      if (view.state.readOnly) {
        return false;
      }
      const files = extractMediaFiles(event.dataTransfer);
      if (files.length === 0) {
        return false;
      }
      event.preventDefault();
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      void insertSavedMediaFiles(
        view,
        saveMedia,
        files,
        pos === null ? undefined : pos
      );
      return true;
    },
  });
}

export function createEditor(
  parent: NonNullable<EditorViewConfig['parent']>,
  doc: string,
  onLocalChange: (changes: ChangeSet, doc: Text) => void,
  onSave: () => Promise<void>,
  images?: ImageLoader,
  media?: MediaLoader,
  openMedia?: (destination: string) => Promise<void>,
  mermaidRenderer?: MermaidRenderer,
  resolveEmbed?: NoteEmbedLoader,
  openEmbed?: (destination: string) => Promise<void>,
  subscribeEmbed?: NoteEmbedSubscription,
  openLink?: (position: TextPosition) => void,
  requestCompletion?: CompletionRequester,
  requestHover?: HoverRequester,
  saveMedia?: MediaSaver
) {
  const editing = new Compartment();
  const preview = new Compartment();
  const numbers = new Compartment();
  const editorHistory = createEditorHistory();
  const basePreview = images
    ? previewModeWithImages(images, media, openMedia, mermaidRenderer)
    : previewMode;
  const liveMode = [
    ...basePreview.map(extension =>
      extension === blockTables && openLink
        ? createBlockTables(openLink)
        : extension
    ),
    ...(resolveEmbed
      ? [createNoteEmbeds(resolveEmbed, openEmbed, subscribeEmbed)]
      : []),
  ];
  const editability = (editable: boolean) => [
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
  ];
  const state = EditorState.create({
    doc,
    extensions: [
      editing.of(editability(false)),
      EditorState.allowMultipleSelections.of(true),
      preview.of(liveMode),
      numbers.of([]),
      editorHistory.extension,
      editorKeymap(onSave),
      EditorView.lineWrapping,
      webviewDragSelection,
      revealHighlightField,
      ...(openLink ? [linkNavigationExtension(openLink)] : []),
      ...(requestCompletion ? [foamCompletion(requestCompletion)] : []),
      ...(requestHover ? [foamHover(requestHover)] : []),
      ...(saveMedia ? [mediaPasteDropExtension(saveMedia)] : []),
      editorTheme,
      syntaxHighlighting(highlightStyle),
      EditorView.updateListener.of(update => {
        for (const transaction of update.transactions) {
          if (isLocalChange(transaction)) {
            onLocalChange(transaction.changes, transaction.newDoc);
          }
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent });
  return {
    view,
    setLivePreview(enabled: boolean, showLineNumbers: boolean): void {
      view.dispatch({
        effects: [
          preview.reconfigure(enabled ? liveMode : sourceMode),
          numbers.reconfigure(showLineNumbers ? lineNumbers() : []),
          closeHoverTooltips,
          view.scrollSnapshot(),
        ],
      });
    },
    setLineNumbers(enabled: boolean): void {
      view.dispatch({
        effects: [
          numbers.reconfigure(enabled ? lineNumbers() : []),
          view.scrollSnapshot(),
        ],
      });
    },
    resetHistory(): void {
      editorHistory.reset(spec => view.dispatch(spec));
    },
    setEditable(editable: boolean): void {
      if (view.state.readOnly === editable) {
        view.dispatch({ effects: editing.reconfigure(editability(editable)) });
      }
    },
    revealRange(range: TextRange): boolean {
      if (isDragSelecting(view.state)) {
        return false;
      }
      const lineNumber = Math.max(
        1,
        Math.min(range.start.line + 1, view.state.doc.lines)
      );
      const line = view.state.doc.line(lineNumber);
      const character = Math.max(
        0,
        Math.min(range.start.character, line.length)
      );
      const offset = line.from + character;
      view.dispatch({
        effects: [
          setRevealHighlight.of(range),
          EditorView.scrollIntoView(offset, { y: 'center' }),
        ],
      });
      return true;
    },
  };
}
