import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { MarkdownNode } from './decorations';
import { CODE_ICON_PATH, createSvgIcon } from './icons';

export const MAX_MERMAID_SOURCE_LENGTH = 16384;

export interface MermaidBlockSpan {
  from: number;
  to: number;
  code: string;
  identity?: number;
}

export interface MermaidSourceRange {
  from: number;
  to: number;
}

export const showMermaidSource = StateEffect.define<MermaidSourceRange>();
export const hideMermaidSource = StateEffect.define<void>();

export const mermaidSourceState = StateField.define<
  readonly MermaidSourceRange[]
>({
  create: () => [],
  update(value, transaction) {
    let ranges = transaction.docChanged
      ? value.map(range => ({
          from: transaction.changes.mapPos(range.from, 1),
          to: transaction.changes.mapPos(range.to, -1),
        }))
      : [...value];

    let explicitEffect = false;
    for (const effect of transaction.effects) {
      if (effect.is(showMermaidSource)) {
        explicitEffect = true;
        ranges = [effect.value];
      } else if (effect.is(hideMermaidSource)) {
        explicitEffect = true;
        ranges = [];
      }
    }

    if (!explicitEffect && transaction.selection) {
      ranges = ranges.filter(range =>
        transaction.newSelection.ranges.some(selection =>
          selection.empty
            ? selection.from > range.from && selection.from < range.to
            : selection.from < range.to && selection.to > range.from
        )
      );
    }
    return ranges;
  },
});

export function isMermaidSourceShown(
  state: EditorState,
  from: number,
  to: number
): boolean {
  return (
    state
      .field(mermaidSourceState, false)
      ?.some(range => range.from === from && range.to === to) ?? false
  );
}

export function mermaidSelectionIntersects(
  state: EditorState,
  { from, to }: { from: number; to: number }
): boolean {
  return state.selection.ranges.some(range =>
    range.empty
      ? range.from > from && range.from < to
      : range.from < to && range.to > from
  );
}

export function readMermaidBlock(
  state: EditorState,
  node: MarkdownNode
): MermaidBlockSpan | undefined {
  if (node.name !== 'FencedCode') {
    return undefined;
  }
  const info = node.getChild('CodeInfo');
  if (!info) {
    return undefined;
  }
  const language = state
    .sliceDoc(info.from, info.to)
    .trim()
    .match(/^\S+/)?.[0]
    ?.toLowerCase();
  if (language !== 'mermaid') {
    return undefined;
  }
  const marks = node.getChildren('CodeMark');
  if (marks.length < 2) {
    return undefined;
  }
  const openLine = state.doc.lineAt(marks[0].from);
  const closeMark = marks[marks.length - 1];
  const closeLine = state.doc.lineAt(closeMark.from);
  if (closeLine.from <= openLine.from || closeMark.to < node.to) {
    return undefined;
  }
  const contentFrom = openLine.to + 1;
  const contentTo = closeLine.from;
  if (contentFrom >= contentTo) {
    return undefined;
  }
  const code = state.doc.sliceString(contentFrom, contentTo).trim();
  if (!code) {
    return undefined;
  }
  return {
    from: node.from,
    to: node.to,
    code,
  };
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const FRAGMENT_URL_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const CSS_URL_RE = /url\s*\(/gi;
const UNSAFE_CSS_RE =
  /(?:expression\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|data\s*:)/i;
const CSS_SCOPE = '.foam-mermaid-svg';
const SVG_ID_RE = /[A-Za-z_][A-Za-z0-9_.:-]*/;

type SvgIdMap = ReadonlyMap<string, string>;

let nextSvgScopeId = 0;

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'style',
  'title',
  'desc',
  'symbol',
  'use',
  'marker',
  'pattern',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'filter',
  'fedropshadow',
  'fegaussianblur',
  'feoffset',
  'femerge',
  'femergenode',
  'fecolormatrix',
  'fecomposite',
  'feblend',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'switch',
]);

const URL_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'poster',
  'data',
]);

