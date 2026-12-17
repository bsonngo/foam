import { syntaxTree } from '@codemirror/language';
import { ViewPlugin } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { readMediaLink } from './media';
import { mediaWidgetType } from './media-widget';
import type { MediaLoader } from './media-widget';

export function mediaLinkInteractions(
  loader: MediaLoader,
  open: (destination: string) => Promise<void>
) {
  const Media = mediaWidgetType(loader);
  return ViewPlugin.define(view => {
    const listeners = new AbortController();
    let anchor: HTMLElement | undefined;
    let popup: HTMLElement | undefined;
    let widget: InstanceType<typeof Media> | undefined;
    let widgetDOM: HTMLElement | undefined;
    let closeTimer: number | undefined;

    function clearTimer() {
      if (closeTimer !== undefined) window.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    function close() {
      clearTimer();
      if (widget && widgetDOM) widget.destroy(widgetDOM);
      popup?.remove();
      anchor = popup = widgetDOM = widget = undefined;
    }
    function scheduleClose() {
      clearTimer();
      closeTimer = window.setTimeout(close, 180);
    }
    function linkAt(element: Element) {
      const raw = element.getAttribute('data-media-from');
      if (raw === null) return;
      const from = Number(raw);
      if (
        !Number.isSafeInteger(from) ||
        from < 0 ||
        from >= view.state.doc.length
      )
        return;
      let node = syntaxTree(view.state).resolveInner(from + 1);
      while (node && node.name !== 'Link') node = node.parent!;
      return node && readMediaLink(view.state, node);
    }
    function show(element: HTMLElement) {
      clearTimer();
      if (anchor === element) return;
      close();
      const media = linkAt(element);
      if (!media) return;
      anchor = element;
      popup = document.createElement('div');
      popup.className = 'foam-media-hover';
      popup.setAttribute('role', 'group');
      popup.setAttribute('aria-label', `Preview ${media.label || media.kind}`);
      widget = new Media(media.destination, media.label, media.kind);
      widgetDOM = widget.toDOM(view);
      popup.append(widgetDOM);
      popup.addEventListener('pointerenter', clearTimer, {
        signal: listeners.signal,
      });
      popup.addEventListener('pointerleave', scheduleClose, {
        signal: listeners.signal,
      });
      popup.addEventListener('focusin', clearTimer, {
        signal: listeners.signal,
      });
      popup.addEventListener('focusout', scheduleClose, {
        signal: listeners.signal,
      });
      document.body.append(popup);
      const rect = element.getBoundingClientRect();
      popup.style.left = `${Math.max(
        8,
        Math.min(rect.left, window.innerWidth - 340)
      )}px`;
      popup.style.top = `${Math.max(
        8,
        Math.min(rect.bottom + 4, window.innerHeight - 220)
      )}px`;
    }
    function mediaTarget(event: Event): HTMLElement | undefined {
      const target = event.target;
      return target instanceof Element
        ? (target.closest('.foam-media-link') as HTMLElement | null) ??
            undefined
        : undefined;
    }
    view.contentDOM.addEventListener(
      'pointerover',
      event => {
        const target = mediaTarget(event);
        if (target) show(target);
      },
      { signal: listeners.signal }
    );
    view.contentDOM.addEventListener(
      'pointerout',
      event => {
        if (mediaTarget(event) === anchor) scheduleClose();
      },
      { signal: listeners.signal }
    );
    view.contentDOM.addEventListener(
      'focusin',
      event => {
        const target = mediaTarget(event);
        if (target) show(target);
      },
      { signal: listeners.signal }
    );
    view.contentDOM.addEventListener(
      'focusout',
      event => {
        if (mediaTarget(event) === anchor) scheduleClose();
      },
      { signal: listeners.signal }
    );
    const activate = (event: Event) => {
      const target = mediaTarget(event);
      if (!target || !view.state.selection.main.empty) return;
      const media = linkAt(target);
      if (!media) return;
      event.preventDefault();
      event.stopPropagation();
      void open(media.destination).catch(error => {
        if (anchor === target && popup) {
          const status = document.createElement('span');
          status.className = 'foam-media-status';
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? error.code
              : undefined;
          status.textContent =
            code === 'MEDIA_BUSY'
              ? 'Media is still loading. Try opening it again.'
              : 'Media could not be opened in VS Code.';
          popup.append(status);
        }
      });
    };
    view.contentDOM.addEventListener('click', activate, {
      signal: listeners.signal,
    });
    view.contentDOM.addEventListener(
      'keydown',
      event => {
        if (event.key === 'Enter' && mediaTarget(event)) activate(event);
      },
      { signal: listeners.signal }
    );
    window.addEventListener('blur', close, { signal: listeners.signal });
    return {
      update(update) {
        if (update.docChanged) close();
      },
      destroy() {
        listeners.abort();
        close();
      },
    };
  });
}
