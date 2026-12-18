import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_DESTINATION_LENGTH,
} from '../../shared/protocol';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DESTINATION_LENGTH,
  PROTOCOL_VERSION,
  RPC_CHANNEL,
} from '../../shared/protocol';
import type {
  DocumentSnapshot,
  HostToWebviewMessage,
  TextChange,
  WebviewToHostMessage,
} from '../../shared/protocol';
import {
  isHostToWebviewMessage,
  isWebviewToHostMessage,
} from '../../shared/protocol-validation';

const envelope = {
  channel: RPC_CHANNEL,
  protocol: PROTOCOL_VERSION,
  sessionId: 'session-1',
} as const;
const base = { documentId: 'document-1', version: 0 };
const next = { ...base, version: 3 };
const snapshot = {
  revision: base,
  uri: 'file:///workspace/note.md',
  text: '😀 note\nsecond line\n',
  status: { eol: 'CRLF', dirty: false },
} satisfies DocumentSnapshot;

function change(start: number, end: number, text = 'x'): TextChange {
  return {
    range: {
      start: { line: 0, character: start },
      end: { line: 0, character: end },
    },
    text,
  };
}

const changes = [change(0, 2, '😀\n'), change(2, 4, ''), change(4, 4)];
const apply = {
  ...envelope,
  type: 'request',
  id: 'request-1',
  method: 'document.apply',
  params: { base, changes },
} satisfies WebviewToHostMessage;
const ready = {
  ...apply,
  method: 'session.ready',
  params: {},
} satisfies WebviewToHostMessage;
const readSnapshot = {
  ...ready,
  method: 'document.snapshot',
} satisfies WebviewToHostMessage;
const save = {
  ...ready,
  method: 'document.save',
  params: { base },
} satisfies WebviewToHostMessage;
const image = {
  ...ready,
  method: 'image.resolve',
  params: { destination: 'cat.png' },
} satisfies WebviewToHostMessage;
const openMedia = {
  ...ready,
  method: 'media.open',
  params: { destination: './clip.mp4' },
} satisfies WebviewToHostMessage;

const readyResponse = {
  ...envelope,
  type: 'response',
  id: ready.id,
  method: ready.method,
  ok: true,
  result: snapshot,
} satisfies HostToWebviewMessage;
const applyResponse = {
  ...readyResponse,
  method: apply.method,
  result: { revision: next, changed: true },
} satisfies HostToWebviewMessage;
const failedResponse = {
  ...envelope,
  type: 'response',
  id: apply.id,
  method: apply.method,
  ok: false,
  error: { code: 'stale-revision', message: 'The document changed.' },
} satisfies HostToWebviewMessage;
const saveResponse = {
  ...readyResponse,
  method: save.method,
  result: { revision: next, status: snapshot.status },
} satisfies HostToWebviewMessage;
const patch = {
  ...envelope,
  type: 'event',
  event: 'document.changed',
  payload: {
    base,
    next,
    changes,
    origin: { kind: 'external' },
    status: snapshot.status,
  },
} satisfies HostToWebviewMessage;
const status = {
  ...envelope,
  type: 'event',
  event: 'document.status',
  payload: { revision: next, status: { eol: 'LF', dirty: true } },
} satisfies HostToWebviewMessage;

test('accepts requests for every method and an empty change list', () => {
  for (const message of [
    ready,
    readSnapshot,
    apply,
    save,
    image,
    openMedia,
    { ...apply, params: { base, changes: [] } },
  ]) {
    equal(isWebviewToHostMessage(message), true);
  }
});

test('embed.resolve accepts only a bounded destination', () => {
  const embed = {
    ...ready,
    method: 'embed.resolve',
    params: { destination: '![[note]]' },
  };
  equal(isWebviewToHostMessage(embed), true);
  for (const params of [
    { destination: '' },
    { destination: 'x'.repeat(2049) },
    { destination: 42 },
    { destination: '![[note]]', sourceUri: 'file:///private/note.md' },
    { destination: '![[note]]', workspaceRoot: 'file:///private' },
  ]) {
    equal(isWebviewToHostMessage({ ...embed, params }), false);
  }
});

