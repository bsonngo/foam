import * as vscode from 'vscode';
import { Foam } from '@foam/core';
import { FoamGraph } from '@foam/core';
import { URI } from '@foam/core';
import { FoamWorkspace } from '@foam/core';
import { fromVsCodeUri, toVsCodeUri } from '../../utils/vsc-utils';
import { getNoteTooltip, getFoamDocSelectors } from '../../services/editor';
import { getContentCacheFor } from '../../services/content-cache';
import { CONVERT_WIKILINK_TO_MDLINK } from '../editing/convert-links';
import { Config, completionAt, withFoldedForm } from '@foam/core';
import { createWikilinkCompletionCandidates } from '../../../navigation/wikilink-completion';

export const aliasCommitCharacters = ['#'];
export const linkCommitCharacters = ['#', '|'];
export const sectionCommitCharacters = ['|'];

const COMPLETION_CURSOR_MOVE = {
  command: 'foam-vscode.completion-move-cursor',
  title: 'Foam: Move cursor after completion',
};

// The command for a completion that inserts `text` at `start`
const completionCursorMove = (
  start: vscode.Position,
  text: string
): vscode.Command => ({
  ...COMPLETION_CURSOR_MOVE,
  arguments: [start.translate(0, text.length)],
});

export default async function activate(
  context: vscode.ExtensionContext,
  foamPromise: Promise<Foam>
) {
  const foam = await foamPromise;
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      getFoamDocSelectors(),
      new WikilinkCompletionProvider(foam.workspace, foam.graph),
      '['
    ),
    vscode.languages.registerCompletionItemProvider(
      getFoamDocSelectors(),
      new SectionCompletionProvider(foam.workspace),
      '#',
      '^'
    ),

    /**
     * always jump to the closing bracket, but jump back the cursor when commit
     * by alias divider `|` and section divider `#`
     * See https://github.com/foambubble/foam/issues/962,
     */
    vscode.commands.registerCommand(
      COMPLETION_CURSOR_MOVE.command,
      async (insertEnd: vscode.Position) => {
        const activeEditor = vscode.window.activeTextEditor;
        // Without a text editor there is no cursor to move
        if (!activeEditor) {
          return;
        }
        await vscode.commands.executeCommand('cursorMove', {
          to: 'right',
          by: 'character',
          value: 2,
        });
        // The editor types a commit character before it handles this move,
        // so the document holds it now, even when it reached Foam after this
        // command started
        const next = activeEditor.document.getText(
          new vscode.Range(insertEnd, insertEnd.translate(0, 1))
        );
        if (linkCommitCharacters.includes(next)) {
          await vscode.commands.executeCommand('cursorMove', {
            to: 'left',
            by: 'character',
            value: 2,
          });
        }
      }
    )
  );
}

export class SectionCompletionProvider
  implements vscode.CompletionItemProvider<vscode.CompletionItem>
{
  constructor(private ws: FoamWorkspace) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.CompletionList<vscode.CompletionItem>> {
    const context = completionAt(
      document.getText(),
      document.offsetAt(position)
    );
    if (context?.kind !== 'section' && context?.kind !== 'block') {
      return null;
    }

    const resource = this.ws.find(
      context.target === '' ? fromVsCodeUri(document.uri) : context.target
    );
    // From after the `#` that follows `[[` and the target
    const replacementRange = new vscode.Range(
      document.positionAt(context.start + 2 + context.target.length + 1),
      position
    );
    if (resource) {
      if (context.kind === 'block') {
        // Block anchor completions
        const items = resource.blocks.map(b => {
          const label = `^${b.id}`;
          const item = new ResourceCompletionItem(
            label,
            vscode.CompletionItemKind.Text,
            resource.uri.with({ fragment: `^${b.id}` })
          );
          item.detail = b.type;
          item.sortText = String(b.range.start.line).padStart(5, '0');
          item.range = replacementRange;
          item.commitCharacters = sectionCommitCharacters;
          item.command = completionCursorMove(replacementRange.start, label);
          return item;
        });
        return new vscode.CompletionList(items);
      }
      // Section completions
      const items = resource.sections.map(b => {
        const item = new ResourceCompletionItem(
          b.label,
          vscode.CompletionItemKind.Text,
          resource.uri.with({ fragment: b.label })
        );
        item.sortText = String(b.range.start.line).padStart(5, '0');
        const filterText = withFoldedForm(b.label);
        if (filterText !== b.label) {
          item.filterText = filterText;
        }
        item.range = replacementRange;
        item.commitCharacters = sectionCommitCharacters;
        item.command = completionCursorMove(replacementRange.start, b.label);
        return item;
      });
      return new vscode.CompletionList(items);
    }
  }

  resolveCompletionItem(
    item: ResourceCompletionItem | vscode.CompletionItem
  ): vscode.ProviderResult<vscode.CompletionItem> {
    if (item instanceof ResourceCompletionItem) {
      return getContentCacheFor(this.ws)
        .readAsMarkdown(item.resourceUri)
        .then(text => {
          item.documentation = getNoteTooltip(text);
          return item;
        });
    }
    return item;
  }
}

