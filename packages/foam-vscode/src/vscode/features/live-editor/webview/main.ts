import type {
  DocumentRevision,
  TextPosition,
  TextRange,
} from '../shared/protocol';
import { sameRevision } from '../shared/text-changes';
import { createWebviewSync, remoteTransaction } from './document-sync';
import type { Draft } from './document-sync';
import { createEditor } from './editor';
import { createRpcClient } from './rpc-client';
import { createImageResourceClient } from './image-resources';
import { createMediaResourceClient } from './media-resources';
import { defaultMermaidRenderer } from './rendering/mermaid-renderer';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: { draft?: Draft }): void;
};

function readDraft(state: unknown): Draft | undefined {
  if (state && typeof state === 'object' && 'draft' in state) {
    const { draft } = state;
    if (
      draft &&
      typeof draft === 'object' &&
      'uri' in draft &&
      typeof draft.uri === 'string' &&
      'text' in draft &&
      typeof draft.text === 'string'
    ) {
      return { uri: draft.uri, text: draft.text };
    }
  }
}

function createEditorMenu(
  editor: ReturnType<typeof createEditor>,
  signal: AbortSignal
): HTMLElement {
  const container = document.createElement('div');
  container.className = 'editor-menu';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.textContent = '⋯';
  trigger.setAttribute('aria-label', 'Editor options');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-controls', 'editor-options');
  trigger.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.id = 'editor-options';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Editor options');
  const options = { signal };
  const lineNumbers = { preview: false, source: true };
  let mode: keyof typeof lineNumbers = 'preview';

  function item(label: string, role: string, activate: () => void) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.tabIndex = -1;
    button.setAttribute('role', role);
    button.addEventListener(
      'click',
      () => {
        close(true);
        activate();
        refresh();
      },
      options
    );
    menu.append(button);
    return button;
  }

  function setMode(next: typeof mode): void {
    if (mode !== next) {
      mode = next;
      editor.setLivePreview(mode === 'preview', lineNumbers[mode]);
    }
  }

  const preview = item('Live Preview', 'menuitemradio', () =>
    setMode('preview')
  );
  const source = item('Source Mode', 'menuitemradio', () => setMode('source'));
  const numbers = item('Show Line Numbers', 'menuitemcheckbox', () => {
    lineNumbers[mode] = !lineNumbers[mode];
    editor.setLineNumbers(lineNumbers[mode]);
  });
  const items = [preview, source, numbers];
  function refresh(): void {
    preview.setAttribute('aria-checked', String(mode === 'preview'));
    source.setAttribute('aria-checked', String(mode === 'source'));
    numbers.setAttribute('aria-checked', String(lineNumbers[mode]));
  }
  function open(index: number): void {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    items[index].focus({ preventScroll: true });
  }
  function close(restoreFocus = false): void {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      trigger.focus({ preventScroll: true });
    }
  }
  trigger.addEventListener(
    'click',
    () => {
      if (menu.hidden) {
        open(0);
      } else {
        close(true);
      }
    },
    options
  );
  container.addEventListener(
    'keydown',
    event => {
      const index = items.findIndex(
        button => button === document.activeElement
      );
      switch (event.key) {
        case 'Escape':
          if (menu.hidden) {
            return;
          }
          close(true);
          break;
        case 'ArrowDown':
          open((index + 1) % items.length);
          break;
        case 'ArrowUp':
          open(index <= 0 ? items.length - 1 : index - 1);
          break;
        case 'Home':
          open(0);
          break;
        case 'End':
          open(items.length - 1);
          break;
        case 'Enter':
        case ' ':
          event.stopPropagation();
          return;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    options
  );
  function closeOutside(event: Event): void {
    if (!menu.hidden && !event.composedPath().includes(container)) {
      close();
    }
  }
  document.addEventListener('click', closeOutside, { capture: true, signal });
  document.addEventListener('focusin', closeOutside, { capture: true, signal });

  refresh();
  container.append(trigger, menu);
  return container;
}

export function createLinkOpenRequester(options: {
  isDisposed(): boolean;
  getCurrentRevision(): DocumentRevision | undefined;
  waitForSyncedRevision(
    signal: AbortSignal
  ): Promise<DocumentRevision | undefined>;
  sendLinkOpen(
    revision: DocumentRevision,
    position: TextPosition
  ): Promise<unknown>;
}) {
  let activeAbort: AbortController | undefined;
  return async (position: TextPosition): Promise<void> => {
    if (options.isDisposed()) {
      return;
    }
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    const revision =
      options.getCurrentRevision() ??
      (await options.waitForSyncedRevision(controller.signal));
    if (
      controller.signal.aborted ||
      activeAbort !== controller ||
      options.isDisposed() ||
      !revision
    ) {
      return;
    }
    activeAbort = undefined;
    await options.sendLinkOpen(revision, position);
  };
}

export function createRevealBuffer(options: {
  isDisposed(): boolean;
  getCurrentRevision(): DocumentRevision | undefined;
  applyReveal(range: TextRange): void;
}) {
  let pending: { revision: DocumentRevision; range: TextRange } | undefined;

  function tryApply(entry: {
    revision: DocumentRevision;
    range: TextRange;
  }): boolean {
    if (options.isDisposed()) {
      pending = undefined;
      return false;
    }
    const current = options.getCurrentRevision();
    if (!current) {
      return false;
    }
    if (sameRevision(entry.revision, current)) {
      options.applyReveal(entry.range);
    }
    return true;
  }

  return {
    handleReveal(payload: {
      revision: DocumentRevision;
      range: TextRange;
    }): void {
      if (options.isDisposed()) {
        pending = undefined;
        return;
      }
      if (!options.getCurrentRevision()) {
        pending = payload;
        return;
      }
      pending = undefined;
      tryApply(payload);
    },
    flush(): void {
      if (!pending) {
        return;
      }
      const next = pending;
      if (tryApply(next)) {
        pending = undefined;
      }
    },
    clear(): void {
      pending = undefined;
    },
  };
}

function bootstrap() {
  const container = document.getElementById('editor');
  if (!container) {
    throw new Error('Foam Live Editor container is missing.');
  }

  const status = document.createElement('p');
  status.className = 'sync-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  container.before(status);

  const sessionId = container.dataset.sessionId;
  if (!sessionId) {
    status.textContent = 'Error. The editor session is missing.';
    status.hidden = false;
    return;
  }
  const vscode = acquireVsCodeApi();
  const draft = readDraft(vscode.getState());
  const controls = new AbortController();
  const listen = { signal: controls.signal };
  let disposed = false;
  const embedSubscriptions = new Map<string, () => void>();
  const revealBuffer = createRevealBuffer({
    isDisposed: () => disposed,
    getCurrentRevision: () => sync.currentRevision,
    applyReveal: range => {
      editor.revealRange(range);
    },
  });
  const requestLinkOpen = createLinkOpenRequester({
    isDisposed: () => disposed,
    getCurrentRevision: () => sync.currentRevision,
    waitForSyncedRevision: signal => sync.waitForSyncedRevision(signal),
    sendLinkOpen: (revision, position) =>
      rpc.request('link.open', { revision, position }).catch(error => {
        console.warn('[foam.live-editor] link.open failed', error);
      }),
  });
  const rpc = createRpcClient(sessionId, vscode, event => {
    if (event.event === 'document.changed') {
      sync.receivePatch(event.payload);
    } else if (event.event === 'document.status') {
      sync.receiveStatus(event.payload.revision, event.payload.status);
    } else if (event.event === 'editor.reveal') {
      revealBuffer.handleReveal(event.payload);
    } else {
      for (const id of event.payload.ids ?? embedSubscriptions.keys()) {
        embedSubscriptions.get(id)?.();
      }
    }
  });
  const images = createImageResourceClient(rpc);
  const media = createMediaResourceClient(rpc);
  const editor = createEditor(
    container,
    '',
    (changes, doc) => sync.localChange(changes, doc),
    () => sync.save(),
    images,
    media,
    destination => rpc.request('media.open', { destination }).then(() => {}),
    defaultMermaidRenderer,
    (destination, subscriptionId) =>
      rpc.request('embed.resolve', { destination, subscriptionId }),
    async destination => {
      const { opened } = await rpc.request('embed.open', { destination });
      if (!opened) throw new Error('Could not open note.');
    },
    (id, refresh) => {
      embedSubscriptions.set(id, refresh);
      return () => {
        embedSubscriptions.delete(id);
        if (!disposed) {
          void rpc
            .request('embed.unsubscribe', { subscriptionId: id })
            .catch(() => {});
        }
      };
    },
    position => {
      void requestLinkOpen(position);
    },
    async (position, doc, signal) => {
      if (disposed || signal.aborted) {
        return null;
      }
      const revision = await sync.waitForSyncedRevision(signal);
      if (
        !revision ||
        signal.aborted ||
        disposed ||
        !editor.view.state.doc.eq(doc)
      ) {
        return null;
      }
      try {
        const result = await rpc.request('completion.provide', {
          revision,
          position,
        });
        const now = sync.currentRevision;
        if (
          signal.aborted ||
          disposed ||
          !now ||
          !sameRevision(now, revision) ||
          !editor.view.state.doc.eq(doc)
        ) {
          return null;
        }
        return result;
      } catch {
        return null;
      }
    },
    async (position, doc, signal) => {
      if (disposed || signal.aborted) {
        return null;
      }
      const revision = await sync.waitForSyncedRevision(signal);
      if (
        !revision ||
        signal.aborted ||
        disposed ||
        !editor.view.state.doc.eq(doc)
      ) {
        return null;
      }
      try {
        const result = await rpc.request('hover.provide', {
          revision,
          position,
        });
        const now = sync.currentRevision;
        if (
          signal.aborted ||
          disposed ||
          !now ||
          !sameRevision(now, revision) ||
          !editor.view.state.doc.eq(doc)
        ) {
          return null;
        }
        return result;
      } catch {
        return null;
      }
    },
    async params => {
      if (disposed) {
        return {
          ok: false,
          code: 'write-failed',
          message: 'Editor session is closed.',
        };
      }
      return rpc.request('media.save', params);
    }
  );
  container.prepend(createEditorMenu(editor, controls.signal));

  const recovery = document.createElement('section');
  recovery.className = 'recovery';
  recovery.setAttribute('aria-label', 'Draft recovery');
  recovery.hidden = true;
  const draftSource = document.createElement('p');
  const actions = document.createElement('div');
  actions.className = 'recovery-actions';
  function button(label: string): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    actions.append(element);
    return element;
  }
  const copy = button('Copy Draft');
  const reload = button('Reload from Host');
  const confirm = button('Confirm Discard & Reload');
  const cancel = button('Cancel');
  const copyStatus = document.createElement('div');
  copyStatus.setAttribute('role', 'status');
  const manualCopy = document.createElement('textarea');
  manualCopy.setAttribute('aria-label', 'Draft text for manual copying');
  manualCopy.readOnly = true;
  manualCopy.hidden = true;
  recovery.append(draftSource, actions, copyStatus, manualCopy);
  container.before(recovery);

  function confirmReload(confirming: boolean): void {
    reload.hidden = confirming;
    confirm.hidden = !confirming;
    cancel.hidden = !confirming;
  }
  confirmReload(false);
  reload.addEventListener(
    'click',
    () => {
      confirmReload(true);
      confirm.focus();
    },
    listen
  );
  cancel.addEventListener(
    'click',
    () => {
      confirmReload(false);
      reload.focus();
    },
    listen
  );
  confirm.addEventListener(
    'click',
    () => {
      void sync.recover().then(() => {
        if (!disposed) {
          if (sync.canRecover) {
            reload.focus();
          } else if (sync.canEdit) {
            editor.view.focus();
          }
        }
      });
    },
    listen
  );
  let copyAttempt = 0;
  copy.addEventListener(
    'click',
    async () => {
      const draft = sync.draftForCopy;
      if (!draft) {
        return;
      }
      const attempt = ++copyAttempt;
      const { text } = draft;
      try {
        await navigator.clipboard.writeText(text);
        if (!disposed && attempt === copyAttempt) {
          copyStatus.textContent = 'Draft copied.';
          manualCopy.hidden = true;
          manualCopy.value = '';
        }
      } catch {
        if (!disposed && attempt === copyAttempt) {
          copyStatus.textContent = 'Select and copy the draft text manually.';
          manualCopy.hidden = false;
          manualCopy.value = text;
          manualCopy.focus();
          manualCopy.select();
        }
      }
    },
    listen
  );
  const sync = createWebviewSync({
    sessionId,
    createRequestId: () => crypto.randomUUID(),
    apply: (id, params) => rpc.request('document.apply', params, id),
    snapshot: async needsHandshake => {
      const snapshot = await rpc.request('document.snapshot', {});
      // A failed initial handshake leaves apply and save unavailable on the host.
      return needsHandshake ? rpc.request('session.ready', {}) : snapshot;
    },
    save: base => rpc.request('document.save', { base }),
    getDoc: () => editor.view.state.doc,
    dispatchRemote: changes => editor.view.dispatch(remoteTransaction(changes)),
    resetHistory: () => editor.resetHistory(),
    setStatus: (next, detail) => {
      const visible =
        !!detail ||
        next === 'Conflict' ||
        next === 'Error' ||
        next === 'Recovering';
      status.hidden = !visible;
      status.textContent = visible
        ? [next === 'Synced' ? undefined : next, detail]
            .filter(Boolean)
            .join('. ')
        : '';
      const draft = sync.draftForCopy;
      recovery.hidden = !draft;
      draftSource.textContent = draft ? `Draft for ${draft.uri}` : '';
      if (recovery.hidden) {
        confirmReload(false);
        copyAttempt++;
        copyStatus.textContent = '';
        manualCopy.hidden = true;
        manualCopy.value = '';
      }
      // Local changes arrive inside a CodeMirror update.
      queueMicrotask(() => {
        if (!disposed) {
          editor.setEditable(sync.canEdit);
        }
      });
    },
    saveDraft: draft => vscode.setState({ draft }),
  });

  window.addEventListener(
    'unload',
    () => {
      revealBuffer.clear();
      controls.abort();
      sync.dispose();
      editor.view.destroy();
      images.dispose();
      media.dispose();
      disposed = true;
      rpc.dispose();
    },
    { once: true }
  );

  rpc.request('session.ready', {}).then(
    snapshot => {
      sync.initialize(snapshot, draft);
      revealBuffer.flush();
    },
    (error: unknown) => {
      revealBuffer.clear();
      sync.failHandshake(error, draft);
    }
  );
}

if (typeof document !== 'undefined' && document.getElementById('editor')) {
  bootstrap();
}
