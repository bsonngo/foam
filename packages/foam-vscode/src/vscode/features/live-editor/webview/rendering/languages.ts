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

export function codeLanguage(identifier: string) {
  return languages.get(identifier.toLowerCase()) ?? null;
}
