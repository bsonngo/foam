import { expect, test } from 'vitest';
import { matchesMediaSignature } from './media-signatures';

function box(type: string, ...parts: Buffer[]): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((sum, p) => sum + p.length, 0));
  header.write(type, 4);
  return Buffer.concat([header, ...parts]);
}

test('walks the MP4 video sample table and requires an AVC configuration', () => {
  const file = (codec: string) => {
    const handler = Buffer.alloc(12);
    handler.write('vide', 8);
    const count = Buffer.alloc(8);
    count.writeUInt32BE(1, 4);
    const entry = box(
      codec,
      Buffer.alloc(78),
      box('avcC', Buffer.from([1, 66, 0, 30, 255, 224, 0]))
    );
    const table = box('minf', box('stbl', box('stsd', count, entry)));
    return Buffer.concat([
      box('ftyp', Buffer.from('isom0000')),
      box('mdat', Buffer.from([1])),
      box('moov', box('trak', box('mdia', box('hdlr', handler), table))),
    ]);
  };
  expect(matchesMediaSignature(file('avc1'), 'video/mp4')).toBe(true);
  expect(matchesMediaSignature(file('hvc1'), 'video/mp4')).toBe(false);
  expect(matchesMediaSignature(file('avc1').subarray(0, -1), 'video/mp4')).toBe(
    false
  );
});

test('requires two consecutive MPEG Layer III frames after an optional ID3 tag', () => {
  const frame = Buffer.alloc(417);
  frame.set([255, 251, 144, 0]);
  const tag = Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]);
  expect(
    matchesMediaSignature(Buffer.concat([tag, frame, frame]), 'audio/mpeg')
  ).toBe(true);
  expect(matchesMediaSignature(Buffer.concat([tag, frame]), 'audio/mpeg')).toBe(
    false
  );
  const layer2 = Buffer.from(frame);
  layer2[1] = 253;
  expect(
    matchesMediaSignature(Buffer.concat([layer2, layer2]), 'audio/mpeg')
  ).toBe(false);
});

test('requires a bounded Vorbis identification packet in the Ogg BOS page', () => {
  const page = Buffer.alloc(58);
  page.write('OggS');
  page[5] = 2;
  page[26] = 1;
  page[27] = 30;
  page[28] = 1;
  page.write('vorbis', 29);
  page[39] = 1;
  page.writeUInt32LE(48000, 40);
  page[56] = 0xb8;
  page[57] = 1;
  expect(matchesMediaSignature(page, 'audio/ogg')).toBe(true);
  expect(matchesMediaSignature(page.subarray(0, -1), 'audio/ogg')).toBe(false);
  page.write('OpusHead', 28);
  expect(matchesMediaSignature(page, 'audio/ogg')).toBe(false);
});
