import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { ImageResourceHandle } from '../image-resources';
import { CODE_ICON_PATH, createSvgIcon, ZOOM_ICON_PATH } from './icons';
import { showImageSyntax } from './image-syntax';

function iconButton(label: string, shape: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(createSvgIcon(document, shape, '0 0 16 16', 16));
  return button;
}

export interface ImageLoader {
  load(destination: string, signal?: AbortSignal): Promise<ImageResourceHandle>;
}

export function imageFailureMessage(
  destination: string,
  error: unknown
): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  switch (code) {
    case 'NOT_FOUND':
      return /^(?:file:|[a-z]:[\\/]|\\\\)/i.test(destination)
        ? 'Image could not be found.'
        : `"${destination}" could not be found.`;
    case 'OUTSIDE_WORKSPACE':
      return 'Image is outside this workspace.';
    case 'UNSUPPORTED_SCHEME':
      return 'Image source is not supported.';
    case 'UNSUPPORTED_TYPE':
      return 'Image format is not supported.';
    case 'FILE_TOO_LARGE':
      return 'Image exceeds the 1 MiB limit.';
    default:
      return 'Image could not be loaded.';
  }
}

export function imageWidgetType(images: ImageLoader, block = false) {
  // CodeMirror may reuse the DOM with a new WidgetType instance.
  const mounts = new WeakMap<
    HTMLElement,
    {
      syntaxShown: boolean;
      dispose(): void;
    }
  >();
  return class ImageWidget extends WidgetType {
    constructor(
      readonly destination: string,
      readonly alt: string,
      readonly from?: number,
      readonly to?: number,
      readonly syntaxShown = false
    ) {
      super();
    }

    eq(other: ImageWidget): boolean {
      return (
        this.destination === other.destination &&
        this.alt === other.alt &&
        this.from === other.from &&
        this.to === other.to &&
        this.syntaxShown === other.syntaxShown
      );
    }

    get estimatedHeight(): number {
      return block ? 128 : -1;
    }

    updateDOM(
      dom: HTMLElement,
      _view: EditorView,
      previous: ImageWidget
    ): boolean {
      const mount = mounts.get(dom);
      if (
        !mount ||
        previous.from !== this.from ||
        previous.to !== this.to ||
        previous.destination !== this.destination ||
        previous.alt !== this.alt
      ) {
        return false;
      }
      mount.syntaxShown = this.syntaxShown;
      return true;
    }

    toDOM(view?: EditorView): HTMLElement {
      const wrapper = document.createElement('span');
      wrapper.className = block ? 'foam-block-image' : 'foam-inline-image';
      wrapper.contentEditable = 'false';
      wrapper.textContent = 'Loading image…';
      const abort = new AbortController();
      let loaded: ImageResourceHandle | undefined;
      let closeZoom: ((restoreFocus?: boolean) => void) | undefined;
      const mount = {
        syntaxShown: this.syntaxShown,
        dispose() {
          closeZoom?.(false);
          abort.abort();
          loaded?.release();
          loaded = undefined;
        },
      };
      mounts.set(wrapper, mount);
      const revealSource = () => {
        if (!view || this.from === undefined || this.to === undefined) return;
        const length = this.to - this.from;
        const position = view.posAtDOM(wrapper);
        const line = view.state.doc.lineAt(position);
        const from = block
          ? line.from + line.text.length - line.text.trimStart().length
          : position - (mount.syntaxShown ? length : 0);
        view.dispatch({
          selection: { anchor: from + Math.min(2, length) },
          effects: showImageSyntax.of({ from, to: from + length }),
        });
        view.focus();
      };
      wrapper.addEventListener('click', () => {
        if (wrapper.classList.contains('foam-image-error')) revealSource();
      });
      wrapper.addEventListener('keydown', event => {
        if (
          wrapper.classList.contains('foam-image-error') &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault();
          revealSource();
        }
      });
      const toolbar = (resource: ImageResourceHandle, media: HTMLElement) => {
        if (!view || this.from === undefined || this.to === undefined) return;
        const controls = document.createElement('span');
        controls.className = 'foam-image-toolbar';
        const zoom = iconButton('Zoom image', ZOOM_ICON_PATH);
        zoom.addEventListener('click', () => {
          if (closeZoom) return;
          const overlay = document.createElement('div');
          overlay.className = 'foam-image-zoom';
          overlay.setAttribute('role', 'dialog');
          overlay.setAttribute('aria-modal', 'true');
          overlay.setAttribute('aria-label', `Zoomed image: ${this.alt}`);
          const close = document.createElement('button');
          close.type = 'button';
          close.textContent = 'Close';
          close.setAttribute('aria-label', 'Close image zoom');
          const large = document.createElement('img');
          large.alt = this.alt;
          large.src = resource.url;
          large.draggable = false;
          const dismiss = (restoreFocus = true) => {
            document.removeEventListener('keydown', onKeydown);
            overlay.remove();
            closeZoom = undefined;
            if (restoreFocus && zoom.isConnected) zoom.focus();
          };
          const onKeydown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              dismiss();
            }
          };
          close.addEventListener('click', () => dismiss());
          overlay.append(close, large);
          document.body.append(overlay);
          document.addEventListener('keydown', onKeydown);
          closeZoom = dismiss;
          close.focus();
        });
        const syntax = iconButton('Show Syntax', CODE_ICON_PATH);
        syntax.addEventListener('click', revealSource);
        controls.append(zoom, syntax);
        media.append(controls);
      };
      void images.load(this.destination, abort.signal).then(
        resource => {
          if (abort.signal.aborted) {
            resource.release();
            return;
          }
          loaded = resource;
          const media = document.createElement('span');
          media.className = 'foam-image-media';
          const image = document.createElement('img');
          image.alt = this.alt;
          image.draggable = false;
          image.tabIndex = -1;
          image.onload = () => {
            if (!abort.signal.aborted) {
              wrapper.className += ' foam-image-loaded';
              toolbar(resource, media);
              view?.requestMeasure();
            }
          };
          image.onerror = () => {
            if (!abort.signal.aborted) {
              wrapper.className += ' foam-image-error';
              wrapper.tabIndex = 0;
              wrapper.setAttribute('role', 'button');
              wrapper.textContent = 'Image could not be displayed.';
              resource.release();
              loaded = undefined;
              view?.requestMeasure();
            }
          };
          media.append(image);
          wrapper.replaceChildren(media);
          image.src = resource.url;
        },
        error => {
          if (!abort.signal.aborted) {
            wrapper.className += ' foam-image-error';
            wrapper.tabIndex = 0;
            wrapper.setAttribute('role', 'button');
            wrapper.textContent = imageFailureMessage(this.destination, error);
            view?.requestMeasure();
          }
        }
      );
      return wrapper;
    }

    destroy(dom: HTMLElement): void {
      mounts.get(dom)?.dispose();
      mounts.delete(dom);
    }

    ignoreEvent(event: Event): boolean {
      return (
        event.target instanceof Element &&
        !!event.target.closest('.foam-image-toolbar, .foam-image-error')
      );
    }
  };
}
