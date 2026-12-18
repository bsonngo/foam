import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';

export const setDragSelecting = StateEffect.define<boolean>();

export const dragSelectingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setDragSelecting)) {
        next = effect.value;
      }
    }
    return next;
  },
});

export function isDragSelecting(state: EditorState): boolean {
  return state.field(dragSelectingField, false) ?? false;
}

const INTERACTIVE_TARGET_SELECTOR =
  'button, a, input, select, textarea, label, audio, video, [draggable="true"]';

const dragSelectionLifecycle = ViewPlugin.define(view => {
  const content = view.contentDOM;
  const doc = content.ownerDocument;
  const win = doc.defaultView;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };

  let activePointerId: number | undefined;
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let disposed = false;

  function syncState(next: boolean): void {
    if (disposed || isDragSelecting(view.state) === next) {
      return;
    }
    view.dispatch({ effects: setDragSelecting.of(next) });
  }

  function endDrag(): void {
    activePointerId = undefined;
    if (dragging) {
      dragging = false;
      syncState(false);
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
      endDrag();
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(INTERACTIVE_TARGET_SELECTOR)
      ) {
        return;
      }
      activePointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
    },
    options
  );

  doc.addEventListener(
    'pointermove',
    event => {
      if (
        activePointerId === undefined ||
        event.pointerId !== activePointerId
      ) {
        return;
      }
      if (!(event.buttons & 1)) {
        endDrag();
        return;
      }
      if (!dragging && (event.clientX !== startX || event.clientY !== startY)) {
        dragging = true;
        syncState(true);
      }
    },
    { ...options, capture: true }
  );

  const onPointerEnd = (event: PointerEvent) => {
    if (activePointerId !== undefined && event.pointerId === activePointerId) {
      endDrag();
    }
  };
  doc.addEventListener('pointerup', onPointerEnd, {
    ...options,
    capture: true,
  });
  doc.addEventListener('pointercancel', onPointerEnd, {
    ...options,
    capture: true,
  });
  content.addEventListener('lostpointercapture', onPointerEnd, options);

  win?.addEventListener(
    'mouseup',
    event => {
      if (activePointerId !== undefined && event.button === 0) {
        endDrag();
      }
    },
    { ...options, capture: true }
  );
  win?.addEventListener('blur', endDrag, options);
  content.addEventListener('blur', endDrag, options);

  return {
    destroy() {
      disposed = true;
      listeners.abort();
      activePointerId = undefined;
      dragging = false;
    },
  };
});

export const dragSelectionExtension = [
  dragSelectingField,
  dragSelectionLifecycle,
];
