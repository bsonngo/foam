import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';

export class InlineProbeWidget extends WidgetType {
  eq(_other: InlineProbeWidget): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const badge = view.dom.ownerDocument.createElement('span');
    badge.className = 'foam-widget-probe-inline';
    badge.textContent = 'Inline probe';
    badge.contentEditable = 'false';
    badge.draggable = false;
    badge.setAttribute('aria-hidden', 'true');
    return badge;
  }
}

export class BlockProbeWidget extends WidgetType {
  eq(_other: BlockProbeWidget): boolean {
    return true;
  }

  get estimatedHeight(): number {
    return 40;
  }

  toDOM(view: EditorView): HTMLElement {
    const card = view.dom.ownerDocument.createElement('div');
    card.className = 'foam-widget-probe-block';
    card.textContent = 'Block probe';
    card.contentEditable = 'false';
    card.draggable = false;
    card.setAttribute('aria-hidden', 'true');
    return card;
  }
}
