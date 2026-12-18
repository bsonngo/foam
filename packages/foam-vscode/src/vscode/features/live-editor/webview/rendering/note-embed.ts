import type { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import MarkdownIt from 'markdown-it';
import { MAX_EMBED_DESTINATION_LENGTH } from '../../shared/protocol';
import type {
  NoteEmbedRpcResult,
  NoteEmbedStatus,
} from '../../shared/protocol';
import { isDragSelecting } from './drag-selection';
import { mediaKind } from './media';

export type NoteEmbedLoader = (
  destination: string,
  subscriptionId: string
) => Promise<NoteEmbedRpcResult>;

export type NoteEmbedSubscription = (
  id: string,
  refresh: () => void
) => () => void;
let nextSubscription = 0;
type MarkdownConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>['extensions']
>;
const embed = /!\[\[([^\r\n|]+?)(?:\\?\|([^\r\n]+?))?\]\]/y;

export const noteEmbedSyntax = {
  defineNodes: ['NoteEmbed'],
  parseInline: [
    {
      name: 'NoteEmbed',
      before: 'Image',
      parse(context, next, from) {
        if (next !== 33) return -1;
        const start = from - context.offset;
        const lineStart =
          start === 0 ? 0 : context.text.lastIndexOf('\n', start - 1) + 1;
        if (context.text.slice(lineStart, start).trim()) return -1;
        embed.lastIndex = start;
        const match = embed.exec(context.text);
        if (!match) return -1;
        const [source, reference, alias] = match;
        const end = start + source.length;
        const lineEnd = context.text.indexOf('\n', end);
        if (context.text.slice(end, lineEnd < 0 ? undefined : lineEnd).trim())
          return -1;
        const hash = reference.indexOf('#');
        const target = (hash < 0 ? reference : reference.slice(0, hash)).trim();
        const fragment = hash < 0 ? '' : reference.slice(hash + 1).trim();
        if (
          source.length > MAX_EMBED_DESTINATION_LENGTH ||
          /\]\]/.test(source.slice(3, -2)) ||
          (!target && !fragment) ||
          (hash >= 0 &&
            (!fragment ||
              (fragment.startsWith('^') &&
                !/^\^[a-z\d-]+$/i.test(fragment)))) ||
          (alias !== undefined && !alias.trim()) ||
          mediaKind(target) ||
          /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(target)
        )
          return -1;
        return context.addElement(
          context.elt('NoteEmbed', from, from + source.length)
        );
      },
    },
  ],
} satisfies MarkdownConfig;

export function scanNoteEmbeds(state: EditorState) {
  const embeds: Array<{ from: number; to: number; destination: string }> = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (
        ref.name !== 'NoteEmbed' ||
        ref.node.parent?.name !== 'Paragraph' ||
        !ref.node.parent.parent?.type.isTop
      )
        return;
      const line = state.doc.lineAt(ref.from);
      if (
        ref.to <= line.to &&
        line.text.trim() === state.sliceDoc(ref.from, ref.to)
      ) {
        embeds.push({
          from: line.from,
          to: line.to,
          destination: state.sliceDoc(ref.from, ref.to),
        });
      }
    },
  });
  return embeds;
}

const markdownParser = new MarkdownIt({ html: false, linkify: false });
markdownParser.core.ruler.before(
  'inline',
  'note_embed_markers',
  ({ tokens }) => {
    for (const [index, token] of tokens.entries()) {
      if (token.type !== 'inline') continue;
      token.content = token.content.replace(
        /(?:^|[ \t]+)\^[a-z\d-]+[ \t]*$/gim,
        ''
      );
      const task = /^[ \t]*\[([ xX])\][ \t]+/.exec(token.content);
      if (
        task &&
        tokens[index - 1]?.type === 'paragraph_open' &&
        tokens[index - 2]?.type === 'list_item_open'
      ) {
        token.meta = { checked: task[1] !== ' ' };
        token.content = token.content.slice(task[0].length);
      }
    }
  }
);
const markdownTags = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'em',
  'strong',
  's',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]);

