import { expect, test, vi } from 'vitest';
import { Window } from 'happy-dom';
import { createEditor } from '../editor';
import { codeLanguageLabel } from './languages';

test('maps common fence identifiers to full display names and preserves unknowns', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['ts', 'TypeScript'],
    ['typescript', 'TypeScript'],
    ['TS', 'TypeScript'],
    ['tsx', 'TSX'],
    ['js', 'JavaScript'],
    ['javascript', 'JavaScript'],
    ['jsx', 'JSX'],
    ['py', 'Python'],
    ['python', 'Python'],
    ['json', 'JSON'],
    ['jsonc', 'JSON'],
    ['html', 'HTML'],
    ['css', 'CSS'],
    ['scss', 'SCSS'],
    ['md', 'Markdown'],
    ['markdown', 'Markdown'],
    ['sh', 'Bash'],
    ['bash', 'Bash'],
    ['shell', 'Bash'],
    ['zsh', 'Bash'],
    ['ps1', 'PowerShell'],
    ['powershell', 'PowerShell'],
    ['yml', 'YAML'],
    ['yaml', 'YAML'],
    ['sql', 'SQL'],
    ['go', 'Go'],
    ['golang', 'Go'],
    ['rs', 'Rust'],
    ['rust', 'Rust'],
    ['c', 'C'],
    ['cpp', 'C++'],
    ['c++', 'C++'],
    ['cc', 'C++'],
    ['cs', 'C#'],
    ['csharp', 'C#'],
    ['java', 'Java'],
    ['kt', 'Kotlin'],
    ['kotlin', 'Kotlin'],
    ['rb', 'Ruby'],
    ['ruby', 'Ruby'],
    ['php', 'PHP'],
    ['xml', 'XML'],
    ['toml', 'TOML'],
    ['dockerfile', 'Dockerfile'],
    ['docker', 'Dockerfile'],
    ['txt', 'Plain Text'],
    ['text', 'Plain Text'],
    ['plaintext', 'Plain Text'],
    ['customlang', 'customlang'],
    ['  MyCustom  ', 'MyCustom'],
  ];

  for (const [input, expected] of cases) {
    expect(codeLanguageLabel(input)).toBe(expected);
  }
});

test('renders crisp inline SVG icons for math, mermaid, and note-embed actions', async () => {
  const domWindow = new Window();
  vi.stubGlobal('document', domWindow.document);
  vi.stubGlobal('window', domWindow);
  vi.stubGlobal('MutationObserver', domWindow.MutationObserver);
  vi.stubGlobal(
    'requestAnimationFrame',
    domWindow.requestAnimationFrame.bind(domWindow)
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    domWindow.cancelAnimationFrame.bind(domWindow)
  );

  const doc = [
    '$$',
    'E = mc^2',
    '$$',
    '',
    '```mermaid',
    'graph TD',
    'A --> B',
    '```',
    '',
    '![[target]]',
    '',
    'End',
  ].join('\n');

  const editor = createEditor(
    domWindow.document.body as unknown as HTMLElement,
    doc,
    () => {},
    async () => {},
    {
      load: async () => ({
        url: 'blob:test',
        mime: 'image/png',
        release: () => {},
      }),
    },
    undefined,
    undefined,
    async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }),
    async () => ({ status: 'ok', displayTitle: 'Target', content: 'Body' }),
    async () => {}
  );

  try {
    await vi.waitFor(() => {
      const embedBtn = editor.view.contentDOM.querySelector(
        '.foam-note-embed header button[aria-label="Open target note"]'
      );
      expect(embedBtn).not.toBeNull();
    });

    const mathBtn = editor.view.contentDOM.querySelector(
      '.foam-math-source-button'
    );
    expect(mathBtn?.getAttribute('aria-label')).toBe('Show Syntax');
    expect(mathBtn?.textContent).not.toContain('</>');
    expect(mathBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );

    const mermaidBtn = editor.view.contentDOM.querySelector(
      '.foam-mermaid-source-button'
    );
    expect(mermaidBtn?.getAttribute('aria-label')).toBe('Show Syntax');
    expect(mermaidBtn?.textContent).not.toContain('</>');
    expect(mermaidBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );

    const embedBtn = editor.view.contentDOM.querySelector(
      '.foam-note-embed header button'
    );
    expect(embedBtn?.getAttribute('aria-label')).toBe('Open target note');
    expect(embedBtn?.textContent).not.toContain('↗');
    expect(embedBtn?.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
  } finally {
    editor.view.destroy();
    vi.unstubAllGlobals();
    await domWindow.happyDOM.close();
  }
});
