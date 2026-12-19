import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { MediaResourceHandle } from '../media-resources';
import { showImageSyntax } from './image-syntax';

export interface MediaLoader {
  load(destination: string, signal?: AbortSignal): Promise<MediaResourceHandle>;
}

export function mediaWidgetType(loader: MediaLoader) {
  const mounts = new WeakMap<HTMLElement, { dispose(): void }>();
  return class MediaWidget extends WidgetType {
    constructor(
      readonly destination: string,
      readonly label: string,
      readonly kind: 'audio' | 'video',
      readonly source = ''
    ) {
      super();
    }

    eq(other: MediaWidget): boolean {
      return (
        this.destination === other.destination &&
        this.label === other.label &&
        this.kind === other.kind &&
        this.source === other.source
      );
    }

    get estimatedHeight(): number {
      return this.kind === 'video' ? 240 : 56;
    }

    toDOM(view?: EditorView): HTMLElement {
      const wrapper = document.createElement('div');
      wrapper.className = `foam-media-widget foam-${this.kind}-widget`;
      wrapper.contentEditable = 'false';
      const revealSource = () => {
        if (
          !view ||
          !this.source ||
          !wrapper.classList.contains('foam-media-error')
        )
          return;
        const line = view.state.doc.lineAt(view.posAtDOM(wrapper));
        const from = line.from;
        const to = from + this.source.length;
        view.dispatch({
          selection: { anchor: from + Math.min(2, this.source.length) },
          effects: showImageSyntax.of({ from, to }),
        });
        view.focus();
      };
      wrapper.addEventListener('click', revealSource);
      wrapper.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          revealSource();
        }
      });
      const status = document.createElement('span');
      status.className = 'foam-media-status';
      status.setAttribute('role', 'status');
      status.textContent = `Loading ${this.kind}…`;
      wrapper.append(status);
      const abort = new AbortController();
      let resource: MediaResourceHandle | undefined;
      let player: HTMLMediaElement | undefined;
      const mount = {
        dispose() {
          abort.abort();
          player?.pause();
          if (player) {
            player.onerror = null;
            player.onloadedmetadata = null;
            player.removeAttribute('src');
          }
          player?.load();
          resource?.release();
          resource = undefined;
        },
      };
      mounts.set(wrapper, mount);
      const fail = (message: string) => {
        if (abort.signal.aborted) return;
        player?.pause();
        if (player) {
          player.onerror = null;
          player.onloadedmetadata = null;
          player.removeAttribute('src');
        }
        player?.load();
        resource?.release();
        resource = undefined;
        wrapper.replaceChildren(status);
        wrapper.classList.add('foam-media-error');
        status.textContent = message;
        if (this.source) {
          wrapper.tabIndex = 0;
          wrapper.setAttribute('role', 'button');
          wrapper.setAttribute(
            'aria-label',
            `${message} Edit Markdown source.`
          );
        }
        view?.requestMeasure();
      };
      void loader.load(this.destination, abort.signal).then(
        loaded => {
          if (abort.signal.aborted) {
            loaded.release();
            return;
          }
          if ((this.kind === 'video') !== (loaded.mime === 'video/mp4')) {
            loaded.release();
            fail('Media type does not match this embed.');
            return;
          }
          resource = loaded;
          player = document.createElement(this.kind);
          player.controls = true;
          player.preload = 'metadata';
          player.setAttribute('aria-label', this.label || this.kind);
          player.onloadedmetadata = () => {
            if (!abort.signal.aborted) {
              status.remove();
              view?.requestMeasure();
            }
          };
          player.onerror = () => fail('Media cannot be played.');
          wrapper.replaceChildren(player, status);
          player.src = loaded.url;
          view?.requestMeasure();
        },
        error => {
          if (abort.signal.aborted) return;
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? error.code
              : undefined;
          fail(
            code === 'FILE_TOO_LARGE'
              ? 'Media exceeds 5 MiB.'
              : code === 'NOT_FOUND'
              ? 'Media file could not be found.'
              : code === 'UNSUPPORTED_TYPE'
              ? 'Media format is not supported.'
              : code === 'OUTSIDE_WORKSPACE'
              ? 'Media is outside this workspace.'
              : 'Media unavailable.'
          );
        }
      );
      return wrapper;
    }

    destroy(dom: HTMLElement): void {
      mounts.get(dom)?.dispose();
      mounts.delete(dom);
    }

    ignoreEvent(): boolean {
      return true;
    }
  };
}