const SAFE_SVG_ATTRIBUTES = new Set([
  'id',
  'class',
  'role',
  'style',
  'width',
  'height',
  'viewbox',
  'preserveaspectratio',
  'version',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'visibility',
  'display',
  'transform',
  'clip-path',
  'clip-rule',
  'mask',
  'filter',
  'overflow',
  'shape-rendering',
  'vector-effect',
  'color-interpolation',
  'color-interpolation-filters',
  'd',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'points',
  'offset',
  'stop-color',
  'stop-opacity',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'patternunits',
  'patterncontentunits',
  'patterntransform',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'clippathunits',
  'maskunits',
  'maskcontentunits',
  'filterunits',
  'primitiveunits',
  'result',
  'in',
  'in2',
  'operator',
  'k1',
  'k2',
  'k3',
  'k4',
  'stddeviation',
  'dx',
  'dy',
  'flood-color',
  'flood-opacity',
  'values',
  'attributename',
  'dur',
  'repeatcount',
  'begin',
  'end',
  'tabindex',
  'focusable',
  'xmlns',
  'xmlns:xlink',
  'xml:space',
]);

export function isSafeSvgFragmentUrl(value: string): boolean {
  return FRAGMENT_URL_RE.test(value.trim());
}

function matchingBrace(text: string, open: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index;
  }
  return -1;
}

function sanitizeCssUrls(cssText: string): string | null {
  if (cssText.includes('\\')) return null;
  let result = '';
  let cursor = 0;
  for (const match of cssText.matchAll(CSS_URL_RE)) {
    const start = match.index ?? 0;
    let index = start + match[0].length;
    while (/\s/.test(cssText[index] ?? '')) index++;
    const quote =
      cssText[index] === '"' || cssText[index] === "'" ? cssText[index++] : '';
    const valueStart = index;
    while (
      index < cssText.length &&
      (quote ? cssText[index] !== quote : cssText[index] !== ')')
    ) {
      index++;
    }
    if (index >= cssText.length || (quote && cssText[index + 1] !== ')')) {
      return null;
    }
    const value = cssText.slice(valueStart, index).trim();
    if (quote) index++;
    while (/\s/.test(cssText[index] ?? '')) index++;
    if (cssText[index] !== ')') return null;
    result += cssText.slice(cursor, start);
    result += isSafeSvgFragmentUrl(value)
      ? 'url(#' + value.slice(1) + ')'
      : 'none';
    cursor = index + 1;
  }
  return result + cssText.slice(cursor);
}

function rewriteKnownSvgIds(cssText: string, idMap?: SvgIdMap): string {
  if (!idMap || idMap.size === 0) return cssText;
  return cssText.replace(/#([A-Za-z_][A-Za-z0-9_.:-]*)/g, (match, id) => {
    const rewritten = idMap.get(id);
    return rewritten ? '#' + rewritten : match;
  });
}

