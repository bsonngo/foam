import {
  commands,
  ExtensionContext,
  Range,
  TextDocument,
  TextEdit,
  window,
  workspace,
  Position,
  WorkspaceEdit,
} from 'vscode';
import {
  getActiveTabUri,
  getDocumentEOL,
  isMdDocument,
} from '../../services/editor';
import { Foam } from '@foam/core';
import { FoamWorkspace } from '@foam/core';
import {
  LINK_REFERENCE_DEFINITION_FOOTER,
  LINK_REFERENCE_DEFINITION_HEADER,
  generateLinkReferences,
} from '@foam/core';
import {
  fromVsCodeUri,
  toVsCodeRange,
  toVsCodeUri,
} from '../../utils/vsc-utils';
import { ResourceParser } from '@foam/core';
import { IMatcher } from '@foam/core';

export default async function activate(
  context: ExtensionContext,
  foamPromise: Promise<Foam>
) {
  const foam = await foamPromise;

  context.subscriptions.push(
    commands.registerCommand(
      'foam-vscode.update-wikilink-definitions',
      async () => {
        const editor = window.activeTextEditor;
        const tabUri = editor ? undefined : getActiveTabUri();
        const document =
          editor?.document ??
          (tabUri && tabUri.scheme !== 'untitled'
            ? await workspace.openTextDocument(toVsCodeUri(tabUri))
            : undefined);
        if (!document) {
          return;
        }
        const edits = await getWikilinkDefinitionEdits(
          document,
          foam.workspace,
          foam.services.parser,
          foam.services.matcher
        );
        if (edits.length > 0) {
          if (editor) {
            await editor.edit(editBuilder => {
              edits.forEach(edit =>
                editBuilder.replace(edit.range, edit.newText)
              );
            });
          } else {
            const workspaceEdit = new WorkspaceEdit();
            workspaceEdit.set(document.uri, edits);
            await workspace.applyEdit(workspaceEdit);
          }
        }
      }
    ),
    workspace.onWillSaveTextDocument(e => {
      e.waitUntil(
        getWikilinkDefinitionEdits(
          e.document,
          foam.workspace,
          foam.services.parser,
          foam.services.matcher
        )
      );
    })
  );
}

export function getWikilinkDefinitionSetting():
  | 'withExtensions'
  | 'withoutExtensions'
  | 'off' {
  return workspace
    .getConfiguration('foam.edit')
    .get('linkReferenceDefinitions', 'withoutExtensions');
}

/**
 * The edits that bring the document's link reference definitions up to date.
 */
async function getWikilinkDefinitionEdits(
  doc: TextDocument,
  fWorkspace: FoamWorkspace,
  fParser: ResourceParser,
  fMatcher: IMatcher
): Promise<TextEdit[]> {
  if (!isMdDocument(doc) || !fMatcher.isMatch(fromVsCodeUri(doc.uri))) {
    return [];
  }

  const setting = getWikilinkDefinitionSetting();
  const eol = getDocumentEOL(doc);
  const text = doc.getText();

  if (setting === 'off') {
    const { range } = detectDocumentWikilinkDefinitions(text, eol);
    return range ? [TextEdit.delete(toVsCodeRange(range))] : [];
  }

  const resource = fParser.parse(fromVsCodeUri(doc.uri), text);
  const updates = generateLinkReferences(
    resource,
    text,
    eol,
    fWorkspace,
    setting === 'withExtensions'
  );
  return updates.map(update =>
    TextEdit.replace(toVsCodeRange(update.range), update.newText)
  );
}

/**
 * Detects the range of the wikilink definitions in the document.
 */
function detectDocumentWikilinkDefinitions(text: string, eol: string) {
  const lines = text.split(eol);

  const headerLine = lines.findIndex(
    line => line === LINK_REFERENCE_DEFINITION_HEADER
  );
  const footerLine = lines.findIndex(
    line => line === LINK_REFERENCE_DEFINITION_FOOTER
  );

  if (headerLine < 0 || footerLine < 0 || headerLine >= footerLine) {
    return { range: null, definitions: null };
  }

  const range = new Range(
    new Position(headerLine, 0),
    new Position(footerLine, lines[footerLine].length)
  );
  const definitions = lines.slice(headerLine, footerLine).join(eol);

  return { range, definitions };
}
