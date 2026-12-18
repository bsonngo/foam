import { completionStatus } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { Text } from '@codemirror/state';
import {
  closeHoverTooltip,
  EditorView,
  hasHoverTooltips,
  hoverTooltip,
  ViewPlugin,
} from '@codemirror/view';
import type { Tooltip } from '@codemirror/view';
import type {
  HoverProvideResult,
  TextPosition,
  TextRange,
} from '../shared/protocol';
import { isDragSelecting } from './rendering/drag-selection';
import {
  findNavigableLinkNode,
  IGNORED_TARGET_SELECTOR,
  isPointInElementRects,
  offsetToPosition,
} from './rendering/link-navigation';
import { readMediaLink } from './rendering/media';
import { renderSafeMarkdown } from './rendering/safe-markdown';

export type HoverRequester = (
  position: TextPosition,
  doc: Text,
  signal: AbortSignal
) => Promise<HoverProvideResult | null>;

type OkHoverResult = Extract<HoverProvideResult, { status: 'ok' }>;

const HOVER_DELAY_MS = 300;

function isLivePreview(view: EditorView): boolean {
  return view.dom.classList.contains('foam-live-preview');
}

function positionToOffset(doc: Text, position: TextPosition): number {
  const lineNo = Math.max(1, Math.min(position.line + 1, doc.lines));
  const line = doc.line(lineNo);
  return Math.max(line.from, Math.min(line.from + position.character, line.to));
}

function rangeToOffsets(
  doc: Text,
  range: TextRange
): { from: number; to: number } {
  const from = positionToOffset(doc, range.start);
  const to = Math.max(from, positionToOffset(doc, range.end));
  return { from, to };
}

function isMediaLinkNode(view: EditorView, offset: number): boolean {
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null =
    syntaxTree(view.state).resolveInner(offset, 1);
  while (node && node.name !== 'Link') {
    node = node.parent;
  }
  return node !== null && readMediaLink(view.state, node) !== undefined;
}

function buildHoverDom(doc: Document, result: OkHoverResult): HTMLElement {
  const root = doc.createElement('div');
  root.className = 'foam-hover-tooltip';
  root.setAttribute('role', 'tooltip');
  root.setAttribute('aria-label', result.title);

  const header = doc.createElement('header');
  header.className = 'foam-hover-header';
  const title = doc.createElement('strong');
  title.className = 'foam-hover-title';
  title.textContent = result.title;
  header.append(title);

  if (
    (result.kind === 'note' ||
      result.kind === 'section' ||
      result.kind === 'block' ||
      result.kind === 'media') &&
    result.subtitle
  ) {
    const subtitle = doc.createElement('span');
    subtitle.className = 'foam-hover-subtitle';
    subtitle.textContent = result.subtitle;
    header.append(subtitle);
  }
  root.append(header);

  if (
    result.kind === 'note' ||
    result.kind === 'section' ||
    result.kind === 'block'
  ) {
    if (result.content) {
      const body = doc.createElement('div');
      body.className = 'foam-hover-content';
      renderSafeMarkdown(body, result.content, 'foam-hover-task');
      root.append(body);
    } else if (!result.truncated) {
      const empty = doc.createElement('p');
      empty.className = 'foam-hover-status';
      empty.textContent = 'Empty note.';
      root.append(empty);
    }

    if (result.truncated) {
      const footer = doc.createElement('div');
      footer.className = 'foam-hover-status';
      footer.textContent = result.extraLines
        ? `Preview truncated (+${result.extraLines} lines).`
        : 'Preview truncated.';
      root.append(footer);
    }
  } else if (result.kind === 'ambiguous') {
    const summary = doc.createElement('p');
    summary.className = 'foam-hover-status';
    summary.textContent = `Ambiguous link — matches ${result.totalCandidates} targets:`;
    root.append(summary);

    if (result.candidates.length > 0) {
      const list = doc.createElement('ul');
      list.className = 'foam-hover-candidates';
      for (const candidate of result.candidates) {
        const item = doc.createElement('li');
        item.textContent = candidate;
        list.append(item);
      }
      root.append(list);
    }
  } else if (result.kind === 'missing') {
    const status = doc.createElement('p');
    status.className = 'foam-hover-status';
    status.textContent =
      result.reason === 'fragment'
        ? 'Section or block not found.'
        : 'Note does not exist.';
    root.append(status);
  }

  return root;
}

