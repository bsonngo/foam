import { defaultKeymap, historyKeymap, redo, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import {
  defaultHighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import type { ChangeSet, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { EditorViewConfig } from '@codemirror/view';
import { createEditorHistory, isLocalChange } from './document-sync';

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
  const editorHistory = createEditorHistory();
  const editability = (editable: boolean) => [
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
  ];
  const state = EditorState.create({
    doc,
    extensions: [
      editing.of(editability(false)),
      markdown(),
      syntaxHighlighting(defaultHighlightStyle),
      editorHistory.extension,
      editorKeymap(onSave),
      EditorView.lineWrapping,
      editorTheme,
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
