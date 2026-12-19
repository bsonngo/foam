const messages = {
  NOT_FOUND: 'The media file was not found.',
  OUTSIDE_WORKSPACE: 'The media file is outside this workspace folder.',
  UNSUPPORTED_SCHEME: 'This media location is not supported.',
  UNSUPPORTED_TYPE: 'This media type is not supported.',
  UNSUPPORTED_ENVIRONMENT: 'Local media is unavailable in this extension host.',
  FILE_TOO_LARGE: 'The media file exceeds the 5 MiB size limit.',
  FILE_CHANGED: 'The media file changed while being read.',
  MALFORMED_DESTINATION: 'The media destination is malformed.',
  CANCELLED: 'The media request was cancelled.',
  HOST_READ_FAILURE: 'The media file could not be read.',
};

export class MediaResolveError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}
