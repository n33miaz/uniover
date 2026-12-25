/** The binary messages of the `files` channel (`UOFF`, described in `contracts/README.md`). */

/** A file goes in blocks of this size; the last one may be smaller. */
export const FILES_BLOCK_BYTES = 1024 * 1024;
/** The largest message, header included. */
export const FILES_MESSAGE_BYTES = 16 * 1024;
/** One of these in each message: a piece of a block, its last piece, a confirmation or an interruption. */
export const FILES_FLAG = { middle: 0, end: 1, ack: 2, abort: 4 } as const;

const MAGIC = 0x554f4646; // "UOFF"
const VERSION = 1;
const HEADER_BYTES = 36;
const DIGEST_BYTES = 32;
const MAX_PAYLOAD = FILES_MESSAGE_BYTES - HEADER_BYTES;
const REASON = /^[a-z_]{1,40}$/;

type Bytes = Uint8Array<ArrayBuffer>;

/** The other end broke the protocol: the channel has to close. */
export class BadFilesFrame extends Error {}

export interface FilesFrame {
  readonly flags: number;
  readonly transfer: string;
  readonly offset: number;
  readonly payload: Bytes;
  /** The SHA-256 of the whole block, only at its end. */
  readonly digest: Bytes;
}

export interface FilesBlock {
  readonly offset: number;
  readonly data: Bytes;
  readonly digest: Bytes;
}

export async function digestOf(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The block that begins at `offset`; after the last one, the number of blocks. */
function blocksTo(offset: number): number {
  return Math.ceil(offset / FILES_BLOCK_BYTES);
}

/** The message, or {@link BadFilesFrame} if anything in it is not what the contract says. */
export function parseFilesFrame(raw: ArrayBuffer): FilesFrame {
  if (raw.byteLength < HEADER_BYTES || raw.byteLength > FILES_MESSAGE_BYTES) {
    throw new BadFilesFrame('size');
  }
  const view = new DataView(raw);
  const flags = view.getUint8(5);
  const length = view.getUint16(6);
  const block = view.getUint32(24);
  const offset = Number(view.getBigUint64(28));
  const known = Object.values(FILES_FLAG).some((flag) => flag === flags);
  if (view.getUint32(0) !== MAGIC || view.getUint8(4) !== VERSION || !known) {
    throw new BadFilesFrame('header');
  }
  const digestBytes = flags === FILES_FLAG.end ? DIGEST_BYTES : 0;
  if (raw.byteLength !== HEADER_BYTES + length + digestBytes || !Number.isSafeInteger(offset)) {
    throw new BadFilesFrame('length');
  }
  const payload = new Uint8Array(raw, HEADER_BYTES, length);
  let valid: boolean;
  if (flags === FILES_FLAG.ack) valid = length === 0 && block === blocksTo(offset);
  else if (flags === FILES_FLAG.abort) {
    valid = block === 0 && offset === 0 && REASON.test(new TextDecoder().decode(payload));
  } else valid = length > 0 && block === Math.floor(offset / FILES_BLOCK_BYTES);
  if (!valid) throw new BadFilesFrame('content');
  return {
    flags,
    transfer: uuidOf(new Uint8Array(raw, 8, 16)),
    offset,
    payload,
    digest: new Uint8Array(raw, HEADER_BYTES + length, digestBytes),
  };
}

function uuidOf(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function pack(
  flags: number,
  transfer: string,
  block: number,
  offset: number,
  payload: Uint8Array,
  digest?: Uint8Array,
): Bytes {
  const bytes = new Uint8Array(HEADER_BYTES + payload.length + (digest?.length ?? 0));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC);
  view.setUint8(4, VERSION);
  view.setUint8(5, flags);
  view.setUint16(6, payload.length);
  const id = transfer.replaceAll('-', '');
  for (let index = 0; index < 16; index++) {
    bytes[8 + index] = parseInt(id.slice(index * 2, index * 2 + 2), 16);
  }
  view.setUint32(24, block);
  view.setBigUint64(28, BigInt(offset));
  bytes.set(payload, HEADER_BYTES);
  if (digest) bytes.set(digest, HEADER_BYTES + payload.length);
  return bytes;
}

/** Everything up to `offset` is kept and checked. */
export function ackFrame(transfer: string, offset: number): Bytes {
  return pack(FILES_FLAG.ack, transfer, blocksTo(offset), offset, new Uint8Array());
}

export function abortFrame(transfer: string, reason: string): Bytes {
  return pack(FILES_FLAG.abort, transfer, 0, 0, new TextEncoder().encode(reason));
}

/** The messages of one block, made one at a time; the last one carries the SHA-256. */
export function* blockFrames(transfer: string, block: FilesBlock): Generator<Bytes> {
  const { data, digest, offset } = block;
  const number = Math.floor(offset / FILES_BLOCK_BYTES);
  let position = 0;
  while (data.length - position > MAX_PAYLOAD - DIGEST_BYTES) {
    // What is left has to fit the last message together with the SHA-256, and not be empty.
    const size = Math.min(MAX_PAYLOAD, data.length - position - 1);
    const piece = data.subarray(position, position + size);
    yield pack(FILES_FLAG.middle, transfer, number, offset + position, piece);
    position += size;
  }
  yield pack(FILES_FLAG.end, transfer, number, offset + position, data.subarray(position), digest);
}

/** Puts the messages of one file together again, block by block; never holds more than one. */
export class FilesBlockReceiver {
  /** Where the block being put together begins, and the one given last. */
  private start: number;
  private given: number;
  private data: Bytes;
  private filled = 0;
  /** After a refused block, what was already on the way is dropped until it comes again. */
  private skipping = false;

  constructor(
    private readonly size: number,
    offset: number,
  ) {
    this.start = this.given = offset;
    this.data = this.room();
  }

  /** The last block given was refused: it has to come again, from the offset returned. */
  restart(): number {
    this.start = this.given;
    this.skipping = true;
    this.data = this.room();
    return this.start;
  }

  /** The whole block when `frame` ends it. */
  feed(frame: FilesFrame): FilesBlock | null {
    if (this.skipping) {
      if (frame.offset !== this.start) return null;
      this.skipping = false;
    }
    const filled = this.filled + frame.payload.length;
    const ends = frame.flags === FILES_FLAG.end;
    if (
      (!ends && frame.flags !== FILES_FLAG.middle) ||
      frame.offset !== this.start + this.filled ||
      filled > this.data.length ||
      ends !== (filled === this.data.length)
    ) {
      throw new BadFilesFrame('order');
    }
    this.data.set(frame.payload, this.filled);
    this.filled = filled;
    if (!ends) return null;
    const block = { offset: this.start, data: this.data, digest: frame.digest };
    this.given = this.start;
    this.start += filled;
    this.data = this.room();
    return block;
  }

  private room(): Bytes {
    this.filled = 0;
    return new Uint8Array(Math.max(0, Math.min(FILES_BLOCK_BYTES, this.size - this.start)));
  }
}
