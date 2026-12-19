import { cssLanguage } from '@codemirror/lang-css';
import { htmlLanguage } from '@codemirror/lang-html';
import {
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from '@codemirror/lang-javascript';
import { jsonLanguage } from '@codemirror/lang-json';
import { pythonLanguage } from '@codemirror/lang-python';

const languages = new Map([
  ['javascript', javascriptLanguage],
  ['js', javascriptLanguage],
  ['typescript', typescriptLanguage],
  ['ts', typescriptLanguage],
  ['jsx', jsxLanguage],
  ['tsx', tsxLanguage],
  ['python', pythonLanguage],
  ['py', pythonLanguage],
  ['json', jsonLanguage],
  ['html', htmlLanguage],
  ['css', cssLanguage],
]);

const languageLabels = new Map([
  ['ts', 'TypeScript'],
  ['typescript', 'TypeScript'],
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
]);

export function codeLanguage(identifier: string) {
  return languages.get(identifier.toLowerCase()) ?? null;
}

export function codeLanguageLabel(identifier: string): string {
  const trimmed = identifier.trim();
  return languageLabels.get(trimmed.toLowerCase()) ?? trimmed;
}
