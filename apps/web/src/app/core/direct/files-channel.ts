import { Injectable, inject } from '@angular/core';
import { directOpenCauseOf, type DirectOpenCause, type DirectOpenStage } from './direct-failure';
import { BYE_FLUSH_MS, OPEN_TIMEOUT_MS } from './direct-link';
import { DirectSignaling, PC_RTC_FACTORY, gatherDirectIce } from './direct-signaling';
import { FilesCut, type FilesPipe } from './files-transfer';

/** Bytes waiting in the browser before the next message; it goes on when they fall to the lower mark. */
export const FILES_MAX_BUFFERED = 256 * 1024;
export const FILES_LOW_BUFFERED = 64 * 1024;

/** The channel of the files did not open. `error` is what the API answered, when that was the reason. */
export class FilesChannelClosed extends Error {
  constructor(
    readonly reason: DirectOpenCause,
    readonly error: unknown,
  ) {
    super(reason);
  }
}

/** The open `files` channel of one offer: it hangs from the control channel `parent` and ends with it. */
export class FilesLink implements FilesPipe {
  sessionId: string | null = null;
  readonly closed: Promise<void>;
  private ended = false;
  private settle: () => void = () => undefined;
  private listener: ((data: unknown) => void) | null = null;
  private waiting: unknown[] = [];
  private roomWaiter: (() => void) | null = null;

  constructor(
    readonly parent: string,
    private readonly connection: RTCPeerConnection,
    private readonly channel: RTCDataChannel,
    private readonly signaling: DirectSignaling,
  ) {
    this.closed = new Promise((resolve) => (this.settle = resolve));
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = FILES_LOW_BUFFERED;
    channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (this.listener) this.listener(data);
      else if (!this.ended) this.waiting.push(data);
    });
    channel.addEventListener('bufferedamountlow', () => this.roomWaiter?.());
    const lost = () => this.close();
    channel.addEventListener('close', lost);
    channel.addEventListener('error', lost);
    connection.addEventListener('connectionstatechange', () => {
      const state = connection.connectionState;
      if (state === 'failed' || state === 'closed') lost();
    });
  }

  get alive(): boolean {
    return !this.ended;
  }

  listen(listener: ((data: unknown) => void) | null): void {
    this.listener = listener;
    if (listener) for (const data of this.waiting.splice(0)) listener(data);
  }

  async send(message: Uint8Array<ArrayBuffer>): Promise<void> {
    while (!this.ended && this.channel.bufferedAmount >= FILES_MAX_BUFFERED) {
      await new Promise<void>((resolve) => (this.roomWaiter = resolve));
    }
    if (this.ended || this.channel.readyState !== 'open') throw new FilesCut();
    this.channel.send(message);
  }

  /** What was already given to the channel still leaves: the connection ends a moment later. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.waiting = [];
    this.channel.close();
    setTimeout(() => this.connection.close(), BYE_FLUSH_MS);
    if (this.sessionId !== null) {
      void this.signaling.close(this.sessionId).catch(() => undefined);
    }
    this.roomWaiter?.();
    this.settle();
  }
}

/**
 * Opens the channel of the files with the signalling, the proof and the failure causes of the control channel. The PC
 * only accepts it for a transfer it has already agreed to (`put` or `get` in the API).
 */
@Injectable({ providedIn: 'root' })
export class FilesChannel {
  private readonly signaling = inject(DirectSignaling);
  private readonly factory = inject(PC_RTC_FACTORY);

  async open(parentSessionId: string, signal: AbortSignal): Promise<FilesLink> {
    let stage: DirectOpenStage = 'setup';
    let link: FilesLink | null = null;
    try {
      if (!this.factory) throw new Error('no WebRTC');
      const connection = this.factory();
      const channel = connection.createDataChannel('files', { ordered: true });
      link = new FilesLink(parentSessionId, connection, channel, this.signaling);
      const opening = link;
      signal.addEventListener('abort', () => opening.close(), { once: true });
      stage = 'local-offer';
      await connection.setLocalDescription(await connection.createOffer());
      await gatherDirectIce(connection);
      const sdp = connection.localDescription?.sdp;
      if (!sdp) throw new Error('no offer');
      if (!link.alive) throw new FilesCut();
      stage = 'offer';
      const answer = await this.signaling.offer(sdp, {
        scopes: ['files'],
        tvId: null,
        parentSessionId,
      });
      if (!link.alive) {
        void this.signaling.close(answer.sessionId).catch(() => undefined);
        throw new FilesCut();
      }
      link.sessionId = answer.sessionId;
      if (!answer.scopes.includes('files')) throw new Error('scope not granted');
      stage = 'remote-answer';
      await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      stage = 'channels';
      await opened(channel, link);
      stage = 'auth-send';
      channel.send(JSON.stringify({ k: 'auth', token: answer.token }));
      return link;
    } catch (error) {
      link?.close();
      throw new FilesChannelClosed(directOpenCauseOf(error, stage), error);
    }
  }
}

function opened(channel: RTCDataChannel, link: FilesLink): Promise<void> {
  if (channel.readyState === 'open') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('channel did not open')), OPEN_TIMEOUT_MS);
    channel.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    void link.closed.then(() => {
      clearTimeout(timer);
      reject(new FilesCut());
    });
  });
}