test('embed.unsubscribe accepts only an opaque subscription ID and validates its response', () => {
  const request = {
    ...ready,
    id: 'unsubscribe-1',
    method: 'embed.unsubscribe',
    params: { subscriptionId: 'embed-12' },
  };
  equal(isWebviewToHostMessage(request), true);
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { subscriptionId: 'C:/private/note.md' },
    }),
    false
  );
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { subscriptionId: 'embed-12', targetUri: 'file:///private' },
    }),
    false
  );
  equal(
    isHostToWebviewMessage({
      ...envelope,
      type: 'response',
      id: request.id,
      method: request.method,
      ok: true,
      result: { unsubscribed: true },
    }),
    true
  );
});

test('embed.open accepts a destination and rejects a client target URI', () => {
  const request = {
    ...ready,
    method: 'embed.open',
    params: { destination: '![[note]]' },
  };
  equal(isWebviewToHostMessage(request), true);
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { ...request.params, targetUri: 'file:///private/note.md' },
    }),
    false
  );
});

test('embed invalidation accepts only opaque subscription IDs and an optional full refresh', () => {
  const request = {
    ...ready,
    method: 'embed.resolve',
    params: { destination: '![[note]]', subscriptionId: 'embed-1' },
  };
  equal(isWebviewToHostMessage(request), true);
  equal(isWebviewToHostMessage({ ...request, method: 'embed.open' }), false);
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { ...request.params, subscriptionId: 'C:/private/note.md' },
    }),
    false
  );
  const event = { ...envelope, type: 'event', event: 'embed.invalidated' };
  for (const ids of [['embed-1', 'embed-2'], null]) {
    equal(isHostToWebviewMessage({ ...event, payload: { ids } }), true);
  }
  for (const payload of [
    { ids: [] },
    { ids: ['file:///private/note.md'] },
    { ids: Array(513).fill('embed-1') },
    { ids: ['embed-1'], targetUri: 'file:///private/note.md' },
  ]) {
    equal(isHostToWebviewMessage({ ...event, payload }), false);
  }
});

test('embed.resolve responses contain bounded Markdown and safe status fields', () => {
  const response = {
    ...readyResponse,
    method: 'embed.resolve',
    result: {
      status: 'ok',
      content: '# Note\nBody',
      displayTitle: 'Note',
    },
  };
  equal(isHostToWebviewMessage(response), true);
  equal(
    isHostToWebviewMessage({
      ...response,
      result: { status: 'error', content: '', reason: 'read' },
    }),
    true
  );
  for (const result of [
    { status: 'unknown', content: '' },
    { status: 'missing', content: 'C:/private/note.md' },
    { status: 'ok', content: '# Note', targetUri: 'file:///private/note.md' },
    { status: 'ok', content: '# Note', html: '<script>bad()</script>' },
    { status: 'ok', content: 'x'.repeat(256 * 1024 + 1) },
    { status: 'error', content: '', reason: 'C:/private/note.md' },
  ]) {
    equal(isHostToWebviewMessage({ ...response, result }), false);
  }
});

test('media.open permits only a destination and a narrow success result', () => {
  equal(isWebviewToHostMessage(openMedia), true);
  equal(
    isWebviewToHostMessage({
      ...openMedia,
      params: { destination: './clip.mp4', documentUri: 'file:///private' },
    }),
    false
  );
  equal(
    isHostToWebviewMessage({
      ...readyResponse,
      method: 'media.open',
      result: { opened: true },
    }),
    true
  );
  equal(
    isHostToWebviewMessage({
      ...readyResponse,
      method: 'media.open',
      result: { opened: true, fsPath: 'C:/private' },
    }),
    false
  );
});

