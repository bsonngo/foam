import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { TextPosition } from '../../shared/protocol';
import { offsetToPosition } from './link-navigation';

export type TableAlignment = 'left' | 'center' | 'right';

export interface TableCell {
  raw: string;
  docFrom: number;
}

export interface ParsedTable {
  from: number;
  to: number;
  rawText: string;
  alignments: TableAlignment[];
  header: TableCell[];
  rows: TableCell[][];
}

interface BlockTablesState {
  tables: ParsedTable[];
  decorations: DecorationSet;
}

const DELIMITER_CELL_RE = /^:?-+:?$/;
const ESCAPE_RE = /^\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/;
const WIKILINK_RE = /^\[\[([^\[\]|\\`\r\n]+?)(?:\\?\|([^\[\]`\r\n]+?))?\]\]/;
const MD_LINK_RE = /^\[([^\[\]\r\n]+)\]\(([^()\s\r\n]+|<[^<>\r\n]+>)\)/;
const TAG_BOUNDARY_RE = /^[\s({,;:]/;
const TAG_RE = /^#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/u;
const PURE_DIGITS_RE = /^\d+$/;
const PURE_HEX_RE = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HAS_LETTER_RE = /\p{L}/u;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findClosingBackticks(
  text: string,
  from: number,
  tickLen: number
): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '`') {
      let len = 0;
      while (i + len < text.length && text[i + len] === '`') {
        len++;
      }
      if (len === tickLen) {
        return i;
      }
      i += len;
      continue;
    }
    i++;
  }
  return -1;
}

function trimCellSlice(
  lineText: string,
  start: number,
  end: number,
  lineDocFrom: number
): TableCell {
  while (start < end && (lineText[start] === ' ' || lineText[start] === '\t')) {
    start++;
  }
  while (
    end > start &&
    (lineText[end - 1] === ' ' || lineText[end - 1] === '\t')
  ) {
    end--;
  }
  return {
    raw: lineText.slice(start, end),
    docFrom: lineDocFrom + start,
  };
}

