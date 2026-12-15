import { defaultKeymap, historyKeymap, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  foldGutter,
  foldKeymap,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import type { ChangeSet, Text } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import type { EditorViewConfig } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { createEditorHistory, isLocalChange } from './document-sync';
import { livePreview } from './rendering';
import { codeLanguage } from './rendering/languages';
import { wikilinkSyntax } from './rendering/links';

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
    tag: [tags.keyword, tags.atom, tags.tagName],
    color: 'var(--foam-token-keyword)',
  },
  { tag: tags.operator, color: 'var(--foam-token-operator, inherit)' },
  {
    tag: tags.bool,
    color: 'var(--foam-token-boolean, var(--foam-token-keyword))',
  },
  {
    tag: [tags.literal, tags.inserted],
    color: 'var(--foam-token-literal)',
  },
  { tag: tags.number, color: 'var(--foam-token-number)' },
  {
    tag: [tags.typeName, tags.className, tags.namespace],
    color: 'var(--foam-token-type)',
  },
  {
    tag: [tags.string, tags.deleted, tags.regexp, tags.escape],
    color: 'var(--foam-token-string)',
  },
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

const previewFoldGutter = foldGutter({
  markerDOM(open) {
    const { document } = globalThis as typeof globalThis & {
      document: EditorView['dom']['ownerDocument'];
    };
    const marker = document.createElement('span');
    marker.className = 'foam-fold-chevron';
    marker.title = open ? 'Fold line' : 'Unfold line';

    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(namespace, 'path');
    path.setAttribute('d', open ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    marker.append(svg);
    return marker;
  },
});

export const previewMode = [
  markdown({ ...markdownConfig, extensions: wikilinkSyntax }),
  previewFoldGutter,
  livePreview,
  EditorView.editorAttributes.of({ class: 'foam-live-preview' }),
  EditorView.domEventObservers({
    keydown(_event, view) {
      view.dom.dataset.foamInput = 'keyboard';
    },
    pointerdown(_event, view) {
      delete view.dom.dataset.foamInput;
    },
  }),
];

export const sourceMode = [
  markdown(markdownConfig),
  foldGutter(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
];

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

export function createEditor(
  parent: NonNullable<EditorViewConfig['parent']>,
  doc: string,
  onLocalChange: (changes: ChangeSet, doc: Text) => void,
  onSave: () => Promise<void>
) {
  const editing = new Compartment();
  const preview = new Compartment();
  const numbers = new Compartment();
  const editorHistory = createEditorHistory();
  const editability = (editable: boolean) => [
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
  ];
  const state = EditorState.create({
    doc,
    extensions: [
      editing.of(editability(false)),
      EditorState.allowMultipleSelections.of(true),
      preview.of(previewMode),
      numbers.of([]),
      editorHistory.extension,
      editorKeymap(onSave),
      EditorView.lineWrapping,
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
          preview.reconfigure(enabled ? previewMode : sourceMode),
          numbers.reconfigure(showLineNumbers ? lineNumbers() : []),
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
  };
}
