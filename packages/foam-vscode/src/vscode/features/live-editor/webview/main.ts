import { createWebviewSync, remoteTransaction } from './document-sync';
import type { Draft } from './document-sync';
import { createEditor } from './editor';
import { createRpcClient } from './rpc-client';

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

const container = document.getElementById('editor');
if (!container) {
  throw new Error('Foam Live Editor container is missing.');
}

const status = document.createElement('p');
status.className = 'development-preview';
status.setAttribute('role', 'status');
container.before(status);

const sessionId = container.dataset.sessionId;
if (!sessionId) {
  status.textContent = 'Error. The editor session is missing.';
} else {
  status.textContent = 'Loading';
  const vscode = acquireVsCodeApi();
  const draft = readDraft(vscode.getState());
  let disposed = false;
  const editor = createEditor(
    container,
    '',
    (changes, doc) => sync.localChange(changes, doc),
    () => sync.save()
  );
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
  reload.addEventListener('click', () => {
    confirmReload(true);
    confirm.focus();
  });
  cancel.addEventListener('click', () => {
    confirmReload(false);
    reload.focus();
  });
  confirm.addEventListener('click', () => {
    void sync.recover().then(() => {
      if (!disposed) {
        if (sync.canRecover) {
          reload.focus();
        } else if (sync.canEdit) {
          editor.view.focus();
        }
      }
    });
  });
  let copyAttempt = 0;
  copy.addEventListener('click', async () => {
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
  });
  const rpc = createRpcClient(sessionId, vscode, event => {
    if (event.event === 'document.changed') {
      sync.receivePatch(event.payload);
    } else {
      sync.receiveStatus(event.payload.revision, event.payload.status);
    }
  });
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
      status.textContent =
        next === 'Synced' && detail
          ? detail
          : detail
          ? `${next}. ${detail}`
          : next;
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
      disposed = true;
      sync.dispose();
      rpc.dispose();
      editor.view.destroy();
    },
    { once: true }
  );

  rpc.request('session.ready', {}).then(
    snapshot => sync.initialize(snapshot, draft),
    (error: unknown) => sync.failHandshake(error, draft)
  );
}
