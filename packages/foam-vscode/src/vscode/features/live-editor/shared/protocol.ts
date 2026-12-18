export const PROTOCOL_VERSION = 1;
export const RPC_CHANNEL = 'foam.live-editor';
/** A conservative per-image transport budget: base64 stays below ~1.4 MiB.
 * The existing 10 MiB content-cache limit is for text, and webview.postMessage
 * has no guaranteed payload limit in the installed VS Code API declaration.
 */
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_IMAGE_DESTINATION_LENGTH = 2048;
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_MEDIA_DESTINATION_LENGTH = 2048;
export const MAX_MEDIA_SAVE_FILENAME_LENGTH = 255;
export const MAX_MEDIA_SAVE_MIME_LENGTH = 128;
export const MAX_EMBED_DESTINATION_LENGTH = 2048;
export const MAX_EMBED_CONTENT_BYTES = 256 * 1024;
export const MAX_EMBED_SUBSCRIPTIONS = 512;
export const MAX_COMPLETION_ITEMS = 500;
export const MAX_COMPLETION_TEXT_LENGTH = 1024;
export const MAX_COMPLETION_PAYLOAD_BYTES = 256 * 1024;
export const MAX_HOVER_CONTENT_BYTES = 16 * 1024;
export const MAX_HOVER_LINES = 20;
export const MAX_HOVER_TITLE_LENGTH = 512;
export const MAX_HOVER_SUBTITLE_LENGTH = 512;
export const MAX_HOVER_CANDIDATES = 5;
export const MAX_HOVER_CANDIDATE_LENGTH = 512;
export const MAX_HOVER_PAYLOAD_BYTES = 24 * 1024;

export type NoteEmbedStatus =
  | 'ok'
  | 'missing'
  | 'ambiguous'
  | 'unsafe'
  | 'error'
  | 'truncated'
  | 'cycle'
  | 'depth';

export type NoteEmbedReason = 'note' | 'fragment' | 'path' | 'scheme' | 'read';

export type LinkOpenStatus =
  | 'opened'
  | 'unsupported'
  | 'missing'
  | 'ambiguous'
  | 'stale'
  | 'error';

export type CompletionItemKindWire =
  | 'note'
  | 'attachment'
  | 'alias'
  | 'placeholder'
  | 'section'
  | 'block'
  | 'tag';

export interface CompletionItemWire {
  label: string;
  insertText: string;
  kind: CompletionItemKindWire;
  detail?: string;
  filterText?: string;
}

export type CompletionProvideResult =
  | {
      status: 'ok';
      from: TextPosition;
      to: TextPosition;
      items: CompletionItemWire[];
      truncated: boolean;
    }
  | { status: 'none' | 'stale' | 'error' };

export type HoverKind =
  | 'note'
  | 'section'
  | 'block'
  | 'media'
  | 'ambiguous'
  | 'missing';

export type HoverProvideResult =
  | {
      status: 'ok';
      kind: 'note' | 'section' | 'block';
      range: TextRange;
      title: string;
      subtitle?: string;
      content: string;
      truncated: boolean;
      extraLines?: number;
    }
  | {
      status: 'ok';
      kind: 'media';
      range: TextRange;
      title: string;
      subtitle?: string;
    }
  | {
      status: 'ok';
      kind: 'ambiguous';
      range: TextRange;
      title: string;
      candidates: string[];
      totalCandidates: number;
    }
  | {
      status: 'ok';
      kind: 'missing';
      range: TextRange;
      title: string;
      reason: 'note' | 'fragment';
    }
  | { status: 'none' | 'stale' | 'error' };

/** Markdown source returned by the Host note embed resolver. */
export interface NoteEmbedRpcResult {
  status: NoteEmbedStatus;
  content: string;
  displayTitle?: string;
  reason?: NoteEmbedReason;
}

export type MediaMime = 'video/mp4' | 'audio/mpeg' | 'audio/wav' | 'audio/ogg';

export interface MediaResult {
  mime: MediaMime;
  bytes: ArrayBuffer;
}

export type MediaSaveErrorCode =
  | 'unsupported-type'
  | 'too-large'
  | 'invalid-destination'
  | 'untrusted-or-outside-workspace'
  | 'untitled-document'
  | 'write-failed';

export interface MediaSaveParams {
  fileName?: string;
  mimeType?: string;
  data: ArrayBuffer;
}