export function splitTableRow(lineText: string, lineDocFrom = 0): TableCell[] {
  let start = 0;
  let end = lineText.length;
  while (start < end && (lineText[start] === ' ' || lineText[start] === '\t')) {
    start++;
  }
  while (
    end > start &&
    (lineText[end - 1] === ' ' || lineText[end - 1] === '\t')
  ) {
    end--;
  }
  if (start < end && lineText[start] === '|') {
    start++;
  }
  if (
    end > start &&
    lineText[end - 1] === '|' &&
    !isEscapedAt(lineText, end - 1)
  ) {
    end--;
  }

  const cells: TableCell[] = [];
  let cellStart = start;
  let i = start;
  while (i < end) {
    const ch = lineText[i];
    if (ch === '`' && !isEscapedAt(lineText, i)) {
      let tickLen = 0;
      while (i + tickLen < end && lineText[i + tickLen] === '`') {
        tickLen++;
      }
      const close = findClosingBackticks(lineText, i + tickLen, tickLen);
      if (close >= 0 && close + tickLen <= end) {
        i = close + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (ch === '[' && lineText[i + 1] === '[' && !isEscapedAt(lineText, i)) {
      const slice = lineText.slice(i, end);
      const match = WIKILINK_RE.exec(slice);
      if (
        match &&
        match[1].trim() &&
        (match[2] === undefined || match[2].trim())
      ) {
        i += match[0].length;
        continue;
      }
    }
    if (ch === '|' && !isEscapedAt(lineText, i)) {
      cells.push(trimCellSlice(lineText, cellStart, i, lineDocFrom));
      cellStart = i + 1;
    }
    i++;
  }
  cells.push(trimCellSlice(lineText, cellStart, end, lineDocFrom));
  return cells;
}

function parseAlignment(cell: string): TableAlignment {
  const trimmed = cell.trim();
  if (trimmed.startsWith(':') && trimmed.endsWith(':')) {
    return 'center';
  }
  if (trimmed.endsWith(':')) {
    return 'right';
  }
  return 'left';
}

export function parseGfmTable(
  rawText: string,
  from = 0
): ParsedTable | undefined {
  const lines = rawText.split(/\r?\n/);
  if (lines.length < 2) {
    return undefined;
  }
  if (!lines[0].includes('|') || !lines[1].includes('|')) {
    return undefined;
  }

  let lineOffset = from;
  const lineOffsets: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    lineOffsets.push(lineOffset);
    lineOffset += lines[i].length + 1;
  }

  const header = splitTableRow(lines[0], lineOffsets[0]);
  if (header.length === 0) {
    return undefined;
  }
  const delimiter = splitTableRow(lines[1], lineOffsets[1]);
  if (
    delimiter.length !== header.length ||
    !delimiter.every(cell => DELIMITER_CELL_RE.test(cell.raw))
  ) {
    return undefined;
  }
  const alignments = delimiter.map(cell => parseAlignment(cell.raw));

  const rows: TableCell[][] = [];
  for (let i = 2; i < lines.length; i++) {
    const lineText = lines[i];
    if (!lineText.trim()) {
      break;
    }
    const parsedRow = splitTableRow(lineText, lineOffsets[i]);
    const normalized: TableCell[] = [];
    for (let col = 0; col < header.length; col++) {
      normalized.push(
        col < parsedRow.length
          ? parsedRow[col]
          : { raw: '', docFrom: lineOffsets[i] + lineText.length }
      );
    }
    rows.push(normalized);
  }

  return {
    from,
    to: from + rawText.length,
    rawText,
    alignments,
    header,
    rows,
  };
}

export function scanTables(state: EditorState): ParsedTable[] {
  const tables: ParsedTable[] = [];
  const tree = syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.type.isTop && ref.type !== tree.type) {
        return false;
      }
      if (ref.name !== 'Table') {
        return;
      }
      if (!ref.node.parent?.type.isTop) {
        return false;
      }
      const firstLine = state.doc.lineAt(ref.from);
      if (state.sliceDoc(firstLine.from, ref.from).trim() !== '') {
        return false;
      }
      const lastLine = state.doc.lineAt(
        ref.to > ref.from ? ref.to - 1 : ref.from
      );
      const rawText = state.sliceDoc(firstLine.from, lastLine.to);
      const parsed = parseGfmTable(rawText, firstLine.from);
      if (parsed) {
        tables.push({ ...parsed, from: firstLine.from, to: lastLine.to });
      }
      return false;
    },
  });
  return tables;
}