export function foamHover(requestHover: HoverRequester) {
  let activeView: EditorView | undefined;
  let lastPointer:
    | { x: number; y: number; target: EventTarget | null; buttons: number }
    | undefined;
  let activeAbort: AbortController | undefined;
  let currentGeneration = 0;
  let disposed = false;

  const abortPending = () => {
    currentGeneration++;
    activeAbort?.abort();
    activeAbort = undefined;
  };

  const tooltipExt = hoverTooltip(
    async (view, pos): Promise<Tooltip | null> => {
      if (
        disposed ||
        isDragSelecting(view.state) ||
        completionStatus(view.state) !== null ||
        !lastPointer ||
        lastPointer.buttons !== 0
      ) {
        return null;
      }

      const target = lastPointer.target;
      if (
        !(target instanceof Element) ||
        !view.contentDOM.contains(target) ||
        target.closest(IGNORED_TARGET_SELECTOR)
      ) {
        return null;
      }
      const nonEditable = target.closest('[contenteditable="false"]');
      if (nonEditable && nonEditable !== view.contentDOM) {
        return null;
      }

      const capturedLive = isLivePreview(view);
      if (capturedLive) {
        const linkEl = target.closest('.foam-wikilink, .foam-link');
        if (
          !linkEl ||
          !isPointInElementRects(linkEl, lastPointer.x, lastPointer.y)
        ) {
          return null;
        }
      }

      const linkNode = findNavigableLinkNode(view.state, pos);
      if (!linkNode || isMediaLinkNode(view, linkNode.from)) {
        return null;
      }

      const clampedOffset =
        pos >= linkNode.to ? Math.max(linkNode.from, linkNode.to - 1) : pos;
      const position = offsetToPosition(view.state, clampedOffset);

      abortPending();
      const controller = new AbortController();
      activeAbort = controller;
      const generation = currentGeneration;
      const capturedDoc = view.state.doc;

      let result: HoverProvideResult | null;
      try {
        result = await requestHover(position, capturedDoc, controller.signal);
      } catch {
        return null;
      } finally {
        if (activeAbort === controller) {
          activeAbort = undefined;
        }
      }

      if (
        disposed ||
        controller.signal.aborted ||
        generation !== currentGeneration ||
        !view.state.doc.eq(capturedDoc) ||
        isLivePreview(view) !== capturedLive ||
        isDragSelecting(view.state) ||
        completionStatus(view.state) !== null ||
        lastPointer?.buttons !== 0
      ) {
        return null;
      }

      if (!result || result.status !== 'ok') {
        return null;
      }

      const { from, to } = rangeToOffsets(capturedDoc, result.range);
      return {
        pos: from,
        end: to,
        above: false,
        create: () => ({
          dom: buildHoverDom(view.dom.ownerDocument, result),
          destroy() {},
        }),
      };
    },
    {
      hoverTime: HOVER_DELAY_MS,
      hideOnChange: true,
      hideOn: tr =>
        isDragSelecting(tr.state) || completionStatus(tr.state) !== null,
    }
  );

  const closeTooltip = () => {
    const view = activeView;
    if (!view || disposed) return;
    if (hasHoverTooltips(view.state)) {
      view.dispatch({ effects: closeHoverTooltip(tooltipExt) });
    }
  };

  const lifecyclePlugin = ViewPlugin.define(view => {
    activeView = view;
    disposed = false;
    let lastLive = isLivePreview(view);
    const doc = view.dom.ownerDocument;
    const win = doc.defaultView;
    const listeners = new AbortController();
    const { signal } = listeners;

    view.dom.addEventListener(
      'mousemove',
      event => {
        lastPointer = {
          x: event.clientX,
          y: event.clientY,
          target: event.target,
          buttons: event.buttons,
        };
        if (event.buttons !== 0) {
          abortPending();
          closeTooltip();
        }
      },
      { passive: true, capture: true, signal }
    );

    view.dom.addEventListener(
      'pointerdown',
      event => {
        if (
          event.target instanceof Element &&
          event.target.closest('.foam-hover-tooltip')
        ) {
          return;
        }
        abortPending();
        closeTooltip();
      },
      { passive: true, capture: true, signal }
    );

    view.dom.addEventListener(
      'mouseleave',
      event => {
        const related = event.relatedTarget;
        if (
          related instanceof Element &&
          related.closest('.foam-hover-tooltip')
        ) {
          return;
        }
        abortPending();
      },
      { signal }
    );

    view.scrollDOM.addEventListener(
      'scroll',
      event => {
        if (
          event.target instanceof Element &&
          event.target.closest('.foam-hover-tooltip')
        ) {
          return;
        }
        abortPending();
        closeTooltip();
      },
      { passive: true, signal }
    );

    doc.addEventListener(
      'keydown',
      event => {
        if (event.key === 'Escape') {
          abortPending();
          closeTooltip();
        }
      },
      { capture: true, signal }
    );

    win?.addEventListener(
      'blur',
      () => {
        abortPending();
        closeTooltip();
      },
      { signal }
    );

    return {
      update(update) {
        const currentLive = isLivePreview(update.view);
        const reconfigured = update.transactions.some(tr => tr.reconfigured);
        if (
          update.docChanged ||
          (reconfigured && currentLive !== lastLive) ||
          isDragSelecting(update.state) ||
          completionStatus(update.state) !== null
        ) {
          lastLive = currentLive;
          abortPending();
          if (hasHoverTooltips(update.state)) {
            queueMicrotask(closeTooltip);
          }
          return;
        }
        lastLive = currentLive;
      },
      destroy() {
        disposed = true;
        abortPending();
        listeners.abort();
        if (activeView === view) {
          activeView = undefined;
        }
      },
    };
  });

  return [tooltipExt, lifecyclePlugin];
}