export type MediaSaveResult =
  | { ok: true; relativePath: string; markdown: string }
  | { ok: false; code: MediaSaveErrorCode; message: string };

/** Zero-based line and character, with character measured in UTF-16 code units. */
export interface TextPosition {
  line: number;
  character: number;
}

export interface TextRange {
  start: TextPosition;
  end: TextPosition;
}

export interface TextChange {
  range: TextRange;
  /** Inserted text uses LF line endings. */
  text: string;
}

export interface DocumentRevision {
  documentId: string;
  version: number;
}

export interface DocumentStatus {
  eol: 'LF' | 'CRLF';
  dirty: boolean;
}

export interface DocumentSnapshot {
  revision: DocumentRevision;
  uri: string;
  /** Snapshot text uses LF line endings. */
  text: string;
  status: DocumentStatus;
}

export type ChangeOrigin =
  | { kind: 'editor'; sessionId: string; requestId: string }
  | { kind: 'external' };

export interface DocumentPatch {
  base: DocumentRevision;
  /** Same document as base, with a strictly greater version. */
  next: DocumentRevision;
  /** Changes refer to base, with distinct starts in ascending order and no overlap. */
  changes: TextChange[];
  origin: ChangeOrigin;
  status: DocumentStatus;
}

export interface RpcError {
  code: string;
  message: string;
}

interface RpcMethodMap {
  'session.ready': {
    params: Record<string, never>;
    result: DocumentSnapshot;
  };
  'document.apply': {
    params: {
      base: DocumentRevision;
      /** Changes refer to base, with distinct starts in ascending order and no overlap. */
      changes: TextChange[];
    };
    result: { revision: DocumentRevision; changed: boolean };
  };
  'document.snapshot': {
    params: Record<string, never>;
    result: DocumentSnapshot;
  };
  'document.save': {
    params: { base: DocumentRevision };
    result: { revision: DocumentRevision; status: DocumentStatus };
  };
  'image.resolve': {
    params: { destination: string };
    result: {
      mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
      base64: string;
    };
  };
  'media.resolve': {
    params: { destination: string };
    result: MediaResult;
  };
  'media.cancel': {
    params: { requestId: string };
    result: { cancelled: boolean };
  };
  'media.open': {
    params: { destination: string };
    result: { opened: boolean };
  };
  'media.save': {
    params: MediaSaveParams;
    result: MediaSaveResult;
  };
  'embed.resolve': {
    params: { destination: string; subscriptionId?: string };
    result: NoteEmbedRpcResult;
  };
  'embed.open': {
    params: { destination: string };
    result: { opened: boolean };
  };
  'embed.unsubscribe': {
    params: { subscriptionId: string };
    result: { unsubscribed: true };
  };
  'link.open': {
    params: { revision: DocumentRevision; position: TextPosition };
    result: { status: LinkOpenStatus };
  };
  'completion.provide': {
    params: { revision: DocumentRevision; position: TextPosition };
    result: CompletionProvideResult;
  };
  'hover.provide': {
    params: { revision: DocumentRevision; position: TextPosition };
    result: HoverProvideResult;
  };
}

interface HostEventMap {
  'embed.invalidated': { ids: string[] | null };
  'document.changed': DocumentPatch;
  'document.status': { revision: DocumentRevision; status: DocumentStatus };
  'editor.reveal': { revision: DocumentRevision; range: TextRange };
}

interface Envelope {
  channel: typeof RPC_CHANNEL;
  protocol: typeof PROTOCOL_VERSION;
  sessionId: string;
}

export type RpcRequest = {
  [Method in keyof RpcMethodMap]: Envelope & {
    type: 'request';
    id: string;
    method: Method;
    params: RpcMethodMap[Method]['params'];
  };
}[keyof RpcMethodMap];

export type RpcResponse = {
  [Method in keyof RpcMethodMap]: Envelope & {
    type: 'response';
    id: string;
    method: Method;
  } & (
      | { ok: true; result: RpcMethodMap[Method]['result']; error?: never }
      | { ok: false; error: RpcError; result?: never }
    );
}[keyof RpcMethodMap];

export type HostEvent = {
  [Event in keyof HostEventMap]: Envelope & {
    type: 'event';
    event: Event;
    payload: HostEventMap[Event];
  };
}[keyof HostEventMap];

export type WebviewToHostMessage = RpcRequest;
export type HostToWebviewMessage = RpcResponse | HostEvent;