test('bounds image request and response payloads', () => {
  equal(
    isWebviewToHostMessage({
      ...image,
      params: { destination: 'x'.repeat(MAX_IMAGE_DESTINATION_LENGTH) },
    }),
    true
  );
  for (const destination of [
    '',
    'x'.repeat(MAX_IMAGE_DESTINATION_LENGTH + 1),
    42,
  ]) {
    equal(isWebviewToHostMessage({ ...image, params: { destination } }), false);
  }
  equal(
    isWebviewToHostMessage({
      ...image,
      params: { destination: 'cat.png', documentUri: 'file:///secret' },
    }),
    false
  );
  const response = {
    ...readyResponse,
    method: 'image.resolve',
    result: { mime: 'image/png', base64: 'iVBORw0KGgo=' },
  };
  equal(isHostToWebviewMessage(response), true);
  equal(
    isHostToWebviewMessage({
      ...response,
      result: { ...response.result, mime: 'image/svg+xml' },
    }),
    false
  );
  equal(
    isHostToWebviewMessage({
      ...response,
      result: {
        ...response.result,
        base64: 'x'.repeat(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4),
      },
    }),
    false
  );
});

test('accepts success responses for every method and an RPC error', () => {
  for (const message of [
    readyResponse,
    { ...readyResponse, method: readSnapshot.method },
    applyResponse,
    saveResponse,
    failedResponse,
    { ...failedResponse, method: save.method },
  ]) {
    equal(isHostToWebviewMessage(message), true);
  }
});

test('accepts status and patches from both origins with a version jump', () => {
  const origin = {
    kind: 'editor',
    sessionId: 'another-session',
    requestId: apply.id,
  };
  for (const message of [
    status,
    patch,
    { ...patch, payload: { ...patch.payload, origin } },
  ]) {
    equal(isHostToWebviewMessage(message), true);
  }
});

const invalidRequests: [string, unknown][] = [
  ['null', null],
  ['an array', []],
  ['a different channel', { ...apply, channel: 'other' }],
  ['a different protocol version', { ...apply, protocol: 2 }],
  ['an empty session ID', { ...apply, sessionId: '' }],
  ['an empty request ID', { ...apply, id: '' }],
  ['an unknown request method', { ...apply, method: 'document.delete' }],
  ['a response in the webview-to-host direction', readyResponse],
  ['missing apply changes', { ...apply, params: { base } }],
  ['missing save base', { ...save, params: {} }],
  [
    'invalid save document ID',
    { ...save, params: { base: { ...base, documentId: '' } } },
  ],
  [
    'invalid save version',
    { ...save, params: { base: { ...base, version: -1 } } },
  ],
  ['extra save params', { ...save, params: { base, changes } }],
  ['array params for an empty request', { ...ready, params: [] }],
  ['extra params for an empty request', { ...readSnapshot, params: { base } }],
  ['a null change', { ...apply, params: { base, changes: [null] } }],
  [
    'an empty document ID',
    {
      ...apply,
      params: { ...apply.params, base: { ...base, documentId: '' } },
    },
  ],
];

for (const [description, message] of invalidRequests) {
  test(`rejects ${description}`, () => {
    equal(isWebviewToHostMessage(message), false);
  });
}

const invalidChanges: [string, TextChange[]][] = [
  [
    'a negative line',
    [
      {
        ...change(0, 1),
        range: {
          start: { line: -1, character: 0 },
          end: { line: 0, character: 1 },
        },
      },
    ],
  ],
  ['a fractional character', [change(0.5, 1)]],
  ['an unsafe character', [change(0, Number.MAX_SAFE_INTEGER + 1)]],
  ['a reversed range', [change(2, 1)]],
  ['unsorted changes', [change(3, 4), change(0, 1)]],
  ['overlapping changes', [change(0, 3), change(2, 4)]],
  ['two insertions at the same position', [change(0, 0), change(0, 0)]],
  ['an insertion at the start of another change', [change(0, 0), change(0, 2)]],
  ['CRLF inserted text', [change(0, 0, 'first\r\nsecond')]],
];

for (const [description, changes] of invalidChanges) {
  test(`rejects ${description} in requests and patches`, () => {
    equal(
      isWebviewToHostMessage({ ...apply, params: { base, changes } }),
      false
    );
    equal(
      isHostToWebviewMessage({
        ...patch,
        payload: { ...patch.payload, changes },
      }),
      false
    );
  });
}

for (const version of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
  test(`rejects document version ${version}`, () => {
    const revision = { ...base, version };
    equal(
      isWebviewToHostMessage({ ...apply, params: { base: revision, changes } }),
      false
    );
    equal(
      isHostToWebviewMessage({
        ...status,
        payload: { ...status.payload, revision },
      }),
      false
    );
  });
}

