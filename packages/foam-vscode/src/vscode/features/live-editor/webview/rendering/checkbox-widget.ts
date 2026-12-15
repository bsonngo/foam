import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { toggleTaskCheckbox } from './checkboxes';

export class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly disabled: boolean
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked && this.disabled === other.disabled;
  }

  toDOM(view: EditorView) {
    const input = view.dom.ownerDocument.createElement('input');
    input.type = 'checkbox';
    input.className = 'foam-task-checkbox';
    input.setAttribute('aria-label', 'Task completed');
    this.updateDOM(input);
    input.onmousedown = (event: Event & { button: number }) => {
      if (event.button === 0) {
        // Keep the editor selection where it was while the checkbox handles click.
        event.preventDefault();
        event.stopPropagation();
      }
    };
    input.onclick = (event: Event) => {
      event.stopPropagation();
      if (view.contentDOM.contains(input)) {
        // Resolve the current tile position even if CodeMirror reused this DOM.
        const transaction = toggleTaskCheckbox(
          view.state,
          view.posAtDOM(input)
        );
        if (transaction) {
          view.dispatch(transaction);
          return;
        }
      }
      event.preventDefault();
    };
    input.onkeydown = input.onkeyup = (event: Event & { key: string }) => {
      // Let the native checkbox handle Space without forwarding it to VS Code.
      if (event.key === ' ' || event.key === 'Enter') {
        event.stopPropagation();
      }
    };
    return input;
  }

  updateDOM(dom: EditorView['dom']): boolean {
    const input = dom as ReturnType<CheckboxWidget['toDOM']>;
    input.checked = this.checked;
    input.disabled = this.disabled;
    return true;
  }

  destroy(dom: EditorView['dom']): void {
    dom.onmousedown = dom.onclick = dom.onkeydown = dom.onkeyup = null;
  }
}
