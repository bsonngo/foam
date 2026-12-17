import type { MediaMime } from '../shared/protocol';

interface Box {
  type: string;
  from: number;
  to: number;
}

// Walk bounded ISO BMFF boxes. Unsupported extended sizes fail closed.
function boxes(
  data: Buffer,
  from: number,
  to: number,
  remaining: { count: number }
): Box[] | undefined {
  const result: Box[] = [];
  while (from < to) {
    if (to - from < 8 || --remaining.count < 0) return;
    const size = data.readUInt32BE(from);
    if (size < 8 || size > to - from) return;
    result.push({
      type: data.toString('latin1', from + 4, from + 8),
      from: from + 8,
      to: from + size,
    });
    from += size;
  }
  return result;
}

function isAvcMp4(data: Buffer): boolean {
  const remaining = { count: 8192 };
  const top = boxes(data, 0, data.length, remaining);
  if (
    !top ||
    top[0]?.type !== 'ftyp' ||
    top[0].to - top[0].from < 8 ||
    !top.some(b => b.type === 'mdat' && b.to > b.from)
  )
    return false;
  function children(parent: Box | undefined): Box[] {
    return parent ? boxes(data, parent.from, parent.to, remaining) ?? [] : [];
  }
  const tracks = children(top.find(b => b.type === 'moov')).filter(
    b => b.type === 'trak'
  );
  return tracks.some(track => {
    const media = children(track).find(b => b.type === 'mdia');
    const parts = children(media);
    const handler = parts.find(b => b.type === 'hdlr');
    if (
      !handler ||
      handler.to - handler.from < 12 ||
      data.toString('latin1', handler.from + 8, handler.from + 12) !== 'vide'
    )
      return false;
    const table = children(parts.find(b => b.type === 'minf')).find(
      b => b.type === 'stbl'
    );
    const description = children(table).find(b => b.type === 'stsd');
    if (!description || description.to - description.from < 8) return false;
    const entries = boxes(
      data,
      description.from + 8,
      description.to,
      remaining
    );
    return (
      !!entries?.length &&
      entries.length === data.readUInt32BE(description.from + 4) &&
      entries.every(entry => {
        if (
          (entry.type !== 'avc1' && entry.type !== 'avc3') ||
          entry.to - entry.from < 78
        )
          return false;
        const config = boxes(data, entry.from + 78, entry.to, remaining)?.find(
          b => b.type === 'avcC'
        );
        return (
          !!config && config.to - config.from >= 7 && data[config.from] === 1
        );
      })
    );
  });
}

function isPcmWav(data: Buffer): boolean {
  if (
    data.length < 44 ||
    data.toString('latin1', 0, 4) !== 'RIFF' ||
    data.toString('latin1', 8, 12) !== 'WAVE' ||
    data.readUInt32LE(4) !== data.length - 8
  )
    return false;
  let blockAlign = 0;
  for (let at = 12, chunks = 0; at + 8 <= data.length && ++chunks <= 8192; ) {
    const kind = data.toString('latin1', at, at + 4);
    const length = data.readUInt32LE(at + 4);
    const from = at + 8;
    at = from + length + (length % 2);
    if (at > data.length) return false;
    if (kind === 'fmt ') {
      if (blockAlign || length < 16 || data.readUInt16LE(from) !== 1)
        return false;
      const channels = data.readUInt16LE(from + 2);
      const rate = data.readUInt32LE(from + 4);
      const bits = data.readUInt16LE(from + 14);
      blockAlign = data.readUInt16LE(from + 12);
      if (
        !channels ||
        !rate ||
        ![8, 16, 24, 32].includes(bits) ||
        blockAlign !== (channels * bits) / 8 ||
        data.readUInt32LE(from + 8) !== rate * blockAlign
      )
        return false;
    } else if (kind === 'data') {
      return blockAlign > 0 && length > 0 && length % blockAlign === 0;
    }
  }
  return false;
}

function isOggVorbis(data: Buffer): boolean {
  if (
    data.length < 58 ||
    data.toString('latin1', 0, 4) !== 'OggS' ||
    data[4] !== 0 ||
    data[5] !== 2 ||
    data.readUInt32LE(18) !== 0 ||
    !data[26]
  )
    return false;
  const start = 27 + data[26];
  if (start > data.length || data[27] !== 30) return false;
  let payload = 0;
  for (let i = 27; i < start; i++) payload += data[i];
  if (
    start + payload > data.length ||
    data[start] !== 1 ||
    data.toString('latin1', start + 1, start + 7) !== 'vorbis'
  )
    return false;
  const sizes = data[start + 28];
  return (
    data.readUInt32LE(start + 7) === 0 &&
    data[start + 11] > 0 &&
    data.readUInt32LE(start + 12) > 0 &&
    (sizes & 15) >= 6 &&
    sizes >>> 4 >= (sizes & 15) &&
    sizes >>> 4 <= 13 &&
    data[start + 29] === 1
  );
}

function mp3FrameLength(data: Buffer, at: number): number {
  if (
    at < 0 ||
    at + 4 > data.length ||
    data[at] !== 255 ||
    (data[at + 1] & 0xe6) !== 0xe2
  )
    return 0;
  const version = (data[at + 1] >>> 3) & 3;
  const rates =
    version === 3
      ? [44100, 48000, 32000]
      : version === 2
      ? [22050, 24000, 16000]
      : [11025, 12000, 8000];
  const rate = rates[(data[at + 2] >>> 2) & 3];
  const index = data[at + 2] >>> 4;
  const kbps = (
    version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  )[index];
  return version !== 1 && rate && kbps
    ? Math.floor(((version === 3 ? 144000 : 72000) * kbps) / rate) +
        ((data[at + 2] >>> 1) & 1)
    : 0;
}

function isMp3(data: Buffer): boolean {
  let at = 0;
  if (data.toString('latin1', 0, 3) === 'ID3') {
    if (data.length < 10 || data[3] < 2 || data[3] > 4) return false;
    for (let i = 6; i < 10; i++) {
      if (data[i] & 128) return false;
      at = at * 128 + data[i];
    }
    at += 10 + (data[3] === 4 && data[5] & 16 ? 10 : 0);
  }
  const first = mp3FrameLength(data, at);
  const second = first && mp3FrameLength(data, at + first);
  return second > 0 && at + first + second <= data.length;
}

/** Check container structure and codec markers. Frame decoding belongs to the media runtime. */
export function matchesMediaSignature(data: Buffer, mime: MediaMime): boolean {
  switch (mime) {
    case 'video/mp4':
      return isAvcMp4(data);
    case 'audio/mpeg':
      return isMp3(data);
    case 'audio/wav':
      return isPcmWav(data);
    case 'audio/ogg':
      return isOggVorbis(data);
  }
}