const invalidHostMessages: [string, unknown][] = [
  ['null from the host', null],
  ['an array from the host', []],
  ['a host message with the wrong protocol', { ...patch, protocol: '1' }],
  ['a request in the host-to-webview direction', apply],
  ['an unknown event', { ...status, event: 'document.deleted' }],
  [
    'a response for an unknown method',
    { ...failedResponse, method: 'document.delete' },
  ],
  ['an empty response ID', { ...readyResponse, id: '' }],
  [
    'a response with a non-boolean success flag',
    { ...readyResponse, ok: 'true' },
  ],
  [
    'an apply result with a non-boolean changed field',
    { ...applyResponse, result: { revision: next, changed: 'true' } },
  ],
  [
    'an apply result for a snapshot response',
    { ...readyResponse, result: applyResponse.result },
  ],
  [
    'an apply result for a save response',
    { ...saveResponse, result: applyResponse.result },
  ],
  [
    'a save result with an invalid revision',
    {
      ...saveResponse,
      result: { ...saveResponse.result, revision: { ...next, version: -1 } },
    },
  ],
  [
    'a save result with an invalid dirty flag',
    {
      ...saveResponse,
      result: { ...saveResponse.result, status: { eol: 'LF', dirty: 0 } },
    },
  ],
  [
    'a save success with an error',
    { ...saveResponse, error: failedResponse.error },
  ],
  [
    'an error with a non-string message',
    { ...failedResponse, error: { code: 'error', message: 42 } },
  ],
  [
    'an error response that also has a result',
    { ...failedResponse, result: applyResponse.result },
  ],
  [
    'a success response that also has an error',
    { ...readyResponse, error: failedResponse.error },
  ],
  [
    'a snapshot without status',
    {
      ...readyResponse,
      result: { revision: base, uri: snapshot.uri, text: snapshot.text },
    },
  ],
  [
    'a snapshot with CRLF text',
    { ...readyResponse, result: { ...snapshot, text: 'note\r\n' } },
  ],
  [
    'an unsupported EOL',
    {
      ...status,
      payload: { revision: next, status: { eol: 'CR', dirty: false } },
    },
  ],
  [
    'a non-boolean dirty flag',
    { ...status, payload: { revision: next, status: { eol: 'LF', dirty: 0 } } },
  ],
  [
    'a patch for two different documents',
    {
      ...patch,
      payload: { ...patch.payload, next: { ...next, documentId: 'other' } },
    },
  ],
  [
    'a patch with no version advance',
    { ...patch, payload: { ...patch.payload, next: base } },
  ],
  [
    'a patch with a decreasing version',
    { ...patch, payload: { ...patch.payload, base: next, next: base } },
  ],
  [
    'a patch with an unknown origin',
    { ...patch, payload: { ...patch.payload, origin: { kind: 'other' } } },
  ],
  [
    'an editor origin without a request ID',
    {
      ...patch,
      payload: {
        ...patch.payload,
        origin: { kind: 'editor', sessionId: envelope.sessionId },
      },
    },
  ],
];

for (const [description, message] of invalidHostMessages) {
  test(`rejects ${description}`, () => {
    equal(isHostToWebviewMessage(message), false);
  });
}

test('media resolve accepts only the raw destination and cancel only a request id', () => {
  const request = { ...image, method: 'media.resolve' };
  equal(
    isWebviewToHostMessage({ ...request, params: { destination: 'a.wav' } }),
    true
  );
  for (const params of [
    { destination: '' },
    { destination: 'x'.repeat(MAX_MEDIA_DESTINATION_LENGTH + 1) },
    { destination: 'a.wav', documentUri: 'file:///private' },
    { destination: 'a.wav', root: 'private' },
    { destination: 42 },
  ]) {
    equal(isWebviewToHostMessage({ ...request, params }), false);
  }
  const cancel = { ...request, method: 'media.cancel' };
  equal(
    isWebviewToHostMessage({ ...cancel, params: { requestId: 'pending' } }),
    true
  );
  equal(
    isWebviewToHostMessage({
      ...cancel,
      params: { requestId: 'pending', destination: 'a.wav' },
    }),
    false
  );
});