function findDelimitedClose(
  text: string,
  from: number,
  marker: string
): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === '`') {
        tickLen++;
      }
      const close = findClosingBackticks(text, i + tickLen, tickLen);
      i = close >= 0 ? close + tickLen : i + tickLen;
      continue;
    }
    if (text[i] === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text.startsWith(marker, i)) {
      if (marker.length === 1 && text[i + 1] === marker) {
        i += 2;
        continue;
      }
      if (i > from && text[i - 1] !== ' ' && text[i - 1] !== '\t') {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function renderInlineNodes(
  doc: Document,
  parent: HTMLElement,
  text: string,
  baseOffset: number
): void {
  let buffer = '';
  const flush = () => {
    if (buffer) {
      parent.append(doc.createTextNode(buffer));
      buffer = '';
    }
  };

  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);

    if (text[i] === '\\') {
      const esc = ESCAPE_RE.exec(rest);
      if (esc) {
        buffer += esc[1];
        i += 2;
        continue;
      }
    }

    if (text[i] === '`') {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === '`') {
        tickLen++;
      }
      const close = findClosingBackticks(text, i + tickLen, tickLen);
      if (close >= 0) {
        flush();
        let inner = text.slice(i + tickLen, close);
        if (
          inner.length >= 2 &&
          inner.startsWith(' ') &&
          inner.endsWith(' ') &&
          inner.trim().length > 0
        ) {
          inner = inner.slice(1, -1);
        }
        const code = doc.createElement('code');
        code.className = 'foam-inline-code';
        code.textContent = inner.replace(/\\\|/g, '|');
        parent.append(code);
        i = close + tickLen;
        continue;
      }
      buffer += text.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    if (text[i] === '[' && text[i + 1] === '[') {
      const wl = WIKILINK_RE.exec(rest);
      if (wl && wl[1].trim() && (wl[2] === undefined || wl[2].trim())) {
        flush();
        const link = doc.createElement('span');
        link.className = 'foam-wikilink';
        link.setAttribute('role', 'link');
        link.tabIndex = 0;
        link.dataset.linkOffset = String(baseOffset + i);
        link.textContent = (wl[2] ?? wl[1]).trim().replace(/\\\|/g, '|');
        parent.append(link);
        i += wl[0].length;
        continue;
      }
    }

    if (text[i] === '[') {
      const ml = MD_LINK_RE.exec(rest);
      if (ml) {
        flush();
        const link = doc.createElement('span');
        link.className = 'foam-link';
        link.setAttribute('role', 'link');
        link.tabIndex = 0;
        link.dataset.linkOffset = String(baseOffset + i);
        renderInlineNodes(doc, link, ml[1], baseOffset + i + 1);
        parent.append(link);
        i += ml[0].length;
        continue;
      }
    }

    if (rest.startsWith('**') || rest.startsWith('__')) {
      const marker = rest.slice(0, 2);
      if (
        text[i + 2] &&
        text[i + 2] !== ' ' &&
        text[i + 2] !== '\t' &&
        (marker === '**' || i === 0 || !WORD_CHAR_RE.test(text[i - 1]))
      ) {
        const close = findDelimitedClose(text, i + 2, marker);
        if (
          close > i + 2 &&
          (marker === '**' ||
            close + 2 >= text.length ||
            !WORD_CHAR_RE.test(text[close + 2]))
        ) {
          flush();
          const strong = doc.createElement('strong');
          strong.className = 'foam-strong';
          renderInlineNodes(
            doc,
            strong,
            text.slice(i + 2, close),
            baseOffset + i + 2
          );
          parent.append(strong);
          i = close + 2;
          continue;
        }
      }
    }

    if (rest.startsWith('~~') && text[i + 2] && text[i + 2] !== ' ') {
      const close = findDelimitedClose(text, i + 2, '~~');
      if (close > i + 2) {
        flush();
        const strike = doc.createElement('s');
        strike.className = 'foam-strikethrough';
        renderInlineNodes(
          doc,
          strike,
          text.slice(i + 2, close),
          baseOffset + i + 2
        );
        parent.append(strike);
        i = close + 2;
        continue;
      }
    }

    if (text[i] === '*' || text[i] === '_') {
      const marker = text[i];
      if (
        text[i + 1] &&
        text[i + 1] !== ' ' &&
        text[i + 1] !== '\t' &&
        text[i + 1] !== marker &&
        (marker === '*' || i === 0 || !WORD_CHAR_RE.test(text[i - 1]))
      ) {
        const close = findDelimitedClose(text, i + 1, marker);
        if (
          close > i + 1 &&
          (marker === '*' ||
            close + 1 >= text.length ||
            !WORD_CHAR_RE.test(text[close + 1]))
        ) {
          flush();
          const em = doc.createElement('em');
          em.className = 'foam-emphasis';
          renderInlineNodes(
            doc,
            em,
            text.slice(i + 1, close),
            baseOffset + i + 1
          );
          parent.append(em);
          i = close + 1;
          continue;
        }
      }
    }

    if (text[i] === '#' && (i === 0 || TAG_BOUNDARY_RE.test(text[i - 1]))) {
      const tagMatch = TAG_RE.exec(rest);
      if (tagMatch) {
        const body = tagMatch[1];
        if (
          !PURE_DIGITS_RE.test(body) &&
          !PURE_HEX_RE.test(body) &&
          HAS_LETTER_RE.test(body)
        ) {
          flush();
          const tag = doc.createElement('span');
          tag.className = 'foam-tag';
          tag.textContent = tagMatch[0];
          parent.append(tag);
          i += tagMatch[0].length;
          continue;
        }
      }
    }

    buffer += text[i];
    i++;
  }

  flush();
}

