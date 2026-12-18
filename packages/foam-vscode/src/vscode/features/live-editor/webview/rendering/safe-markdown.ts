import MarkdownIt from 'markdown-it';

const markdownParser = new MarkdownIt({ html: false, linkify: false });
markdownParser.core.ruler.before(
  'inline',
  'foam_safe_markers',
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

export function renderSafeMarkdown(
  parent: HTMLElement,
  source: string,
  taskClassName = 'foam-note-embed-task'
): void {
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
          container.parentElement?.classList.add(taskClassName);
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