test('media resolve validates the copied ArrayBuffer, MIME and size', () => {
  const response = {
    ...image,
    type: 'response',
    method: 'media.resolve',
    ok: true,
  };
  const bytes = Uint8Array.of(0, 128, 255).buffer;
  equal(
    isHostToWebviewMessage(
      structuredClone({ ...response, result: { mime: 'audio/wav', bytes } })
    ),
    true
  );
  equal(
    isHostToWebviewMessage({
      ...response,
      result: { mime: 'video/mp4', bytes: new ArrayBuffer(MAX_MEDIA_BYTES) },
    }),
    true
  );
  for (const result of [
    { mime: 'audio/wav', bytes: new ArrayBuffer(0) },
    { mime: 'audio/wav', bytes: new ArrayBuffer(MAX_MEDIA_BYTES + 1) },
    { mime: 'video/webm', bytes },
    { mime: 'audio/wav', bytes: new Uint8Array(bytes) },
    { mime: 'audio/wav', bytes: 'AAAA' },
    { mime: 'audio/wav', bytes, url: 'file:///private' },
  ]) {
    equal(isHostToWebviewMessage({ ...response, result }), false);
  }
});

test('link.open validates revision, position and narrow status outcomes', () => {
  const openLink = {
    ...ready,
    method: 'link.open',
    params: {
      revision: base,
      position: { line: 0, character: 4 },
    },
  };
  equal(isWebviewToHostMessage(openLink), true);
  for (const params of [
    {},
    { revision: base },
    { position: { line: 0, character: 4 } },
    { revision: { ...base, version: -1 }, position: { line: 0, character: 4 } },
    { revision: base, position: { line: -1, character: 0 } },
    {
      revision: base,
      position: { line: 0, character: 4 },
      uri: 'file:///etc/passwd',
    },
    {
      revision: base,
      position: { line: 0, character: 4 },
      command: 'vscode.open',
    },
  ]) {
    equal(isWebviewToHostMessage({ ...openLink, params }), false);
  }

  for (const status of [
    'opened',
    'unsupported',
    'missing',
    'ambiguous',
    'stale',
    'error',
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'link.open',
        result: { status },
      }),
      true
    );
  }
  for (const result of [
    {},
    { status: 'created' },
    { status: 'opened', targetUri: 'file:///workspace/note.md' },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'link.open',
        result,
      }),
      false
    );
  }
});

test('editor.reveal validates revision and range in host-to-webview direction only', () => {
  const revealEvent = {
    ...envelope,
    type: 'event',
    event: 'editor.reveal',
    payload: {
      revision: base,
      range: {
        start: { line: 3, character: 0 },
        end: { line: 3, character: 12 },
      },
    },
  };
  equal(isHostToWebviewMessage(revealEvent), true);
  equal(isWebviewToHostMessage(revealEvent), false);

  for (const payload of [
    {},
    { revision: base },
    { range: revealEvent.payload.range },
    { revision: { ...base, version: -1 }, range: revealEvent.payload.range },
    {
      revision: base,
      range: {
        start: { line: 5, character: 0 },
        end: { line: 2, character: 0 },
      },
    },
    {
      revision: base,
      range: revealEvent.payload.range,
      uri: 'file:///workspace/note.md',
    },
  ]) {
    equal(isHostToWebviewMessage({ ...revealEvent, payload }), false);
  }
});

