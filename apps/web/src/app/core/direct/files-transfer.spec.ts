import {
  FILES_BLOCK_BYTES,
  FILES_FLAG,
  FilesBlockReceiver,
  abortFrame,
  ackFrame,
  blockFrames,
  digestOf,
  parseFilesFrame,
  sameBytes,
  type FilesFrame,
} from './files-frames';
import {
  FILES_MAX_REFUSALS,
  FILES_WINDOW_BYTES,
  FilesCancelled,
  FilesCut,
  FilesRefused,
  receiveFile,
  sendFile,
  type FilesPipe,
  type FilesTransferOptions,
} from './files-transfer';

const TRANSFER = '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01';
const BLOCK = FILES_BLOCK_BYTES;

/** A file whose every byte depends on its place: a block out of place never passes. */
function bytes(size: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: size }, (_, index) => (index * 7 + (index >> 12)) % 256);
}

/** The channel with the PC at the other end: `pc` gets each message and answers with `reply`. */
class Pipe implements FilesPipe {
  readonly sent: FilesFrame[] = [];
  pc: (frame: FilesFrame) => void | Promise<void> = () => undefined;
  private listener: ((data: unknown) => void) | null = null;
  private backlog: unknown[] = [];
  private end: () => void = () => undefined;
  readonly closed = new Promise<void>((resolve) => (this.end = resolve));
  private open = true;

  send(message: Uint8Array<ArrayBuffer>): Promise<void> {
    if (!this.open) return Promise.reject(new FilesCut());
    const frame = parseFilesFrame(message.slice().buffer);
    this.sent.push(frame);
    void this.pc(frame);
    return Promise.resolve();
  }
  listen(listener: ((data: unknown) => void) | null): void {
    this.listener = listener;
    if (listener) for (const data of this.backlog.splice(0)) listener(data);
  }
  reply(data: Uint8Array<ArrayBuffer> | string): void {
    const raw = typeof data === 'string' ? data : data.slice().buffer;
    if (this.listener) this.listener(raw);
    else this.backlog.push(raw);
  }
  cut(): void {
    this.open = false;
    this.end();
  }
}

function options(size: number, offset = 0, more: Partial<FilesTransferOptions> = {}) {
  return {
    transfer: TRANSFER,
    size,
    offset,
    signal: new AbortController().signal,
    progress: vi.fn<(bytes: number) => void>(),
    ...more,
  };
}

/** A PC that keeps what it gets, as the agent does. `refuse` says no to a block that is right. */
function keeper(
  pipe: Pipe,
  size: number,
  offset = 0,
  refuse: (at: number) => boolean = () => false,
) {
  const receiver = new FilesBlockReceiver(size, offset);
  const kept = new Uint8Array(size);
  let turn = Promise.resolve();
  pipe.pc = (frame) => {
    turn = turn.then(async () => {
      const block = receiver.feed(frame);
      if (!block) return;
      const right = sameBytes(await digestOf(block.data), block.digest);
      if (!right || refuse(block.offset)) return pipe.reply(ackFrame(TRANSFER, receiver.restart()));
      kept.set(block.data, block.offset);
      pipe.reply(ackFrame(TRANSFER, block.offset + block.data.length));
    });
    return turn;
  };
  return kept;
}

describe('sending a file to the PC', () => {
  const size = 2 * BLOCK + 5;
  const file = bytes(size);

  it.each([0, BLOCK, 2 * BLOCK])('goes on from the offset the PC answers: %i', async (offset) => {
    const pipe = new Pipe();
    const kept = keeper(pipe, size, offset);
    const asked = options(size, offset);
    await sendFile(pipe, new Blob([file]), asked);
    expect(pipe.sent[0].offset).toBe(offset);
    expect(sameBytes(kept.subarray(offset), file.subarray(offset))).toBe(true);
    expect(asked.progress).toHaveBeenLastCalledWith(size);
  });

  it('reads one block at a time, never the whole file', async () => {
    const pipe = new Pipe();
    keeper(pipe, size);
    const blob = new Blob([file]);
    const slice = vi.spyOn(blob, 'slice');
    const whole = vi.spyOn(blob, 'arrayBuffer');
    await sendFile(pipe, blob, options(size));
    expect(slice.mock.calls).toEqual([
      [0, BLOCK],
      [BLOCK, 2 * BLOCK],
      [2 * BLOCK, size],
    ]);
    expect(whole).not.toHaveBeenCalled();
  });

  it('sends a refused block again, and gives up after too many in a row', async () => {
    const pipe = new Pipe();
    const seen = new Set<number>();
    const once = (at: number) => at === BLOCK && !seen.has(at) && !!seen.add(at);
    const kept = keeper(pipe, size, 0, once);
    await sendFile(pipe, new Blob([file]), options(size));
    expect(sameBytes(kept, file)).toBe(true);

    const never = new Pipe();
    keeper(never, size, 0, () => true);
    await expect(sendFile(never, new Blob([file]), options(size))).rejects.toMatchObject({
      reason: 'corrupt',
    });
  });

  it('waits for the PC when a whole window has no confirmation', async () => {
    const pipe = new Pipe();
    const long = FILES_WINDOW_BYTES + BLOCK;
    const window = FILES_WINDOW_BYTES / BLOCK;
    const blob = new Blob([new Uint8Array(long)]);
    const slice = vi.spyOn(blob, 'slice');
    const ends = () => pipe.sent.filter((frame) => frame.flags === FILES_FLAG.end).length;
    // Resolves when the block leaves, however long reading and digesting it takes.
    const left = (count: number) =>
      new Promise<void>((resolve) => {
        pipe.pc = () => {
          if (ends() === count) resolve();
        };
      });
    const full = left(window);
    const sending = sendFile(pipe, blob, options(long));
    await full;
    // A sender that does not wait reads the next block before any timer runs.
    await new Promise((resolve) => setTimeout(resolve));
    expect(ends()).toBe(window);
    expect(slice).toHaveBeenCalledTimes(window);
    const next = left(window + 1);
    pipe.reply(ackFrame(TRANSFER, BLOCK));
    await next;
    pipe.reply(ackFrame(TRANSFER, long));
    await sending;
  });

  it('ends with the reason of the PC, with the cut, with the person and with silence', async () => {
    const start = (more: Partial<FilesTransferOptions> = {}) => {
      const pipe = new Pipe();
      return { pipe, sending: sendFile(pipe, new Blob([file]), options(size, 0, more)) };
    };
    const refused = start();
    refused.pipe.reply(abortFrame(TRANSFER, 'no_space'));
    // The PC closes right after saying why: the reason wins.
    refused.pipe.cut();
    await expect(refused.sending).rejects.toEqual(new FilesRefused('no_space'));

    const cut = start();
    cut.pipe.cut();
    await expect(cut.sending).rejects.toBeInstanceOf(FilesCut);

    const person = new AbortController();
    const cancelled = start({ signal: person.signal });
    person.abort();
    await expect(cancelled.sending).rejects.toBeInstanceOf(FilesCancelled);

    await expect(start({ stallMs: 5 }).sending).rejects.toBeInstanceOf(FilesCut);
  });

  it('a wait for room in the channel ends with the person', async () => {
    const pipe = new Pipe();
    pipe.send = () => new Promise(() => undefined);
    const person = new AbortController();
    const sending = sendFile(pipe, new Blob([file]), options(size, 0, { signal: person.signal }));
    person.abort();
    await expect(sending).rejects.toBeInstanceOf(FilesCancelled);
  });

  it('does not believe a confirmation of what never left', async () => {
    const pipe = new Pipe();
    pipe.reply(ackFrame(TRANSFER, size));
    await expect(sendFile(pipe, new Blob([file]), options(size))).rejects.toThrow('confirmation');
  });
});

