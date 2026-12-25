import {
  BadFilesFrame,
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

/** Blocks sent and not confirmed yet: the other end also has to keep up. */
export const FILES_WINDOW_BYTES = 8 * FILES_BLOCK_BYTES;
/** The same block refused this many times in a row ends the transfer. */
export const FILES_MAX_REFUSALS = 5;
/** With nothing from the PC and nothing leaving for this long, the channel counts as cut. */
export const FILES_STALL_MS = 20_000;

/** The channel ended, or stopped answering, with the transfer half way: it goes on in another one. */
export class FilesCut extends Error {}

/** The person gave the transfer up. */
export class FilesCancelled extends Error {}

/** The PC refused the file or gave it up; `reason` is the fixed code of the contract. */
export class FilesRefused extends Error {
  constructor(
    readonly reason: string,
    readonly missingBytes: number | null = null,
  ) {
    super(reason);
  }
}

/** What a transfer needs from the open channel. */
export interface FilesPipe {
  /** Resolves when there is room for the next message; rejects with {@link FilesCut} once closed. */
  send(message: Uint8Array<ArrayBuffer>): Promise<void>;
  /** What arrived with nobody listening is given first. */
  listen(listener: ((data: unknown) => void) | null): void;
  readonly closed: Promise<void>;
}

export interface FilesTransferOptions {
  readonly transfer: string;
  readonly size: number;
  /** What the other end already has, or this one: a whole number of blocks. */
  readonly offset: number;
  readonly signal: AbortSignal;
  /** Bytes kept and checked at the other end (sending) or here (receiving). */
  readonly progress: (bytes: number) => void;
  readonly stallMs?: number;
}

/** The messages of one transfer, in order, and whatever ends it early. */
class Conversation {
  private readonly frames: FilesFrame[] = [];
  private failure: Error | null = null;
  private wake: (() => void) | null = null;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private readonly cancelled = () => this.fail(new FilesCancelled());

  constructor(
    private readonly pipe: FilesPipe,
    private readonly options: FilesTransferOptions,
  ) {
    this.touch();
    options.signal.addEventListener('abort', this.cancelled);
    if (options.signal.aborted) this.cancelled();
    void pipe.closed.then(() => this.fail(new FilesCut()));
    pipe.listen((data) => {
      this.touch();
      try {
        if (!(data instanceof ArrayBuffer)) throw new BadFilesFrame('type');
        const frame = parseFilesFrame(data);
        if (frame.transfer !== options.transfer) throw new BadFilesFrame('transfer');
        this.frames.push(frame);
        this.wake?.();
      } catch (error) {
        this.fail(error as Error);
      }
    });
  }

  /** The next message, if one is here. What arrived before the end of the channel is still read. */
  take(): FilesFrame | null {
    if (this.options.signal.aborted) throw new FilesCancelled();
    const frame = this.frames.shift();
    if (!frame) {
      if (this.failure) throw this.failure;
      return null;
    }
    if (frame.flags === FILES_FLAG.abort) {
      throw new FilesRefused(new TextDecoder().decode(frame.payload));
    }
    return frame;
  }

  async next(): Promise<FilesFrame> {
    for (;;) {
      const frame = this.take();
      if (frame) return frame;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }

  async send(message: Uint8Array<ArrayBuffer>): Promise<void> {
    await Promise.race([this.pipe.send(message), this.broken]);
    this.touch();
  }

  private breakSend: (error: Error) => void = () => undefined;
  /** Rejects with what ended the transfer: a wait for room in the channel ends with it. */
  private readonly broken = new Promise<never>((_, reject) => (this.breakSend = reject));

  stop(): void {
    clearTimeout(this.stall);
    this.options.signal.removeEventListener('abort', this.cancelled);
    this.pipe.listen(null);
    this.failure ??= new FilesCut();
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.broken.catch(() => undefined);
    this.breakSend(error);
    this.wake?.();
  }

  private touch(): void {
    clearTimeout(this.stall);
    if (this.failure) return;
    this.stall = setTimeout(
      () => this.fail(new FilesCut()),
      this.options.stallMs ?? FILES_STALL_MS,
    );
  }
}

/**
 * Sends `file` from `offset` on, one block in memory at a time. Resolves when the PC confirms the whole file, which it
 * only does once the file has its final name.
 */
export async function sendFile(
  pipe: FilesPipe,
  file: Blob,
  options: FilesTransferOptions,
): Promise<void> {
  const { transfer, size, progress } = options;
  const talk = new Conversation(pipe, options);
  let confirmed = options.offset;
  let sent = confirmed;
  let position = confirmed;
  let refusals = 0;
  let rewind = false;

  function hear(frame: FilesFrame): void {
    const { offset } = frame;
    const aligned = offset % FILES_BLOCK_BYTES === 0 || offset === size;
    if (frame.flags !== FILES_FLAG.ack || !aligned || offset < confirmed || offset > sent) {
      throw new BadFilesFrame('confirmation');
    }
    if (offset > confirmed) {
      confirmed = offset;
      refusals = 0;
      progress(confirmed);
    } else if (++refusals >= FILES_MAX_REFUSALS) throw new FilesRefused('corrupt');
    else rewind = true;
  }
  function hearAll(): void {
    for (let frame = talk.take(); frame; frame = talk.take()) hear(frame);
  }

  try {
    while (confirmed < size) {
      hearAll();
      if (rewind) {
        position = confirmed;
        rewind = false;
      }
      if (confirmed >= size) break;
      if (position >= size || position - confirmed >= FILES_WINDOW_BYTES) {
        hear(await talk.next());
        continue;
      }
      const data = new Uint8Array(
        await file.slice(position, Math.min(size, position + FILES_BLOCK_BYTES)).arrayBuffer(),
      );
      const digest = await digestOf(data);
      sent = Math.max(sent, position + data.length);
      for (const message of blockFrames(transfer, { offset: position, data, digest })) {
        hearAll();
        if (rewind) break;
        await talk.send(message);
      }
      if (!rewind) position += data.length;
    }
  } finally {
    talk.stop();
  }
}

/**
 * Receives from `offset` on. `keep` gets each block after its digest matches; the confirmation that lets the PC go on
 * only leaves then, so what is on the way never passes the window of the PC.
 */
export async function receiveFile(
  pipe: FilesPipe,
  keep: (block: Uint8Array<ArrayBuffer>) => void,
  options: FilesTransferOptions,
): Promise<void> {
  const { transfer, size, progress } = options;
  const talk = new Conversation(pipe, options);
  const receiver = new FilesBlockReceiver(size, options.offset);
  let kept = options.offset;
  let refusals = 0;
  try {
    while (kept < size) {
      const block = receiver.feed(await talk.next());
      if (!block) continue;
      if (sameBytes(await digestOf(block.data), block.digest)) {
        keep(block.data);
        kept += block.data.length;
        refusals = 0;
        progress(kept);
        await talk.send(ackFrame(transfer, kept));
      } else if (++refusals >= FILES_MAX_REFUSALS) {
        await talk.send(abortFrame(transfer, 'corrupt'));
        throw new FilesRefused('corrupt');
      } else await talk.send(ackFrame(transfer, receiver.restart()));
    }
  } finally {
    talk.stop();
  }
}