export class TableWidget extends WidgetType {
  constructor(
    readonly table: ParsedTable,
    readonly openLink?: (position: TextPosition) => void
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return (
      this.table.from === other.table.from &&
      this.table.to === other.table.to &&
      this.table.rawText === other.table.rawText &&
      this.openLink === other.openLink
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const wrapper = doc.createElement('div');
    wrapper.className = 'foam-table-block';
    wrapper.contentEditable = 'false';

    const scroll = doc.createElement('div');
    scroll.className = 'foam-table-scroll';
    const tableEl = doc.createElement('table');
    tableEl.className = 'foam-table';

    const thead = doc.createElement('thead');
    const headRow = doc.createElement('tr');
    this.table.header.forEach((cell, col) => {
      const th = doc.createElement('th');
      th.style.textAlign = this.table.alignments[col] ?? 'left';
      renderInlineNodes(doc, th, cell.raw, cell.docFrom);
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = doc.createElement('tbody');
    for (const row of this.table.rows) {
      const tr = doc.createElement('tr');
      row.forEach((cell, col) => {
        const td = doc.createElement('td');
        td.style.textAlign = this.table.alignments[col] ?? 'left';
        renderInlineNodes(doc, td, cell.raw, cell.docFrom);
        tr.append(td);
      });
      tbody.append(tr);
    }

    tableEl.append(thead, tbody);
    scroll.append(tableEl);
    wrapper.append(scroll);

    const openLinkFromElement = (linkEl: HTMLElement) => {
      const offset = Number(linkEl.dataset.linkOffset);
      if (this.openLink && Number.isFinite(offset)) {
        this.openLink(offsetToPosition(view.state, offset));
      }
    };

    wrapper.addEventListener('mousedown', event => {
      const target = event.target as Element | null;
      if (
        event.button !== 0 ||
        !target ||
        typeof target.closest !== 'function'
      ) {
        return;
      }
      if (target.closest('.foam-wikilink, .foam-link')) {
        event.preventDefault();
        event.stopPropagation();
      }
    });

    wrapper.addEventListener('click', event => {
      const target = event.target as Element | null;
      if (!target || typeof target.closest !== 'function') {
        return;
      }
      const linkEl = target.closest<HTMLElement>('.foam-wikilink, .foam-link');
      if (linkEl) {
        event.preventDefault();
        event.stopPropagation();
        openLinkFromElement(linkEl);
      }
    });

    wrapper.addEventListener('keydown', event => {
      const target = event.target as Element | null;
      if (
        (event.key === 'Enter' || event.key === ' ') &&
        target &&
        typeof target.closest === 'function'
      ) {
        const linkEl = target.closest<HTMLElement>(
          '.foam-wikilink, .foam-link'
        );
        if (linkEl) {
          event.preventDefault();
          event.stopPropagation();
          openLinkFromElement(linkEl);
        }
      }
    });

    return wrapper;
  }

  ignoreEvent(event: Event): boolean {
    const target = event.target as Element | null;
    return (
      !!target &&
      typeof target.closest === 'function' &&
      !!target.closest('.foam-wikilink, .foam-link')
    );
  }
}

function buildDecorations(
  tables: readonly ParsedTable[],
  openLink?: (position: TextPosition) => void
): DecorationSet {
  return Decoration.set(
    tables.map(table =>
      Decoration.replace({
        widget: new TableWidget(table, openLink),
        block: true,
      }).range(table.from, table.to)
    ),
    true
  );
}

export function createBlockTables(openLink?: (position: TextPosition) => void) {
  return StateField.define<BlockTablesState>({
    create(state) {
      const tables = scanTables(state);
      return {
        tables,
        decorations: buildDecorations(tables, openLink),
      };
    },
    update(value, tr) {
      const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
      if (!tr.docChanged && !treeChanged) {
        return value;
      }
      const tables = scanTables(tr.state);
      return {
        tables,
        decorations: buildDecorations(tables, openLink),
      };
    },
    provide: field =>
      EditorView.decorations.from(field, value => value.decorations),
  });
}

export const blockTables = createBlockTables();