describe('bringing a file from the PC', () => {
  const size = 2 * BLOCK + 5;
  const file = bytes(size);

  async function block(offset: number, spoiled = false) {
    const data = file.slice(offset, Math.min(size, offset + BLOCK));
    const digest = await digestOf(data);
    if (spoiled) digest[0] ^= 1;
    return [...blockFrames(TRANSFER, { offset, data, digest })];
  }
  function collector(offset = 0) {
    const parts: Uint8Array[] = [];
    const whole = () => {
      const all = new Uint8Array(size);
      all.set(file.subarray(0, offset));
      let at = offset;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      return at === size && sameBytes(all, file);
    };
    return { parts, whole, keep: (part: Uint8Array) => void parts.push(part) };
  }

  it.each([0, BLOCK, 2 * BLOCK])('goes on from what it already has: %i', async (offset) => {
    const pipe = new Pipe();
    // The first messages may come before the answer of the API is read.
    for (let at = offset; at < size; at += BLOCK) {
      for (const message of await block(at)) pipe.reply(message);
    }
    const { whole, keep } = collector(offset);
    await receiveFile(pipe, keep, options(size, offset));
    expect(whole()).toBe(true);
    expect(pipe.sent.at(-1)).toMatchObject({ flags: FILES_FLAG.ack, offset: size });
  });

  it('never keeps a block with a wrong digest: it asks for it again', async () => {
    const pipe = new Pipe();
    for (const message of await block(0)) pipe.reply(message);
    for (const message of await block(BLOCK, true)) pipe.reply(message);
    // Already on the way when the block was refused.
    for (const message of await block(2 * BLOCK)) pipe.reply(message);
    let refused = false;
    pipe.pc = async ({ offset }) => {
      if (offset !== BLOCK || refused) return;
      if (pipe.sent.filter((frame) => frame.offset === BLOCK).length < 2) return;
      refused = true;
      for (const at of [BLOCK, 2 * BLOCK]) {
        for (const message of await block(at)) pipe.reply(message);
      }
    };
    const { whole, keep } = collector();
    await receiveFile(pipe, keep, options(size));
    expect(whole()).toBe(true);
    expect(pipe.sent.map((frame) => frame.offset)).toEqual([BLOCK, BLOCK, 2 * BLOCK, size]);
  });

  it('gives up a block that never comes right, and tells the PC', async () => {
    const pipe = new Pipe();
    const spoiled = await block(0, true);
    for (let time = 0; time < FILES_MAX_REFUSALS; time++) {
      for (const message of spoiled) pipe.reply(message);
    }
    const { parts, keep } = collector();
    await expect(receiveFile(pipe, keep, options(size))).rejects.toMatchObject({
      reason: 'corrupt',
    });
    expect(parts).toEqual([]);
    expect(pipe.sent.at(-1)?.flags).toBe(FILES_FLAG.abort);
  });

  it('a message that is not of this transfer ends it', async () => {
    const pipe = new Pipe();
    pipe.reply(ackFrame(TRANSFER.replace('0192', '0193'), 0));
    await expect(receiveFile(pipe, vi.fn(), options(size))).rejects.toThrow('transfer');
    const text = new Pipe();
    text.reply('{}');
    await expect(receiveFile(text, vi.fn(), options(size))).rejects.toThrow('type');
  });
});
