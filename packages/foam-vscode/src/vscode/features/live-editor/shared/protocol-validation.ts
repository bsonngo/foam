import {
  MAX_COMPLETION_ITEMS,
  MAX_COMPLETION_PAYLOAD_BYTES,
  MAX_COMPLETION_TEXT_LENGTH,
  MAX_HOVER_CANDIDATES,
  MAX_HOVER_CANDIDATE_LENGTH,
  MAX_HOVER_CONTENT_BYTES,
  MAX_HOVER_LINES,
  MAX_HOVER_PAYLOAD_BYTES,
  MAX_HOVER_SUBTITLE_LENGTH,
  MAX_HOVER_TITLE_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DESTINATION_LENGTH,
  MAX_EMBED_CONTENT_BYTES,
  MAX_EMBED_DESTINATION_LENGTH,
  MAX_EMBED_SUBSCRIPTIONS,
  MAX_MEDIA_BYTES,
  MAX_MEDIA_DESTINATION_LENGTH,
  MAX_MEDIA_SAVE_FILENAME_LENGTH,
  MAX_MEDIA_SAVE_MIME_LENGTH,
  PROTOCOL_VERSION,
  RPC_CHANNEL,
} from './protocol';
import type {
  ChangeOrigin,
  CompletionItemWire,
  CompletionProvideResult,
  DocumentPatch,
  DocumentRevision,
  DocumentSnapshot,
  DocumentStatus,
  HostToWebviewMessage,
  HoverProvideResult,
  MediaResult,
  MediaSaveParams,
  MediaSaveResult,
  NoteEmbedRpcResult,
  RpcError,
  RpcResponse,
  TextChange,
  TextPosition,
  TextRange,
  WebviewToHostMessage,
} from './protocol';

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isEmbedSubscription(value: unknown): value is string {
  return typeof value === 'string' && /^embed-[0-9]{1,15}$/.test(value);
}

function isCompletionText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_COMPLETION_TEXT_LENGTH &&
    !value.includes('\n') &&
    !value.includes('\r')
  );
}

function isCompletionItem(value: unknown): value is CompletionItemWire {
  if (!isRecord(value)) {
    return false;
  }
  const allowedKeys = new Set([
    'label',
    'insertText',
    'kind',
    'detail',
    'filterText',
  ]);
  if (
    Reflect.ownKeys(value).some(
      key => typeof key !== 'string' || !allowedKeys.has(key)
    )
  ) {
    return false;
  }
  if (
    !isCompletionText(value.label) ||
    !isCompletionText(value.insertText) ||
    value.insertText.includes(']]') ||
    (value.kind !== 'note' &&
      value.kind !== 'attachment' &&
      value.kind !== 'alias' &&
      value.kind !== 'placeholder' &&
      value.kind !== 'section' &&
      value.kind !== 'block' &&
      value.kind !== 'tag')
  ) {
    return false;
  }
  if (
    (Object.hasOwn(value, 'detail') && !isCompletionText(value.detail)) ||
    (Object.hasOwn(value, 'filterText') && !isCompletionText(value.filterText))
  ) {
    return false;
  }
  return true;
}

function isCompletionResult(value: unknown): value is CompletionProvideResult {
  if (!isRecord(value) || !Object.hasOwn(value, 'status')) {
    return false;
  }
  if (
    value.status === 'none' ||
    value.status === 'stale' ||
    value.status === 'error'
  ) {
    return Reflect.ownKeys(value).length === 1;
  }
  if (
    value.status !== 'ok' ||
    Reflect.ownKeys(value).length !== 5 ||
    !Object.hasOwn(value, 'from') ||
    !Object.hasOwn(value, 'to') ||
    !Object.hasOwn(value, 'items') ||
    !Object.hasOwn(value, 'truncated') ||
    !isPosition(value.from) ||
    !isPosition(value.to) ||
    value.from.line !== value.to.line ||
    comparePositions(value.from, value.to) > 0 ||
    typeof value.truncated !== 'boolean' ||
    !Array.isArray(value.items) ||
    value.items.length > MAX_COMPLETION_ITEMS ||
    !value.items.every(isCompletionItem)
  ) {
    return false;
  }
  return (
    new TextEncoder().encode(JSON.stringify(value.items)).byteLength <=
    MAX_COMPLETION_PAYLOAD_BYTES
  );
}

function hasOnlyAllowedKeys(
  value: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>
): boolean {
  return Reflect.ownKeys(value).every(
    key => typeof key === 'string' && allowedKeys.has(key)
  );
}