function renderMarkdown(parent: HTMLElement, source: string): void {
  const doc = parent.ownerDocument;
  function appendTokens(
    root: HTMLElement,
    tokens: ReturnType<typeof markdownParser.parse>
  ) {
    const stack = [root];
    for (const token of tokens) {
      const container = stack[stack.length - 1];
      if (token.children) {
        if (
          token.type === 'inline' &&
          typeof token.meta?.checked === 'boolean'
        ) {
          container.parentElement?.classList.add('foam-note-embed-task');
          const checkbox = doc.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.disabled = true;
          checkbox.checked = token.meta.checked;
          container.append(checkbox, ' ');
        }
        appendTokens(container, token.children);
      } else if (markdownTags.has(token.tag) && token.nesting === 1) {
        const node = doc.createElement(token.tag);
        container.append(node);
        stack.push(node);
      } else if (markdownTags.has(token.tag) && token.nesting === -1) {
        stack.pop();
      } else if (token.type === 'text' || token.type === 'image') {
        container.append(token.content);
      } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
        container.append(doc.createElement('br'));
      } else if (token.type === 'hr') {
        container.append(doc.createElement('hr'));
      } else if (['code_inline', 'code_block', 'fence'].includes(token.type)) {
        const code = doc.createElement('code');
        code.textContent = token.content;
        if (token.type === 'code_inline') {
          container.append(code);
        } else {
          const pre = doc.createElement('pre');
          pre.append(code);
          container.append(pre);
        }
      }
    }
  }
  appendTokens(parent, markdownParser.parse(source, {}));
}

const statusMessage: Record<NoteEmbedStatus, string> = {
  ok: '',
  truncated: 'Preview truncated.',
  missing: 'Note or section unavailable.',
  ambiguous: 'More than one note or section matches.',
  unsafe: 'Note embed unavailable.',
  error: 'Could not load note preview.',
  cycle: 'Note embed unavailable.',
  depth: 'Note embed unavailable.',
};

class NoteEmbedWidget extends WidgetType {
  private readonly cleanup = new WeakMap<HTMLElement, () => void>();

  constructor(
    readonly destination: string,
    private readonly resolve: NoteEmbedLoader,
    private readonly reveal: (
      view: EditorView,
      widget: NoteEmbedWidget
    ) => void,
    private readonly open?: (destination: string) => Promise<void>,
    private readonly subscribe?: NoteEmbedSubscription
  ) {
    super();
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const card = doc.createElement('div');
    card.className = 'foam-note-embed';
    card.contentEditable = 'false';
    const header = doc.createElement('header');
    header.hidden = true;
    const title = doc.createElement('strong');
    title.textContent = 'Note preview';
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = '↗';
    button.title = 'Open target note';
    button.setAttribute('aria-label', button.title);
    const showTitle = !this.destination.split('|', 1)[0].includes('#');
    if (showTitle) header.append(title);
    if (this.open) header.append(button);
    const content = doc.createElement('div');
    content.className = 'foam-note-embed-content';
    const status = doc.createElement('div');
    status.setAttribute('role', 'status');
    status.className = 'foam-note-embed-status';
    status.textContent = 'Loading note preview…';
    card.append(header, content, status);

    let destroyed = false;
    let generation = 0;
    const subscriptionId = `embed-${++nextSubscription}`;
    const active = () => !destroyed && view.contentDOM.contains(card);
    const showSyntax = () => this.reveal(view, this);
    const openTarget = (event: Event) => {
      event.stopPropagation();
      if (this.open && active()) {
        void this.open(this.destination).catch(() => {
          if (!active()) return;
          status.textContent = 'Could not open note.';
          view.requestMeasure();
        });
      }
    };
    card.addEventListener('click', showSyntax);
    button.addEventListener('click', openTarget);
    const refresh = async () => {
      const request = ++generation;
      const current = () => request === generation && active();
      try {
        const result = await this.resolve(this.destination, subscriptionId);
        if (!current()) return;
        header.hidden = true;
        content.replaceChildren();
        if (result.status === 'ok' || result.status === 'truncated') {
          title.textContent = result.displayTitle || title.textContent;
          renderMarkdown(content, result.content);
          header.hidden = !showTitle && !this.open;
        }
        status.textContent = statusMessage[result.status];
      } catch {
        if (!current()) return;
        header.hidden = true;
        content.replaceChildren();
        status.textContent = statusMessage.error;
      }
      view.requestMeasure();
    };
    const unsubscribe = this.subscribe?.(subscriptionId, () => {
      void refresh();
    });
    this.cleanup.set(card, () => {
      destroyed = true;
      unsubscribe?.();
      card.removeEventListener('click', showSyntax);
      button.removeEventListener('click', openTarget);
    });
    void refresh();
    return card;
  }