test('completion.provide validates request parameters and bounded wire-safe responses', () => {
  const req = {
    ...ready,
    method: 'completion.provide',
    params: { revision: base, position: { line: 0, character: 4 } },
  };
  equal(isWebviewToHostMessage(req), true);

  for (const params of [
    {},
    { revision: base },
    { revision: base, position: { line: 0, character: 4 }, query: 'abc' },
    { revision: { ...base, version: -1 }, position: { line: 0, character: 4 } },
    { revision: base, position: { line: -1, character: 0 } },
  ]) {
    equal(isWebviewToHostMessage({ ...req, params }), false);
  }

  for (const result of [
    { status: 'none' },
    { status: 'stale' },
    { status: 'error' },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: false,
      items: [
        {
          label: 'Note',
          insertText: 'note',
          kind: 'note',
          detail: 'folder/note.md',
          filterText: 'Note note',
        },
        {
          label: 'Heading One',
          insertText: 'Heading One',
          kind: 'section',
        },
        {
          label: '^blk-1',
          insertText: '^blk-1',
          kind: 'block',
          detail: 'paragraph',
        },
        {
          label: 'project/alpha',
          insertText: 'project/alpha',
          kind: 'tag',
        },
      ],
    },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'completion.provide',
        result,
      }),
      true
    );
  }

  for (const result of [
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      items: [],
    },
    {
      status: 'ok',
      from: { line: 0, character: 5 },
      to: { line: 0, character: 2 },
      truncated: false,
      items: [],
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: false,
      items: [{ label: 'Bad', insertText: 'bad]]', kind: 'section' }],
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: false,
      items: [{ label: 'Bad', insertText: 'bad\nline', kind: 'block' }],
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: false,
      items: [{ label: 'Bad', insertText: 'bad', kind: 'unknown' }],
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: false,
      items: [
        { label: 'Bad', insertText: 'bad', kind: 'tag', uri: 'file:///x' },
      ],
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: true,
      items: Array.from({ length: 400 }, (_, i) => ({
        label: `${'a'.repeat(400)}-${i}`,
        insertText: `${'a'.repeat(400)}-${i}`,
        kind: 'tag',
      })),
    },
    {
      status: 'ok',
      from: { line: 0, character: 2 },
      to: { line: 0, character: 4 },
      truncated: true,
      items: Array.from({ length: 501 }, (_, i) => ({
        label: `n${i}`,
        insertText: `n${i}`,
        kind: 'note',
      })),
    },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'completion.provide',
        result,
      }),
      false
    );
  }
});

test('hover.provide validates request params and bounded hover results', () => {
  const request = {
    ...envelope,
    type: 'request',
    id: 'hover-1',
    method: 'hover.provide',
    params: {
      revision: base,
      position: { line: 0, character: 4 },
    },
  };
  equal(isWebviewToHostMessage(request), true);
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { ...request.params, extra: true },
    }),
    false
  );
  equal(
    isWebviewToHostMessage({
      ...request,
      params: { revision: base, position: { line: -1, character: 0 } },
    }),
    false
  );

  const validRange = {
    start: { line: 0, character: 2 },
    end: { line: 0, character: 10 },
  };
  for (const result of [
    { status: 'none' },
    { status: 'stale' },
    { status: 'error' },
    {
      status: 'ok',
      kind: 'note',
      range: validRange,
      title: 'Target Note',
      subtitle: 'folder/target.md',
      content: 'Preview body',
      truncated: false,
    },
    {
      status: 'ok',
      kind: 'section',
      range: validRange,
      title: 'Target Note › Heading',
      content: 'Section body',
      truncated: true,
      extraLines: 12,
    },
    {
      status: 'ok',
      kind: 'block',
      range: validRange,
      title: 'Target Note › ^blk-1',
      content: 'Block body',
      truncated: false,
    },
    {
      status: 'ok',
      kind: 'media',
      range: validRange,
      title: 'diagram.png',
      subtitle: 'Image • assets/diagram.png',
    },
    {
      status: 'ok',
      kind: 'ambiguous',
      range: validRange,
      title: 'dup',
      candidates: ['a/dup.md', 'b/dup.md'],
      totalCandidates: 2,
    },
    {
      status: 'ok',
      kind: 'missing',
      range: validRange,
      title: 'missing',
      reason: 'note',
    },
    {
      status: 'ok',
      kind: 'missing',
      range: validRange,
      title: 'target#Unknown',
      reason: 'fragment',
    },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'hover.provide',
        result,
      }),
      true
    );
  }

  for (const result of [
    { status: 'none', extra: 1 },
    {
      status: 'ok',
      kind: 'note',
      range: {
        start: { line: 0, character: 10 },
        end: { line: 0, character: 2 },
      },
      title: 'Target',
      content: 'Body',
      truncated: false,
    },
    {
      status: 'ok',
      kind: 'note',
      range: validRange,
      title: 't'.repeat(513),
      content: 'Body',
      truncated: false,
    },
    {
      status: 'ok',
      kind: 'note',
      range: validRange,
      title: 'Target',
      subtitle: 's'.repeat(513),
      content: 'Body',
      truncated: false,
    },
    {
      status: 'ok',
      kind: 'note',
      range: validRange,
      title: 'Target',
      content: 'x'.repeat(16 * 1024 + 1),
      truncated: true,
    },
    {
      status: 'ok',
      kind: 'note',
      range: validRange,
      title: 'Target',
      content: 'Body',
      truncated: false,
      targetUri: 'file:///secret',
    },
    {
      status: 'ok',
      kind: 'ambiguous',
      range: validRange,
      title: 'dup',
      candidates: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md'],
      totalCandidates: 6,
    },
    {
      status: 'ok',
      kind: 'ambiguous',
      range: validRange,
      title: 'dup',
      candidates: ['a.md', 'b.md'],
      totalCandidates: 1,
    },
    {
      status: 'ok',
      kind: 'missing',
      range: validRange,
      title: 'missing',
      reason: 'other',
    },
    {
      status: 'ok',
      kind: 'media',
      range: validRange,
      title: 'pic.png',
      bytes: 'abc',
    },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'hover.provide',
        result,
      }),
      false
    );
  }
});

