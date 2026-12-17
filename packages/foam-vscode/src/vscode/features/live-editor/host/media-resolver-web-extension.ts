import type { MediaResult } from '../shared/protocol';
import { MediaResolveError } from './media-errors';

export async function resolveMediaResource(): Promise<MediaResult> {
  throw new MediaResolveError('UNSUPPORTED_ENVIRONMENT');
}

