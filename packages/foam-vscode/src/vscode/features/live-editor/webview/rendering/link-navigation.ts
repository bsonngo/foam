import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { TextPosition } from '../../shared/protocol';
import { isDragSelecting } from './drag-selection';

const MAX_CLICK_DRAG_DISTANCE = 4;

export const IGNORED_TARGET_SELECTOR =
  '.foam-note-embed, .foam-math-block, .foam-mermaid, .foam-image, .foam-media, .foam-media-link, .cm-tooltip-autocomplete, button, input, select, textarea';

const EXCLUDED_ANCESTORS = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'CodeText',
  'BlockMath',
  'InlineMath',
  'NoteEmbed',
  'Image',
]);

const SOURCE_WIKILINK = /\[\[([^[\]|\\`\r\n]+)(?:\|([^[\]|\\`\r\n]+))?\]\]/g;

function findSourceModeWikilink(
  state: EditorState,
  pos: number
): { from: number; to: number } | undefined {
  const line = state.doc.lineAt(pos);
  const localPos = pos - line.from;
  SOURCE_WIKILINK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SOURCE_WIKILINK.exec(line.text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (localPos < start || localPos >= end) {
      continue;
    }
    const prev = line.text[start - 1];
    const next = line.text[end];
    if (
      prev === '!' ||
      prev === '[' ||
      next === ']' ||
      next === '(' ||
      (next === '[' && line.text[end + 1] !== '[') ||
      !match[1].trim() ||
      (match[2] !== undefined && !match[2].trim())
    ) {
      continue;
    }
    return { from: line.from + start, to: line.from + end };
  }
  return undefined;
}

export function findNavigableLinkNode(
  state: EditorState,
  pos: number
): { from: number; to: number } | undefined {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let cursor: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
      pos,
      side
    );
    let candidate: { from: number; to: number } | undefined;
    let excluded = false;
    while (cursor) {
      if (EXCLUDED_ANCESTORS.has(cursor.name)) {
        excluded = true;
        break;
      }
      if (
        !candidate &&
        (cursor.name === 'Wikilink' || cursor.name === 'Link') &&
        pos >= cursor.from &&
        pos < cursor.to
      ) {
        candidate = { from: cursor.from, to: cursor.to };
      }
      cursor = cursor.parent;
    }
    if (excluded) {
      return undefined;
    }
    if (candidate) {
      return candidate;
    }
  }
  return findSourceModeWikilink(state, pos);
}

export function offsetToPosition(
  state: EditorState,
  offset: number
): TextPosition {
  const clamped = Math.max(0, Math.min(offset, state.doc.length));
  const line = state.doc.lineAt(clamped);
  return {
    line: line.number - 1,
    character: clamped - line.from,
  };
}

function isLivePreview(view: EditorView): boolean {
  return view.dom.classList.contains('foam-live-preview');
}

function isNavigableGesture(event: MouseEvent, live: boolean): boolean {
  if (event.button !== 0 || event.altKey || event.shiftKey) {
    return false;
  }
  if (live) {
    return !(event.ctrlKey && event.metaKey);
  }
  return event.ctrlKey !== event.metaKey;
}

function isMacPlatform(win: Window | null): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(win?.navigator?.platform ?? '');
}