test('media.save validates bounded ArrayBuffer requests and safe results', () => {
  const validBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
  const saveReq = {
    ...envelope,
    type: 'request',
    id: 'media-save-1',
    method: 'media.save',
    params: {
      fileName: 'diagram.png',
      mimeType: 'image/png',
      data: validBytes,
    },
  };
  equal(isWebviewToHostMessage(saveReq), true);
  equal(
    isWebviewToHostMessage({
      ...saveReq,
      params: { data: validBytes },
    }),
    true
  );

  for (const params of [
    {},
    { data: new ArrayBuffer(0) },
    { data: new ArrayBuffer(MAX_MEDIA_BYTES + 1) },
    { data: 'base64-not-allowed' },
    { data: [1, 2, 3] },
    { data: validBytes, fileName: '' },
    { data: validBytes, fileName: 'x'.repeat(256) },
    { data: validBytes, fileName: 'bad\0name.png' },
    { data: validBytes, fileName: 'bad\nname.png' },
    { data: validBytes, mimeType: '' },
    { data: validBytes, mimeType: 'x'.repeat(129) },
    { data: validBytes, targetFolder: '../outside' },
    { data: validBytes, extra: true },
  ]) {
    equal(isWebviewToHostMessage({ ...saveReq, params }), false);
  }

  for (const result of [
    {
      ok: true,
      relativePath: 'attachments/diagram.png',
      markdown: '![](attachments/diagram.png)',
    },
    {
      ok: false,
      code: 'unsupported-type',
      message: 'Unsupported media type.',
    },
    {
      ok: false,
      code: 'too-large',
      message: 'Media exceeds size limit.',
    },
    {
      ok: false,
      code: 'invalid-destination',
      message: 'Invalid attachment folder.',
    },
    {
      ok: false,
      code: 'untrusted-or-outside-workspace',
      message: 'Workspace untrusted or path outside workspace.',
    },
    {
      ok: false,
      code: 'untitled-document',
      message: 'Save the note first.',
    },
    {
      ok: false,
      code: 'write-failed',
      message: 'Could not write file.',
    },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'media.save',
        result,
      }),
      true
    );
  }

  for (const result of [
    { ok: true, relativePath: '', markdown: '![](a.png)' },
    { ok: true, relativePath: 'a.png', markdown: '' },
    { ok: true, relativePath: 'a.png', markdown: '![](a.png)', extra: 1 },
    { ok: false, code: 'unknown-code', message: 'nope' },
    { ok: false, code: 'write-failed', message: 123 },
    { ok: false, code: 'write-failed', message: 'err', extra: 1 },
  ]) {
    equal(
      isHostToWebviewMessage({
        ...readyResponse,
        method: 'media.save',
        result,
      }),
      false
    );
  }
});
