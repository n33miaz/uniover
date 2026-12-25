/// <reference types="node" />
import { readFileSync } from 'node:fs';
import {
  BadFilesFrame,
  FILES_BLOCK_BYTES,
  FILES_MESSAGE_BYTES,
  FILES_FLAG,
  FilesBlockReceiver,
  abortFrame,
  ackFrame,
  blockFrames,
  digestOf,
  parseFilesFrame,
  sameBytes,
} from './files-frames';

interface Example {
  readonly name: string;
  readonly transferId: string;
  readonly flags: number;
  readonly block: number;
  readonly offset: number;
  readonly payload: string;
  readonly hex: string;
}
const { frames } = JSON.parse(
  readFileSync('../../contracts/agent/examples/files/frame.v1.json', 'utf8'),
) as { frames: Example[] };
const example = (flags: number) => frames.find((frame) => frame.flags === flags)!;

const TRANSFER = frames[0].transferId;
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const bytesOf = (text: string) =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const ascii = (text: string) => new TextEncoder().encode(text);

async function blockAt(offset: number, data: Uint8Array<ArrayBuffer>) {
  return { offset, data, digest: await digestOf(data) };
}

describe('frames of the files channel', () => {
  it.each(frames)('reads the example of the contract: $name', (frame) => {
    const read = parseFilesFrame(bytesOf(frame.hex).buffer);
    expect(read.transfer).toBe(frame.transferId);
    expect(read.flags).toBe(frame.flags);
    expect(read.offset).toBe(frame.offset);
    expect(new TextDecoder().decode(read.payload)).toBe(frame.payload);
  });

  it('writes the bytes of the example: end of a block, confirmation and interruption', async () => {
    const end = example(FILES_FLAG.end);
    const [only, ...others] = blockFrames(TRANSFER, await blockAt(0, ascii(end.payload)));
    expect(others).toEqual([]);
    expect(hex(only)).toBe(end.hex);
    expect(hex(ackFrame(TRANSFER, 5))).toBe(example(FILES_FLAG.ack).hex);
    expect(hex(abortFrame(TRANSFER, 'changed'))).toBe(example(FILES_FLAG.abort).hex);
  });

  it('checks the digest of the example, and refuses another one', async () => {
    const end = example(FILES_FLAG.end);
    const { digest } = parseFilesFrame(bytesOf(end.hex).buffer);
    expect(sameBytes(await digestOf(ascii(end.payload)), digest)).toBe(true);
    expect(sameBytes(await digestOf(ascii('hellO')), digest)).toBe(false);
  });

  // Around the last message, where the digest has to fit together with at least one byte.
  const payload = FILES_MESSAGE_BYTES - 36;
  it.each([1, payload - 32, payload - 31, payload, payload + 1, FILES_BLOCK_BYTES])(
    'cuts a block of %i bytes in messages that fit and puts it together again',
    async (size) => {
      const data = Uint8Array.from({ length: size }, (_, index) => index % 251);
      const start = FILES_BLOCK_BYTES;
      const block = await blockAt(start, data);
      const receiver = new FilesBlockReceiver(start + size, start);
      const messages = [...blockFrames(TRANSFER, block)];
      const given = messages.map((message) => {
        expect(message.byteLength).toBeLessThanOrEqual(FILES_MESSAGE_BYTES);
        return receiver.feed(parseFilesFrame(message.buffer));
      });
      expect(given.slice(0, -1).every((part) => part === null)).toBe(true);
      const last = given.at(-1)!;
      expect(last.offset).toBe(start);
      expect(sameBytes(last.data, data)).toBe(true);
      expect(sameBytes(last.digest, block.digest)).toBe(true);
    },
  );

  it('drops what was on the way after a refused block, until it comes again', async () => {
    const first = await blockAt(0, new Uint8Array(FILES_BLOCK_BYTES).fill(1));
    const second = await blockAt(FILES_BLOCK_BYTES, new Uint8Array(3).fill(2));
    const receiver = new FilesBlockReceiver(FILES_BLOCK_BYTES + 3, 0);
    const feed = (block: typeof first) =>
      [...blockFrames(TRANSFER, block)].map((m) => receiver.feed(parseFilesFrame(m.buffer))).at(-1);
    expect(feed(first)?.offset).toBe(0);
    expect(receiver.restart()).toBe(0);
    expect(feed(second)).toBeNull();
    expect(feed(first)?.offset).toBe(0);
    expect(feed(second)?.offset).toBe(FILES_BLOCK_BYTES);
  });

  const broken: readonly [string, (bytes: Uint8Array) => Uint8Array][] = [
    ['another mark', (bytes) => bytes.fill(0, 0, 1)],
    ['another version', (bytes) => bytes.fill(2, 4, 5)],
    ['unknown flags', (bytes) => bytes.fill(3, 5, 6)],
    ['a length that does not match', (bytes) => bytes.slice(0, -1)],
    ['less than a header', (bytes) => bytes.slice(0, 20)],
    ['a block that is not the one of the offset', (bytes) => bytes.fill(9, 27, 28)],
  ];
  it.each(broken)('refuses %s', (_, spoil) => {
    const bytes = Uint8Array.from(spoil(bytesOf(example(FILES_FLAG.end).hex)));
    expect(() => parseFilesFrame(bytes.buffer)).toThrow(BadFilesFrame);
  });

  it('refuses a message out of order', () => {
    const receiver = new FilesBlockReceiver(FILES_BLOCK_BYTES * 2, 0);
    const middle = parseFilesFrame(bytesOf(example(FILES_FLAG.middle).hex).buffer);
    expect(() => receiver.feed(middle)).toThrow(BadFilesFrame);
  });
});