function hasHoverModifier(
  event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  isMac: boolean
): boolean {
  if (event.altKey || event.shiftKey) {
    return false;
  }
  return isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function isPointInElementRects(
  element: Element,
  x: number,
  y: number
): boolean {
  const rects = Array.from(element.getClientRects()).filter(
    rect => rect.width > 0 || rect.height > 0
  );
  if (rects.length === 0) {
    return true;
  }
  return rects.some(
    rect =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
  );
}

function resolveLinkAtPoint(
  view: EditorView,
  target: EventTarget | null,
  x: number,
  y: number
): { offset: number; position: TextPosition } | undefined {
  if (!(target instanceof Element) || target.closest(IGNORED_TARGET_SELECTOR)) {
    return undefined;
  }
  const nonEditable = target.closest('[contenteditable="false"]');
  if (nonEditable && nonEditable !== view.contentDOM) {
    return undefined;
  }
  const live = isLivePreview(view);
  if (live) {
    const linkEl = target.closest('.foam-wikilink, .foam-link');
    if (!linkEl || !isPointInElementRects(linkEl, x, y)) {
      return undefined;
    }
  }
  const pos = view.posAtCoords({ x, y });
  if (pos === null) {
    return undefined;
  }
  const linkNode = findNavigableLinkNode(view.state, pos);
  if (!linkNode) {
    return undefined;
  }
  const clampedOffset =
    pos >= linkNode.to ? Math.max(linkNode.from, linkNode.to - 1) : pos;
  return {
    offset: clampedOffset,
    position: offsetToPosition(view.state, clampedOffset),
  };
}

export function linkNavigationExtension(
  onOpenLink: (position: TextPosition) => void
) {
  return ViewPlugin.define(view => {
    let pending:
      | {
          x: number;
          y: number;
          offset: number;
          position: TextPosition;
          doc: EditorState['doc'];
          live: boolean;
        }
      | undefined;
    let linkDragAnchor: number | undefined;
    let lastPointer: { x: number; y: number; target: EventTarget } | undefined;
    let modifierHeld = false;
    let altOrShiftHeld = false;
    const doc = view.contentDOM.ownerDocument;
    const win = doc.defaultView;
    const isMac = isMacPlatform(win);
    const listeners = new AbortController();
    const { signal } = listeners;

    const updateHoverCursor = () => {
      const live = isLivePreview(view);
      const eligible = live ? !altOrShiftHeld : modifierHeld;
      const navigable =
        eligible &&
        !isDragSelecting(view.state) &&
        lastPointer !== undefined &&
        resolveLinkAtPoint(
          view,
          lastPointer.target,
          lastPointer.x,
          lastPointer.y
        ) !== undefined;
      view.contentDOM.classList.toggle('foam-link-navigable', navigable);
    };

    const clear = () => {
      pending = undefined;
      linkDragAnchor = undefined;
    };

    const clearAll = () => {
      clear();
      lastPointer = undefined;
      modifierHeld = false;
      altOrShiftHeld = false;
      view.contentDOM.classList.remove('foam-link-navigable');
    };

    view.contentDOM.addEventListener(
      'pointermove',
      event => {
        lastPointer = {
          x: event.clientX,
          y: event.clientY,
          target: event.target ?? view.contentDOM,
        };
        modifierHeld = hasHoverModifier(event, isMac);
        altOrShiftHeld = event.altKey || event.shiftKey;
        if (
          pending &&
          Math.hypot(event.clientX - pending.x, event.clientY - pending.y) >
            MAX_CLICK_DRAG_DISTANCE
        ) {
          linkDragAnchor = pending.offset;
          pending = undefined;
        }
        if (linkDragAnchor !== undefined && event.buttons & 1) {
          const head = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (head !== null) {
            view.dispatch({
              selection: { anchor: linkDragAnchor, head },
            });
          }
        }
        updateHoverCursor();
      },
      { passive: true, signal }
    );

    view.contentDOM.addEventListener(
      'pointerleave',
      () => {
        lastPointer = undefined;
        view.contentDOM.classList.remove('foam-link-navigable');
      },
      { passive: true, signal }
    );

    view.contentDOM.addEventListener(
      'pointerdown',
      event => {
        clear();
        const live = isLivePreview(view);
        if (!isNavigableGesture(event, live) || isDragSelecting(view.state)) {
          return;
        }
        const resolved = resolveLinkAtPoint(
          view,
          event.target,
          event.clientX,
          event.clientY
        );
        if (!resolved) {
          return;
        }
        pending = {
          x: event.clientX,
          y: event.clientY,
          offset: resolved.offset,
          position: resolved.position,
          doc: view.state.doc,
          live,
        };
      },
      { passive: true, signal }
    );

    view.contentDOM.addEventListener(
      'mousedown',
      event => {
        if (
          pending &&
          isNavigableGesture(event, pending.live) &&
          event.detail <= 1 &&
          !isDragSelecting(view.state)
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      { capture: true, signal }
    );

    doc.addEventListener(
      'mouseup',
      event => {
        const candidate = pending;
        clear();
        if (
          !candidate ||
          !isNavigableGesture(event, candidate.live) ||
          event.detail > 1 ||
          isDragSelecting(view.state) ||
          view.state.doc !== candidate.doc
        ) {
          return;
        }
        if (
          Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) >
          MAX_CLICK_DRAG_DISTANCE
        ) {
          return;
        }
        onOpenLink(candidate.position);
      },
      { signal }
    );

    const onKeyChange = (event: KeyboardEvent) => {
      const nextMod = hasHoverModifier(event, isMac);
      const nextAltOrShift = event.altKey || event.shiftKey;
      if (nextMod !== modifierHeld || nextAltOrShift !== altOrShiftHeld) {
        modifierHeld = nextMod;
        altOrShiftHeld = nextAltOrShift;
        updateHoverCursor();
      }
    };
    win?.addEventListener('keydown', onKeyChange, { signal });
    win?.addEventListener('keyup', onKeyChange, { signal });
    doc.addEventListener('pointercancel', clear, { signal });
    win?.addEventListener('blur', clearAll, { signal });

    return {
      destroy() {
        listeners.abort();
        clearAll();
      },
    };
  });
}
