import type { EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { MarkdownNode } from './decorations';
import { createCalloutIcon } from './icons';
import type { CalloutIconName } from './icons';

export type CalloutTone =
  | 'note'
  | 'info'
  | 'tip'
  | 'success'
  | 'warning'
  | 'danger'
  | 'question'
  | 'abstract'
  | 'example'
  | 'quote';

interface CalloutMeta {
  tone: CalloutTone;
  icon: CalloutIconName;
}

const DEFAULT_CALLOUT: CalloutMeta = { tone: 'note', icon: 'pencil' };

const CALLOUT_TYPES = new Map<string, CalloutMeta>([
  ['note', { tone: 'note', icon: 'pencil' }],
  ['info', { tone: 'info', icon: 'info' }],
  ['todo', { tone: 'info', icon: 'check-circle' }],
  ['tip', { tone: 'tip', icon: 'flame' }],
  ['hint', { tone: 'tip', icon: 'flame' }],
  ['important', { tone: 'tip', icon: 'flame' }],
  ['success', { tone: 'success', icon: 'check-circle' }],
  ['check', { tone: 'success', icon: 'check-circle' }],
  ['done', { tone: 'success', icon: 'check-circle' }],
  ['warning', { tone: 'warning', icon: 'alert-triangle' }],
  ['caution', { tone: 'warning', icon: 'alert-triangle' }],
  ['attention', { tone: 'warning', icon: 'alert-triangle' }],
  ['danger', { tone: 'danger', icon: 'zap' }],
  ['error', { tone: 'danger', icon: 'zap' }],
  ['fail', { tone: 'danger', icon: 'zap' }],
  ['failure', { tone: 'danger', icon: 'zap' }],
  ['missing', { tone: 'danger', icon: 'zap' }],
  ['bug', { tone: 'danger', icon: 'bug' }],
  ['question', { tone: 'question', icon: 'help-circle' }],
  ['help', { tone: 'question', icon: 'help-circle' }],
  ['faq', { tone: 'question', icon: 'help-circle' }],
  ['abstract', { tone: 'abstract', icon: 'clipboard-list' }],
  ['summary', { tone: 'abstract', icon: 'clipboard-list' }],
  ['tldr', { tone: 'abstract', icon: 'clipboard-list' }],
  ['example', { tone: 'example', icon: 'list' }],
  ['quote', { tone: 'quote', icon: 'quote' }],
  ['cite', { tone: 'quote', icon: 'quote' }],
]);

const CALLOUT_HEADER_RE = /^(\s*>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?)([ \t]*)(.*)$/;

export interface CalloutHeader {
  type: string;
  tone: CalloutTone;
  icon: CalloutIconName;
  defaultTitle: string;
  hasCustomTitle: boolean;
  prefixTo: number;
  titleFrom: number;
  titleTo: number;
}

export interface CalloutBlock extends CalloutHeader {
  from: number;
  to: number;
  headerLineFrom: number;
  headerLineTo: number;
  lastLineFrom: number;
}

function formatDefaultTitle(rawType: string): string {
  const normalized = rawType.replace(/[-_]+/g, ' ').trim();
  if (!normalized) {
    return 'Note';
  }
  return normalized[0].toUpperCase() + normalized.slice(1).toLowerCase();
}

export function parseCalloutHeader(
  lineText: string,
  lineFrom = 0
): CalloutHeader | undefined {
  const match = CALLOUT_HEADER_RE.exec(lineText);
  if (!match) {
    return undefined;
  }
  const [, prefix, rawType, , spacing, rest] = match;
  if (rest.length > 0 && spacing.length === 0) {
    return undefined;
  }
  const type = rawType.toLowerCase();
  const meta = CALLOUT_TYPES.get(type) ?? DEFAULT_CALLOUT;
  const hasCustomTitle = rest.trim().length > 0;
  if (!hasCustomTitle) {
    const end = lineFrom + lineText.length;
    return {
      type,
      tone: meta.tone,
      icon: meta.icon,
      defaultTitle: formatDefaultTitle(rawType),
      hasCustomTitle: false,
      prefixTo: end,
      titleFrom: end,
      titleTo: end,
    };
  }
  const prefixTo = lineFrom + prefix.length + spacing.length;
  return {
    type,
    tone: meta.tone,
    icon: meta.icon,
    defaultTitle: formatDefaultTitle(rawType),
    hasCustomTitle: true,
    prefixTo,
    titleFrom: prefixTo,
    titleTo: lineFrom + lineText.length,
  };
}

function hasAncestorCallout(state: EditorState, node: MarkdownNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'Blockquote') {
      const headerLine = state.doc.lineAt(parent.from);
      if (parseCalloutHeader(headerLine.text, headerLine.from)) {
        return true;
      }
    }
  }
  return false;
}

export function readCallout(
  state: EditorState,
  node: MarkdownNode
): CalloutBlock | undefined {
  if (node.name !== 'Blockquote' || hasAncestorCallout(state, node)) {
    return undefined;
  }
  const headerLine = state.doc.lineAt(node.from);
  const parsed = parseCalloutHeader(headerLine.text, headerLine.from);
  if (!parsed) {
    return undefined;
  }
  const lastLine = state.doc.lineAt(
    node.to > node.from ? node.to - 1 : node.from
  );
  return {
    from: node.from,
    to: node.to,
    headerLineFrom: headerLine.from,
    headerLineTo: headerLine.to,
    lastLineFrom: lastLine.from,
    ...parsed,
  };
}

export function findEnclosingCallout(
  state: EditorState,
  node: MarkdownNode
): CalloutBlock | undefined {
  for (let cur: MarkdownNode | null = node; cur; cur = cur.parent) {
    if (cur.name === 'Blockquote') {
      const callout = readCallout(state, cur);
      if (callout) {
        return callout;
      }
    }
  }
  return undefined;
}

export class CalloutTitleWidget extends WidgetType {
  constructor(
    readonly tone: CalloutTone,
    readonly icon: CalloutIconName,
    readonly defaultTitle: string,
    readonly hasCustomTitle: boolean
  ) {
    super();
  }

  eq(other: CalloutTitleWidget): boolean {
    return (
      this.tone === other.tone &&
      this.icon === other.icon &&
      this.defaultTitle === other.defaultTitle &&
      this.hasCustomTitle === other.hasCustomTitle
    );
  }

  toDOM(view?: EditorView): HTMLElement {
    const doc = view?.dom.ownerDocument ?? document;
    const badge = doc.createElement('span');
    badge.className = this.hasCustomTitle
      ? 'foam-callout-title-badge foam-callout-title-badge-icon-only'
      : 'foam-callout-title-badge';
    const iconWrapper = doc.createElement('span');
    iconWrapper.className = 'foam-callout-icon';
    iconWrapper.append(createCalloutIcon(doc, this.icon));
    badge.append(iconWrapper);
    if (!this.hasCustomTitle) {
      const title = doc.createElement('span');
      title.className = 'foam-callout-title-text';
      title.textContent = this.defaultTitle;
      badge.append(title);
    }
    return badge;
  }
}