function rewriteLocalSvgReferences(value: string, idMap?: SvgIdMap): string {
  if (!idMap || idMap.size === 0) return value;
  let rewritten = value.replace(
    /url\(\s*#([A-Za-z_][A-Za-z0-9_.:-]*)\s*\)/gi,
    (match, id) => {
      const mapped = idMap.get(id);
      return mapped ? 'url(#' + mapped + ')' : match;
    }
  );
  const fragment = rewritten.trim();
  if (fragment.startsWith('#') && SVG_ID_RE.test(fragment.slice(1))) {
    const mapped = idMap.get(fragment.slice(1));
    if (mapped) rewritten = rewritten.replace(fragment, '#' + mapped);
  }
  return rewritten;
}

function rewriteKeyframeReferences(
  cssText: string,
  keyframeMap?: ReadonlyMap<string, string>
): string {
  if (!keyframeMap || keyframeMap.size === 0) return cssText;
  let rewritten = cssText;
  for (const [name, replacement] of keyframeMap) {
    rewritten = rewritten.replace(
      new RegExp(
        '\\b' + name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\b',
        'g'
      ),
      replacement
    );
  }
  return rewritten;
}

function splitCssSelectors(header: string): string[] | null {
  const selectors: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < header.length; index++) {
    const char = header[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) {
      selectors.push(header.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (quote || depth !== 0) return null;
  selectors.push(header.slice(start).trim());
  return selectors.every(Boolean) ? selectors : null;
}

function scopeCssSelector(
  selector: string,
  scopeSelector: string,
  rootId?: string
): string {
  const rootPrefix = rootId ? '#' + rootId : '';
  const rootSuffix = rootPrefix ? selector.slice(rootPrefix.length) : '';
  if (
    rootPrefix &&
    selector.startsWith(rootPrefix) &&
    (rootSuffix === '' || /^[\s>+~.#:[*]/.test(rootSuffix))
  ) {
    return scopeSelector + selector.slice(rootPrefix.length);
  }
  const rootPseudoSuffix = selector.slice(':root'.length);
  if (
    selector.startsWith(':root') &&
    (rootPseudoSuffix === '' || /^[\s>+~.#:[*]/.test(rootPseudoSuffix))
  ) {
    return scopeSelector + rootPseudoSuffix;
  }
  if (/^svg(?=[.#:[\s>+~*]|$)/i.test(selector)) {
    return scopeSelector + selector.slice(3);
  }
  return scopeSelector + ' ' + selector;
}

function sanitizeCssRules(
  cssText: string,
  scopeSelector: string,
  rootId?: string,
  keyframes = false,
  keyframeMap?: ReadonlyMap<string, string>,
  idMap?: SvgIdMap
): string | null {
  const result: string[] = [];
  let cursor = 0;
  while (cursor < cssText.length) {
    while (/\s/.test(cssText[cursor] ?? '')) cursor++;
    if (cursor >= cssText.length) break;
    const open = cssText.indexOf('{', cursor);
    if (open < 0) return null;
    const close = matchingBrace(cssText, open);
    if (close < 0) return null;
    const header = cssText.slice(cursor, open).trim();
    const body = cssText.slice(open + 1, close);
    if (header.startsWith('@')) {
      const keyframe = header.match(/^@keyframes\s+([A-Za-z_][\w-]*)$/i);
      if (
        !keyframe ||
        !['dash', 'edge-animation-frame'].includes(keyframe[1])
      ) {
        return null;
      }
      const keyframeName = keyframeMap?.get(keyframe[1]) ?? keyframe[1];
      const nested = sanitizeCssRules(
        body,
        scopeSelector,
        rootId,
        true,
        keyframeMap,
        idMap
      );
      if (nested === null) return null;
      result.push('@keyframes ' + keyframeName + '{' + nested + '}');
    } else {
      const selectors = splitCssSelectors(rewriteKnownSvgIds(header, idMap));
      const sanitizedDeclarations = sanitizeCssUrls(
        rewriteLocalSvgReferences(body, idMap)
      );
      const declarations =
        sanitizedDeclarations === null
          ? null
          : rewriteKeyframeReferences(sanitizedDeclarations, keyframeMap);
      if (
        !selectors ||
        declarations === null ||
        UNSAFE_CSS_RE.test(declarations) ||
        declarations.includes('@') ||
        /[{};]/.test(header)
      ) {
        return null;
      }
      const safeSelectors = keyframes
        ? selectors
        : selectors.map(selector =>
            scopeCssSelector(selector, scopeSelector, rootId)
          );
      result.push(safeSelectors.join(',') + '{' + declarations + '}');
    }
    cursor = close + 1;
  }
  return result.join('');
}

export function sanitizeSvgCss(
  cssText: string,
  scopeSelector = CSS_SCOPE,
  rootId?: string,
  idMap?: SvgIdMap,
  keyframeMap?: ReadonlyMap<string, string>
): string {
  if (!cssText) return '';
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  if (withoutComments.includes('/*')) return '';
  return (
    sanitizeCssRules(
      withoutComments,
      scopeSelector,
      rootId,
      false,
      keyframeMap,
      idMap
    ) ?? ''
  );
}

function isAllowedSvgAttribute(element: Element, attr: Attr): boolean {
  const name = attr.name.toLowerCase();
  const localName = (attr.localName || name).toLowerCase();
  if (name.startsWith('on') || name === 'srcdoc' || localName === 'base') {
    return false;
  }
  if (
    attr.namespaceURI &&
    attr.namespaceURI !== SVG_NAMESPACE &&
    attr.namespaceURI !== XLINK_NAMESPACE &&
    attr.namespaceURI !== XML_NAMESPACE &&
    attr.namespaceURI !== XMLNS_NAMESPACE
  ) {
    return false;
  }
  if (
    URL_ATTRIBUTES.has(name) ||
    (localName === 'href' &&
      (!attr.namespaceURI || attr.namespaceURI === XLINK_NAMESPACE))
  ) {
    return isSafeSvgFragmentUrl(attr.value);
  }
  if (name.startsWith('aria-') || name.startsWith('data-')) return true;
  if (
    (name === 'xmlns' || name === 'xmlns:xlink') &&
    (!attr.namespaceURI || attr.namespaceURI === XMLNS_NAMESPACE)
  ) {
    return element.tagName.toLowerCase() === 'svg';
  }
  if (name === 'xml:space' && attr.namespaceURI === XML_NAMESPACE) {
    return true;
  }
  return SAFE_SVG_ATTRIBUTES.has(name);
}

export function sanitizeSvgElement(
  element: Element,
  scopeSelector = CSS_SCOPE,
  rootId?: string,
  idMap?: SvgIdMap,
  keyframeMap?: ReadonlyMap<string, string>
): void {
  const children = Array.from(element.children);
  for (const child of children) {
    const tag = child.tagName.toLowerCase();
    if (
      !ALLOWED_SVG_TAGS.has(tag) ||
      (child.namespaceURI && child.namespaceURI !== SVG_NAMESPACE)
    ) {
      child.remove();
      continue;
    }
    sanitizeSvgElement(child, scopeSelector, rootId, idMap, keyframeMap);
  }

  for (const attr of Array.from(element.attributes)) {
    if (!isAllowedSvgAttribute(element, attr)) {
      element.removeAttribute(attr.name);
      continue;
    }
    CSS_URL_RE.lastIndex = 0;
    const hasCssUrl = CSS_URL_RE.test(attr.value);
    CSS_URL_RE.lastIndex = 0;
    if (hasCssUrl && attr.name.toLowerCase() !== 'style') {
      const rewrittenValue = rewriteLocalSvgReferences(attr.value, idMap);
      const sanitizedValue = sanitizeCssUrls(rewrittenValue);
      if (sanitizedValue === null) {
        element.removeAttribute(attr.name);
        continue;
      }
      element.setAttribute(attr.name, sanitizedValue);
    } else if (attr.name.toLowerCase() !== 'style') {
      const rewrittenValue = rewriteLocalSvgReferences(attr.value, idMap);
      if (rewrittenValue !== attr.value) {
        element.setAttribute(attr.name, rewrittenValue);
      }
    }
    if (attr.name.toLowerCase() === 'style') {
      const sanitized = sanitizeSvgCss(
        element.tagName.toLowerCase() + '{' + attr.value + '}',
        scopeSelector,
        rootId,
        idMap,
        keyframeMap
      );
      if (sanitized) {
        element.setAttribute(
          attr.name,
          sanitized.slice(sanitized.indexOf('{') + 1, -1)
        );
      } else {
        element.removeAttribute(attr.name);
      }
    }
  }

  if (element.tagName.toLowerCase() === 'style') {
    element.textContent = sanitizeSvgCss(
      element.textContent ?? '',
      scopeSelector,
      rootId,
      idMap,
      keyframeMap
    );
  }
}

function createSvgIdMap(
  root: Element,
  scopeId: string
): { elements: Element[]; idMap: Map<string, string> } | null {
  const elements = [root, ...Array.from(root.querySelectorAll('[id]'))];
  const idMap = new Map<string, string>();
  for (const element of elements) {
    const id = element.getAttribute('id');
    if (!id) continue;
    if (idMap.has(id)) return null;
    idMap.set(id, scopeId + '-' + idMap.size);
  }
  return { elements, idMap };
}

export function sanitizeMermaidSvg(
  svgText: string,
  doc: Document
): SVGSVGElement | null {
  if (typeof DOMParser === 'undefined') {
    return null;
  }
  const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) {
    return null;
  }
  const root = parsed.documentElement;
  if (
    !root ||
    root.tagName.toLowerCase() !== 'svg' ||
    root.namespaceURI !== SVG_NAMESPACE
  ) {
    return null;
  }
  const originalRootId = root.getAttribute('id') ?? undefined;
  const scopeId = 'foam-mermaid-svg-' + ++nextSvgScopeId;
  const idState = createSvgIdMap(root, scopeId);
  if (!idState) return null;
  for (const element of idState.elements) {
    const id = element.getAttribute('id');
    const rewritten = id ? idState.idMap.get(id) : undefined;
    if (rewritten) element.setAttribute('id', rewritten);
  }
  const existingClass = root.getAttribute('class');
  const scopeSelector = CSS_SCOPE + '.' + scopeId;
  const keyframeMap = new Map([
    ['dash', scopeId + '-dash'],
    ['edge-animation-frame', scopeId + '-edge-animation-frame'],
  ]);
  root.setAttribute(
    'class',
    [existingClass, CSS_SCOPE.slice(1), scopeId].filter(Boolean).join(' ')
  );
  sanitizeSvgElement(
    root,
    scopeSelector,
    originalRootId ? idState.idMap.get(originalRootId) : undefined,
    idState.idMap,
    keyframeMap
  );
  return doc.importNode(root, true) as unknown as SVGSVGElement;
}

export type MermaidRenderer = (
  id: string,
  code: string,
  isDark: boolean,
  signal?: AbortSignal
) => Promise<{ svg: string }>;

const MAX_MERMAID_ERROR_LINE_LENGTH = 240;
const MAX_MERMAID_EXPECTATIONS = 4;

function errorMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim()) {
    return error;
  }
  return undefined;
}

function shortenErrorLine(line: string): string {
  if (line.length <= MAX_MERMAID_ERROR_LINE_LENGTH) {
    return line;
  }
  return `${line.slice(0, MAX_MERMAID_ERROR_LINE_LENGTH - 1)}…`;
}

function shortenExpectations(line: string): string {
  const match = line.match(/^(\s*Expecting\s+)(.+?)(,\s*got\s+.+)$/i);
  if (!match) {
    return shortenErrorLine(line);
  }
  const expectations = match[2]
    .split(/,\s*(?=(?:'[^']*'|"[^"]*"|[^'"]*$))/)
    .map(token => token.trim())
    .filter(Boolean);
  if (expectations.length <= MAX_MERMAID_EXPECTATIONS) {
    return shortenErrorLine(line);
  }
  return `${match[1]}${expectations
    .slice(0, MAX_MERMAID_EXPECTATIONS)
    .join(', ')}, …${match[3]}`;
}

export function formatMermaidError(error: unknown, source?: string): string {
  const message = errorMessage(error);
  if (!message) {
    return 'Invalid Mermaid\n\nEdit the Mermaid source to fix this diagram.';
  }

  const lines = message.replace(/\r/g, '').split('\n');
  const parseErrorIndex = lines.findIndex(line =>
    /^\s*Parse error on line \d+:/i.test(line)
  );
  if (parseErrorIndex < 0) {
    const genericLines = message
      .trim()
      .split('\n')
      .filter(line => line.trim())
      .slice(0, 3)
      .map(shortenErrorLine);
    return `Invalid Mermaid\n\n${genericLines.join('\n')}`;
  }

  const result = [lines[parseErrorIndex].trim()];
  const details = lines.slice(parseErrorIndex + 1);
  let foundExpectation = false;
  for (const detail of details) {
    const trimmed = detail.trimEnd();
    if (!trimmed) {
      continue;
    }
    const shortened = /^\s*Expecting\b/i.test(trimmed)
      ? shortenExpectations(trimmed)
      : shortenErrorLine(trimmed);
    result.push(shortened);
    if (/^\s*(Expecting|Unexpected)\b/i.test(trimmed)) {
      foundExpectation = true;
      break;
    }
    if (result.length >= 5) {
      break;
    }
  }

  if (result.length === 1 && source) {
    const lineNumber = Number(
      lines[parseErrorIndex].match(/line\s+(\d+)/i)?.[1]
    );
    const sourceLine = source.split(/\r?\n/)[lineNumber - 1];
    if (sourceLine) {
      result.push(shortenErrorLine(sourceLine));
    }
  }

  if (!foundExpectation && result.length === 1) {
    result.push('Edit the Mermaid source to fix this diagram.');
  }
  return `Invalid Mermaid\n\n${result.join('\n')}`;
}

let nextDiagramId = 0;
const themeSubscriptions = new WeakMap<
  Document,
  { listeners: Set<() => void>; observer: MutationObserver }
>();
interface MermaidRenderState {
  cancelled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
  renderController?: AbortController;
  generation: number;
}

function subscribeToTheme(doc: Document, listener: () => void): () => void {
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer || !doc.body) return () => {};
  let subscription = themeSubscriptions.get(doc);
  if (!subscription) {
    const listeners = new Set<() => void>();
    const observer = new Observer(() => {
      for (const notify of listeners) notify();
    });
    observer.observe(doc.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
    subscription = { listeners, observer };
    themeSubscriptions.set(doc, subscription);
  }
  subscription.listeners.add(listener);
  return () => {
    subscription?.listeners.delete(listener);
    if (subscription?.listeners.size === 0) {
      subscription.observer.disconnect();
      themeSubscriptions.delete(doc);
    }
  };
}

function isDarkTheme(doc: Document): boolean {
  return (
    doc.body?.classList.contains('vscode-dark') ||
    doc.body?.classList.contains('vscode-high-contrast') ||
    false
  );
}

const unavailableMermaidRenderer: MermaidRenderer = async () => {
  throw new Error('Mermaid renderer is unavailable');
};

export class MermaidWidget extends WidgetType {
  private readonly activeRenders = new WeakMap<
    HTMLElement,
    MermaidRenderState
  >();

  constructor(
    readonly code: string,
    readonly sourceFrom?: number,
    readonly sourceTo?: number,
    readonly renderer: MermaidRenderer = unavailableMermaidRenderer,
    readonly delayRender = false,
    readonly identity?: number
  ) {
    super();
  }

  eq(other: MermaidWidget): boolean {
    return (
      this.code === other.code &&
      this.renderer === other.renderer &&
      this.sourceFrom === other.sourceFrom &&
      this.sourceTo === other.sourceTo &&
      (this.identity !== undefined || other.identity !== undefined
        ? this.identity === other.identity
        : true) &&
      (this.sourceFrom === undefined) === (other.sourceFrom === undefined)
    );
  }

  updateDOM(_dom: HTMLElement): boolean {
    return false;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const container = doc.createElement('div');
    container.className = 'foam-mermaid';
    container.contentEditable = 'false';

    const panel = doc.createElement('div');
    panel.className = 'foam-mermaid-panel';
    container.append(panel);

    const diagram = doc.createElement('div');
    diagram.className = 'foam-mermaid-diagram foam-mermaid-status';
    diagram.setAttribute('role', 'status');
    diagram.textContent = 'Rendering diagram...';
    panel.append(diagram);

    if (this.sourceFrom !== undefined && this.sourceTo !== undefined) {
      const sourceButton = doc.createElement('button');
      const sourceRange = {
        from: this.sourceFrom,
        to: this.sourceTo,
      };
      sourceButton.type = 'button';
      sourceButton.className = 'foam-mermaid-source-button';
      sourceButton.append(createSvgIcon(doc, CODE_ICON_PATH));
      sourceButton.title = 'Show Syntax';
      sourceButton.setAttribute('aria-label', 'Show Syntax');
      sourceButton.addEventListener('mousedown', event => {
        event.stopPropagation();
      });
      sourceButton.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const openLine = view.state.doc.lineAt(sourceRange.from);
        const anchor = Math.min(openLine.to + 1, view.state.doc.length);
        view.dispatch({
          effects: showMermaidSource.of({
            from: sourceRange.from,
            to: sourceRange.to!,
          }),
          selection: { anchor },
        });
        view.focus();
      });
      panel.append(sourceButton);
    }

    container.addEventListener('mousedown', event => {
      if (
        !(event instanceof MouseEvent) ||
        event.button !== 0 ||
        !view.contentDOM.contains(container)
      ) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest('.foam-mermaid-source-button')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    });

    const renderState: MermaidRenderState = { cancelled: false, generation: 0 };
    this.activeRenders.set(container, renderState);
    const render = () => {
      if (renderState.timer !== undefined) {
        clearTimeout(renderState.timer);
        renderState.timer = undefined;
      }
      if (!renderState.cancelled) {
        renderState.renderController?.abort();
        const controller = new AbortController();
        renderState.renderController = controller;
        void this.renderInto(
          container,
          diagram,
          renderState,
          doc,
          view,
          controller.signal
        );
      }
    };
    let lastTheme = isDarkTheme(doc);
    const unsubscribe = subscribeToTheme(doc, () => {
      const nextTheme = isDarkTheme(doc);
      if (nextTheme !== lastTheme) {
        lastTheme = nextTheme;
        render();
      }
    });
    renderState.unsubscribe = unsubscribe;
    if (this.delayRender) {
      renderState.timer = setTimeout(render, 175);
    } else {
      render();
    }

    return container;
  }

  private async renderInto(
    container: HTMLElement,
    diagram: HTMLElement,
    renderState: MermaidRenderState,
    doc: Document,
    view: EditorView,
    signal: AbortSignal
  ): Promise<void> {
    const generation = ++renderState.generation;
    if (this.code.length > MAX_MERMAID_SOURCE_LENGTH) {
      diagram.classList.remove('foam-mermaid-status');
      diagram.classList.add('foam-mermaid-error');
      diagram.textContent = `Mermaid diagram exceeds ${MAX_MERMAID_SOURCE_LENGTH} characters`;
      view.requestMeasure();
      return;
    }

    const isDark = isDarkTheme(doc);
    const diagramId = `foam-mermaid-${++nextDiagramId}`;

    try {
      const { svg } = await this.renderer(diagramId, this.code, isDark, signal);
      if (
        renderState.cancelled ||
        generation !== renderState.generation ||
        !container.isConnected
      ) {
        return;
      }
      const sanitized = sanitizeMermaidSvg(svg, doc);
      if (!sanitized) {
        throw new Error('Invalid or unsafe Mermaid SVG output');
      }
      diagram.classList.remove('foam-mermaid-status', 'foam-mermaid-error');
      diagram.replaceChildren(sanitized);
      view.requestMeasure();
    } catch (error) {
      if (
        renderState.cancelled ||
        generation !== renderState.generation ||
        !container.isConnected
      ) {
        return;
      }
      diagram.classList.remove('foam-mermaid-status');
      diagram.classList.add('foam-mermaid-error');
      diagram.textContent = formatMermaidError(error, this.code);
      view.requestMeasure();
    }
  }

  destroy(dom: HTMLElement): void {
    const state = this.activeRenders.get(dom);
    if (state) {
      state.cancelled = true;
      state.renderController?.abort();
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.unsubscribe?.();
      this.activeRenders.delete(dom);
    }
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click';
  }
}