  destroy(dom: HTMLElement): void {
    this.cleanup.get(dom)?.();
    this.cleanup.delete(dom);
  }
}

type Block = ReturnType<typeof scanNoteEmbeds>[number] & {
  widget: NoteEmbedWidget;
};
function decorate(state: EditorState, blocks: readonly Block[]) {
  const deferReveal = isDragSelecting(state);
  return Decoration.set(
    blocks.map(({ from, to, widget }) => {
      const selected =
        !deferReveal &&
        state.selection.ranges.some(range =>
          range.empty
            ? range.from > from && range.from < to
            : range.from < to && range.to > from
        );
      // Keep the same widget instance. When the source is visible, place the
      // card after that line without replacing any of the selected text.
      return selected
        ? Decoration.widget({ block: true, widget, side: 1 }).range(to)
        : Decoration.replace({ block: true, widget }).range(from, to);
    })
  );
}

export function createNoteEmbeds(
  resolve: NoteEmbedLoader,
  open?: (destination: string) => Promise<void>,
  subscribe?: NoteEmbedSubscription
) {
  const reveal = (view: EditorView, widget: NoteEmbedWidget) => {
    const block = view.state
      .field(field, false)
      ?.blocks.find(block => block.widget === widget);
    if (!block) return;
    view.dispatch({ selection: { anchor: block.from + 1 } });
    view.focus();
  };
  const field = StateField.define<{
    blocks: Block[];
    decorations: ReturnType<typeof decorate>;
  }>({
    create(state) {
      const blocks = scanNoteEmbeds(state).map(block => ({
        ...block,
        widget: new NoteEmbedWidget(
          block.destination,
          resolve,
          reveal,
          open,
          subscribe
        ),
      }));
      return { blocks, decorations: decorate(state, blocks) };
    },
    update(value, tr) {
      const rescan =
        tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);
      const dragChanged =
        isDragSelecting(tr.startState) !== isDragSelecting(tr.state);
      if (
        !rescan &&
        !dragChanged &&
        tr.startState.selection.eq(tr.newSelection)
      ) {
        return value;
      }
      if (!rescan && isDragSelecting(tr.state)) {
        return value;
      }
      let blocks = value.blocks;
      if (rescan) {
        const mapped = new Map(
          blocks.map(block => [tr.changes.mapPos(block.from, 1), block])
        );
        blocks = scanNoteEmbeds(tr.state).map(block => {
          const previous = mapped.get(block.from);
          const widget =
            previous?.destination === block.destination &&
            tr.changes.mapPos(previous.to, -1) === block.to
              ? previous.widget
              : new NoteEmbedWidget(
                  block.destination,
                  resolve,
                  reveal,
                  open,
                  subscribe
                );
          return { ...block, widget };
        });
      }
      return {
        blocks,
        decorations: decorate(tr.state, blocks),
      };
    },
    provide: field =>
      EditorView.decorations.from(field, value => value.decorations),
  });
  return field;
}