export class WikilinkCompletionProvider
  implements vscode.CompletionItemProvider<vscode.CompletionItem>
{
  constructor(private ws: FoamWorkspace, private graph: FoamGraph) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.ProviderResult<vscode.CompletionList<vscode.CompletionItem>> {
    const context = completionAt(
      document.getText(),
      document.offsetAt(position)
    );
    if (context?.kind !== 'link') {
      return null;
    }

    const labelStyle = Config.getCompletionLabel();
    const aliasSetting = Config.getCompletionUseAlias();
    const linkFormat = Config.getCompletionLinkFormat();

    // Use safe range that VS Code accepts - replace content inside brackets only
    const replacementRange = new vscode.Range(
      document.positionAt(context.start + 2),
      position
    );

    // The inserted text never moves the start of the replacement range, so
    // the link is still there when the command runs.
    const convertToMarkdownLink: vscode.Command = {
      ...CONVERT_WIKILINK_TO_MDLINK,
      arguments: [document.uri, replacementRange.start],
    };

    const candidates = createWikilinkCompletionCandidates(this.ws, this.graph, {
      labelStyle,
      useAlias: aliasSetting,
      linkFormat,
      directoryMode: Config.getLinksDirectoryMode(),
      relativePath: uri => vscode.workspace.asRelativePath(toVsCodeUri(uri)),
    });

    const items = candidates.map(candidate => {
      if (candidate.kind === 'resource') {
        const item = new ResourceCompletionItem(
          candidate.label,
          vscode.CompletionItemKind.File,
          candidate.uri
        );
        item.detail = candidate.detail;
        item.sortText = candidate.sortText;
        if (candidate.filterText !== undefined) {
          item.filterText = candidate.filterText;
        }
        item.insertText = candidate.insertText;
        // When using aliases or markdown link format, don't allow commit characters
        // since we either have the full text or will convert it
        item.commitCharacters =
          candidate.usesAlias || linkFormat === 'link'
            ? []
            : linkCommitCharacters;
        item.range = replacementRange;
        item.command =
          linkFormat === 'link'
            ? convertToMarkdownLink
            : completionCursorMove(
                replacementRange.start,
                candidate.insertText
              );
        return item;
      }

      if (candidate.kind === 'alias') {
        const item = new ResourceCompletionItem(
          candidate.label,
          vscode.CompletionItemKind.Reference,
          candidate.uri
        );
        item.insertText = candidate.insertText;
        if (candidate.filterText !== undefined) {
          item.filterText = candidate.filterText;
        }
        // When using markdown link format, don't allow commit characters
        item.commitCharacters =
          linkFormat === 'link' ? [] : aliasCommitCharacters;
        item.range = replacementRange;
        // If link format is enabled, convert after completion
        item.command =
          linkFormat === 'link'
            ? convertToMarkdownLink
            : completionCursorMove(
                replacementRange.start,
                candidate.insertText
              );
        item.detail = candidate.detail;
        return item;
      }

      const item = new vscode.CompletionItem(
        candidate.label,
        vscode.CompletionItemKind.Interface
      );
      item.insertText = candidate.insertText;
      if (candidate.filterText !== undefined) {
        item.filterText = candidate.filterText;
      }
      item.command = completionCursorMove(
        replacementRange.start,
        candidate.insertText
      );
      item.range = replacementRange;
      return item;
    });

    return new vscode.CompletionList(items);
  }

  resolveCompletionItem(
    item: ResourceCompletionItem | vscode.CompletionItem
  ): vscode.ProviderResult<vscode.CompletionItem> {
    if (item instanceof ResourceCompletionItem) {
      return getContentCacheFor(this.ws)
        .readAsMarkdown(item.resourceUri)
        .then(text => {
          item.documentation = getNoteTooltip(text);
          return item;
        });
    }
    return item;
  }
}

/**
 * A CompletionItem related to a Resource
 */
class ResourceCompletionItem extends vscode.CompletionItem {
  constructor(
    label: string,
    type: vscode.CompletionItemKind,
    public resourceUri: URI
  ) {
    super(label, type);
  }
}