function isBoundedString(
  value: unknown,
  maxLength: number,
  allowEmpty = false
): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || value.length > 0) &&
    value.length <= maxLength &&
    !value.includes('\r')
  );
}

function isHoverResult(value: unknown): value is HoverProvideResult {
  if (!isRecord(value) || !Object.hasOwn(value, 'status')) {
    return false;
  }
  if (
    value.status === 'none' ||
    value.status === 'stale' ||
    value.status === 'error'
  ) {
    return Reflect.ownKeys(value).length === 1;
  }
  if (
    value.status !== 'ok' ||
    !Object.hasOwn(value, 'kind') ||
    !Object.hasOwn(value, 'range') ||
    !Object.hasOwn(value, 'title') ||
    !isRange(value.range) ||
    !isBoundedString(value.title, MAX_HOVER_TITLE_LENGTH)
  ) {
    return false;
  }

  switch (value.kind) {
    case 'note':
    case 'section':
    case 'block': {
      const allowed = new Set([
        'status',
        'kind',
        'range',
        'title',
        'subtitle',
        'content',
        'truncated',
        'extraLines',
      ]);
      if (
        !hasOnlyAllowedKeys(value, allowed) ||
        typeof value.truncated !== 'boolean' ||
        typeof value.content !== 'string' ||
        value.content.includes('\r') ||
        new TextEncoder().encode(value.content).byteLength >
          MAX_HOVER_CONTENT_BYTES
      ) {
        return false;
      }
      if (
        value.content.length > 0 &&
        value.content.split('\n').length > MAX_HOVER_LINES
      ) {
        return false;
      }
      if (
        Object.hasOwn(value, 'subtitle') &&
        !isBoundedString(value.subtitle, MAX_HOVER_SUBTITLE_LENGTH)
      ) {
        return false;
      }
      if (
        Object.hasOwn(value, 'extraLines') &&
        !isNonNegativeInteger(value.extraLines)
      ) {
        return false;
      }
      break;
    }
    case 'media': {
      const allowed = new Set(['status', 'kind', 'range', 'title', 'subtitle']);
      if (
        !hasOnlyAllowedKeys(value, allowed) ||
        (Object.hasOwn(value, 'subtitle') &&
          !isBoundedString(value.subtitle, MAX_HOVER_SUBTITLE_LENGTH))
      ) {
        return false;
      }
      break;
    }
    case 'ambiguous': {
      const allowed = new Set([
        'status',
        'kind',
        'range',
        'title',
        'candidates',
        'totalCandidates',
      ]);
      if (
        !hasOnlyAllowedKeys(value, allowed) ||
        !Array.isArray(value.candidates) ||
        value.candidates.length > MAX_HOVER_CANDIDATES ||
        !value.candidates.every(candidate =>
          isBoundedString(candidate, MAX_HOVER_CANDIDATE_LENGTH)
        ) ||
        !isNonNegativeInteger(value.totalCandidates) ||
        value.totalCandidates < value.candidates.length
      ) {
        return false;
      }
      break;
    }
    case 'missing': {
      const allowed = new Set(['status', 'kind', 'range', 'title', 'reason']);
      if (
        !hasOnlyAllowedKeys(value, allowed) ||
        (value.reason !== 'note' && value.reason !== 'fragment')
      ) {
        return false;
      }
      break;
    }
    default:
      return false;
  }

  return (
    new TextEncoder().encode(JSON.stringify(value)).byteLength <=
    MAX_HOVER_PAYLOAD_BYTES
  );
}
function isLinkOpenStatus(value: unknown): boolean {
  return (
    value === 'opened' ||
    value === 'unsupported' ||
    value === 'missing' ||
    value === 'ambiguous' ||
    value === 'stale' ||
    value === 'error'
  );
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function hasEnvelope(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    value.channel === RPC_CHANNEL &&
    value.protocol === PROTOCOL_VERSION &&
    isId(value.sessionId)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPosition(value: unknown): value is TextPosition {
  return (
    isRecord(value) &&
    isNonNegativeInteger(value.line) &&
    isNonNegativeInteger(value.character)
  );
}

function comparePositions(left: TextPosition, right: TextPosition): number {
  return left.line - right.line || left.character - right.character;
}

function isRange(value: unknown): value is TextRange {
  return (
    isRecord(value) &&
    isPosition(value.start) &&
    isPosition(value.end) &&
    comparePositions(value.start, value.end) <= 0
  );
}

function isLfText(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\r');
}

function isNoteEmbedResult(value: unknown): value is NoteEmbedRpcResult {
  if (
    !isRecord(value) ||
    !Object.hasOwn(value, 'status') ||
    !Object.hasOwn(value, 'content') ||
    (value.status !== 'ok' &&
      value.status !== 'missing' &&
      value.status !== 'ambiguous' &&
      value.status !== 'unsafe' &&
      value.status !== 'error' &&
      value.status !== 'truncated' &&
      value.status !== 'cycle' &&
      value.status !== 'depth') ||
    typeof value.content !== 'string' ||
    value.content.length > MAX_EMBED_CONTENT_BYTES ||
    new TextEncoder().encode(value.content).byteLength > MAX_EMBED_CONTENT_BYTES
  ) {
    return false;
  }

  const allowedKeys = new Set(['status', 'content', 'displayTitle', 'reason']);
  if (
    Reflect.ownKeys(value).some(
      key => typeof key !== 'string' || !allowedKeys.has(key)
    )
  ) {
    return false;
  }
  if (
    (Object.hasOwn(value, 'displayTitle') &&
      typeof value.displayTitle !== 'string') ||
    (Object.hasOwn(value, 'reason') &&
      value.reason !== 'note' &&
      value.reason !== 'fragment' &&
      value.reason !== 'path' &&
      value.reason !== 'scheme' &&
      value.reason !== 'read')
  ) {
    return false;
  }

  return (
    value.status === 'ok' ||
    value.status === 'truncated' ||
    value.content.length === 0
  );
}

function isChanges(value: unknown): value is TextChange[] {
  if (!Array.isArray(value)) {
    return false;
  }
  const changes: readonly unknown[] = value;
  let previous: TextRange | undefined;
  for (const change of changes) {
    if (!isRecord(change) || !isRange(change.range) || !isLfText(change.text)) {
      return false;
    }
    const { range } = change;
    if (
      previous &&
      (comparePositions(previous.start, range.start) >= 0 ||
        comparePositions(previous.end, range.start) > 0)
    ) {
      return false;
    }
    previous = range;
  }
  return true;
}

function isRevision(value: unknown): value is DocumentRevision {
  return (
    isRecord(value) &&
    isId(value.documentId) &&
    isNonNegativeInteger(value.version)
  );
}

function isStatus(value: unknown): value is DocumentStatus {
  return (
    isRecord(value) &&
    (value.eol === 'LF' || value.eol === 'CRLF') &&
    typeof value.dirty === 'boolean'
  );
}

function isRevisionStatus(value: unknown): boolean {
  return (
    isRecord(value) && isRevision(value.revision) && isStatus(value.status)
  );
}

function isSnapshot(value: unknown): value is DocumentSnapshot {
  return (
    isRecord(value) &&
    isRevision(value.revision) &&
    isId(value.uri) &&
    isLfText(value.text) &&
    isStatus(value.status)
  );
}

function isOrigin(value: unknown): value is ChangeOrigin {
  return (
    isRecord(value) &&
    (value.kind === 'external' ||
      (value.kind === 'editor' &&
        isId(value.sessionId) &&
        isId(value.requestId)))
  );
}

function isPatch(value: unknown): value is DocumentPatch {
  return (
    isRecord(value) &&
    isRevision(value.base) &&
    isRevision(value.next) &&
    value.base.documentId === value.next.documentId &&
    value.next.version > value.base.version &&
    isChanges(value.changes) &&
    isOrigin(value.origin) &&
    isStatus(value.status)
  );
}

function isRpcError(value: unknown): value is RpcError {
  return (
    isRecord(value) && isId(value.code) && typeof value.message === 'string'
  );
}

export function isImageResult(
  value: unknown
): value is Extract<
  RpcResponse,
  { method: 'image.resolve'; ok: true }
>['result'] {
  if (
    !isRecord(value) ||
    (value.mime !== 'image/png' &&
      value.mime !== 'image/jpeg' &&
      value.mime !== 'image/gif' &&
      value.mime !== 'image/webp') ||
    typeof value.base64 !== 'string' ||
    value.base64.length === 0 ||
    value.base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
  ) {
    return false;
  }
  const base64 = value.base64;
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      base64
    )
  ) {
    return false;
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding <= MAX_IMAGE_BYTES;
}

export function isWebviewToHostMessage(
  value: unknown
): value is WebviewToHostMessage {
  if (!hasEnvelope(value) || value.type !== 'request' || !isId(value.id)) {
    return false;
  }

  const { params } = value;
  switch (value.method) {
    case 'session.ready':
    case 'document.snapshot':
      return isRecord(params) && Reflect.ownKeys(params).length === 0;
    case 'document.apply':
      return (
        isRecord(params) && isRevision(params.base) && isChanges(params.changes)
      );
    case 'document.save':
      return (
        isRecord(params) &&
        Reflect.ownKeys(params).length === 1 &&
        Object.hasOwn(params, 'base') &&
        isRevision(params.base)
      );
    case 'image.resolve':
    case 'media.resolve':
    case 'media.open':
    case 'embed.resolve':
    case 'embed.open':
      return (
        isRecord(params) &&
        (Reflect.ownKeys(params).length === 1 ||
          (value.method === 'embed.resolve' &&
            Reflect.ownKeys(params).length === 2 &&
            Object.hasOwn(params, 'subscriptionId') &&
            isEmbedSubscription(params.subscriptionId))) &&
        Object.hasOwn(params, 'destination') &&
        typeof params.destination === 'string' &&
        params.destination.trim().length > 0 &&
        params.destination.length <=
          (value.method === 'image.resolve'
            ? MAX_IMAGE_DESTINATION_LENGTH
            : value.method === 'embed.resolve' || value.method === 'embed.open'
            ? MAX_EMBED_DESTINATION_LENGTH
            : MAX_MEDIA_DESTINATION_LENGTH)
      );
    case 'media.cancel':
      return (
        isRecord(params) &&
        Reflect.ownKeys(params).length === 1 &&
        Object.hasOwn(params, 'requestId') &&
        isId(params.requestId)
      );
    case 'media.save':
      return isMediaSaveParams(params);
    case 'embed.unsubscribe':
      return (
        isRecord(params) &&
        Reflect.ownKeys(params).length === 1 &&
        Object.hasOwn(params, 'subscriptionId') &&
        isEmbedSubscription(params.subscriptionId)
      );
    case 'link.open':
    case 'completion.provide':
    case 'hover.provide':
      return (
        isRecord(params) &&
        Reflect.ownKeys(params).length === 2 &&
        Object.hasOwn(params, 'revision') &&
        Object.hasOwn(params, 'position') &&
        isRevision(params.revision) &&
        isPosition(params.position)
      );
    default:
      return false;
  }
}

export function isHostToWebviewMessage(
  value: unknown
): value is HostToWebviewMessage {
  if (!hasEnvelope(value)) {
    return false;
  }

  if (value.type === 'event') {
    const { payload } = value;
    switch (value.event) {
      case 'embed.invalidated':
        return (
          isRecord(payload) &&
          Reflect.ownKeys(payload).length === 1 &&
          Object.hasOwn(payload, 'ids') &&
          (payload.ids === null ||
            (Array.isArray(payload.ids) &&
              payload.ids.length > 0 &&
              payload.ids.length <= MAX_EMBED_SUBSCRIPTIONS &&
              payload.ids.every(isEmbedSubscription)))
        );
      case 'document.changed':
        return isPatch(payload);
      case 'document.status':
        return isRevisionStatus(payload);
      case 'editor.reveal':
        return (
          isRecord(payload) &&
          Reflect.ownKeys(payload).length === 2 &&
          Object.hasOwn(payload, 'revision') &&
          Object.hasOwn(payload, 'range') &&
          isRevision(payload.revision) &&
          isRange(payload.range)
        );
      default:
        return false;
    }
  }

  if (value.type !== 'response' || !isId(value.id)) {
    return false;
  }

  const { method, result } = value;
  if (
    method !== 'session.ready' &&
    method !== 'document.snapshot' &&
    method !== 'document.apply' &&
    method !== 'document.save' &&
    method !== 'image.resolve' &&
    method !== 'media.resolve' &&
    method !== 'media.cancel' &&
    method !== 'media.open' &&
    method !== 'media.save' &&
    method !== 'embed.resolve' &&
    method !== 'embed.open' &&
    method !== 'embed.unsubscribe' &&
    method !== 'link.open' &&
    method !== 'completion.provide' &&
    method !== 'hover.provide'
  ) {
    return false;
  }

  if (value.ok === false) {
    return !('result' in value) && isRpcError(value.error);
  }
  if (value.ok !== true || 'error' in value) {
    return false;
  }

  if (method === 'document.apply') {
    return (
      isRecord(result) &&
      isRevision(result.revision) &&
      typeof result.changed === 'boolean'
    );
  }
  if (method === 'document.save') {
    return isRevisionStatus(result);
  }
  if (method === 'image.resolve') {
    return isImageResult(result);
  }
  if (method === 'media.resolve') {
    return isMediaResult(result);
  }
  if (method === 'media.cancel') {
    return (
      isRecord(result) &&
      Reflect.ownKeys(result).length === 1 &&
      Object.hasOwn(result, 'cancelled') &&
      typeof result.cancelled === 'boolean'
    );
  }
  if (method === 'media.open') {
    return (
      isRecord(result) &&
      Reflect.ownKeys(result).length === 1 &&
      result.opened === true
    );
  }
  if (method === 'media.save') {
    return isMediaSaveResult(result);
  }
  if (method === 'embed.resolve') {
    return isNoteEmbedResult(result);
  }
  if (method === 'embed.open') {
    return (
      isRecord(result) &&
      Reflect.ownKeys(result).length === 1 &&
      Object.hasOwn(result, 'opened') &&
      typeof result.opened === 'boolean'
    );
  }
  if (method === 'embed.unsubscribe') {
    return (
      isRecord(result) &&
      Reflect.ownKeys(result).length === 1 &&
      Object.hasOwn(result, 'unsubscribed') &&
      result.unsubscribed === true
    );
  }
  if (method === 'link.open') {
    return (
      isRecord(result) &&
      Reflect.ownKeys(result).length === 1 &&
      Object.hasOwn(result, 'status') &&
      isLinkOpenStatus(result.status)
    );
  }
  if (method === 'completion.provide') {
    return isCompletionResult(result);
  }
  if (method === 'hover.provide') {
    return isHoverResult(result);
  }
  return isSnapshot(result);
}

export function isMediaResult(result: unknown): result is MediaResult {
  return (
    isRecord(result) &&
    Reflect.ownKeys(result).length === 2 &&
    Object.hasOwn(result, 'mime') &&
    Object.hasOwn(result, 'bytes') &&
    (result.mime === 'video/mp4' ||
      result.mime === 'audio/mpeg' ||
      result.mime === 'audio/wav' ||
      result.mime === 'audio/ogg') &&
    isArrayBuffer(result.bytes) &&
    result.bytes.byteLength > 0 &&
    result.bytes.byteLength <= MAX_MEDIA_BYTES
  );
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function isSingleLineBoundedString(
  value: unknown,
  maxLength: number
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !value.includes('\0') &&
    !value.includes('\r') &&
    !value.includes('\n')
  );
}

function isMediaSaveParams(value: unknown): value is MediaSaveParams {
  if (!isRecord(value)) {
    return false;
  }
  const allowed = new Set(['fileName', 'mimeType', 'data']);
  if (!hasOnlyAllowedKeys(value, allowed) || !Object.hasOwn(value, 'data')) {
    return false;
  }
  if (
    !isArrayBuffer(value.data) ||
    value.data.byteLength <= 0 ||
    value.data.byteLength > MAX_MEDIA_BYTES
  ) {
    return false;
  }
  if (
    Object.hasOwn(value, 'fileName') &&
    !isSingleLineBoundedString(value.fileName, MAX_MEDIA_SAVE_FILENAME_LENGTH)
  ) {
    return false;
  }
  if (
    Object.hasOwn(value, 'mimeType') &&
    !isSingleLineBoundedString(value.mimeType, MAX_MEDIA_SAVE_MIME_LENGTH)
  ) {
    return false;
  }
  return true;
}

function isMediaSaveResult(value: unknown): value is MediaSaveResult {
  if (!isRecord(value) || typeof value.ok !== 'boolean') {
    return false;
  }
  if (value.ok) {
    const allowed = new Set(['ok', 'relativePath', 'markdown']);
    return (
      hasOnlyAllowedKeys(value, allowed) &&
      Object.hasOwn(value, 'relativePath') &&
      Object.hasOwn(value, 'markdown') &&
      isSingleLineBoundedString(
        value.relativePath,
        MAX_MEDIA_DESTINATION_LENGTH
      ) &&
      isSingleLineBoundedString(
        value.markdown,
        MAX_MEDIA_DESTINATION_LENGTH + 8
      )
    );
  }
  const allowed = new Set(['ok', 'code', 'message']);
  return (
    hasOnlyAllowedKeys(value, allowed) &&
    Object.hasOwn(value, 'code') &&
    Object.hasOwn(value, 'message') &&
    (value.code === 'unsupported-type' ||
      value.code === 'too-large' ||
      value.code === 'invalid-destination' ||
      value.code === 'untrusted-or-outside-workspace' ||
      value.code === 'untitled-document' ||
      value.code === 'write-failed') &&
    typeof value.message === 'string' &&
    value.message.length <= 512
  );
}
