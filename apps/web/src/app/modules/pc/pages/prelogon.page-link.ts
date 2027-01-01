import { gatherDirectIce } from '../../../core/direct/direct-channel';
import { configuredPeer } from '../../../core/direct/direct-ice-servers';
import { parse } from '../../../core/direct/direct-messages';
import {
  MAX_WIDTH,
  MIN_WIDTH,
  START_TIMEOUT_MS,
  ScreenConnectionState,
  type ScreenLink,
} from '../data/screen-connection-state';
import {
  ScreenFrameLoop,
  ScreenViewerFrameAssembler,
  parseViewerMessage,
} from '../data/screen-viewer';
import type { PcKeyV1 } from '../data/pc-types';
import type { PrelogonSession } from './prelogon.page-api';
import { chooseMonitor, expectedFrameSize } from './screen-page-helpers';
import { ScreenPagePicture } from './screen-page-picture';

/** What this page types with. A PC that does not list them in its `ready` cannot be used from here. */
const TEXT = 'pc.text.v2';
const KEY = 'pc.key.v2';
/** The most characters one `pc.text.v2` takes. */
const MAX_TEXT = 200;
/** What `pc.text.v2` refuses: a control character never becomes typing. */
const CONTROL = /\p{Cc}/gu;

export interface PrelogonLinkSources {
  readonly factory: () => RTCPeerConnection;
  readonly iceServers: readonly RTCIceServer[];
  readonly canvas: () => HTMLCanvasElement | undefined;
  /** The PC showed its screen: typing may start. */
  readonly live: () => void;
  /** The connection ended by itself; `signedIn` when the PC said that it was a sign-in. */
  readonly ended: (signedIn: boolean) => void;
}

/**
 * One connection to the Windows sign-in screen: a peer of its own with two channels, the ones the PC takes. `screen` carries the
 * images (the `s.*` messages of the PC screen) and `input` the typing (`pc.text.v2` and `pc.key.v2`) and the goodbye of the PC.
 * The first message of each one is the token of the offer. It keeps nothing of what is typed.
 */
export class PrelogonLink {
  readonly state = new ScreenConnectionState();
  private readonly picture: ScreenPagePicture;
  private readonly link: ScreenLink;
  private readonly input: RTCDataChannel;
  private commands = 0;
  /** The PC took the token on the input channel. */
  private ready = false;
  private done = false;

  constructor(private readonly sources: PrelogonLinkSources) {
    const { state } = this;
    this.picture = new ScreenPagePicture({
      state,
      canvas: sources.canvas,
      shown: (link) => link.loop.answered(),
    });
    const connection = configuredPeer(sources.factory, sources.iceServers);
    this.input = connection.createDataChannel('input', { ordered: true });
    const channel = connection.createDataChannel('screen', { ordered: true });
    channel.binaryType = 'arraybuffer';
    const link: ScreenLink = {
      connection,
      channel,
      assembler: new ScreenViewerFrameAssembler(),
      loop: new ScreenFrameLoop({
        send: (text) => channel.send(text),
        view: () => {
          const monitor = this.picture.current();
          if (!monitor) return null;
          const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, monitor.width));
          link.requested = { view: { monitor, layout: state.layout() }, width };
          return { monitor: monitor.id, width };
        },
        onTimeout: () => this.end(),
      }),
      parentSessionId: '',
      sessionId: null,
      painting: false,
      preferredMonitorId: null,
    };
    this.link = link;
    state.link = link;
    this.listen(channel, (data) => this.receiveScreen(data));
    this.listen(this.input, (data) => this.receiveInput(data));
    connection.addEventListener('connectionstatechange', () => {
      if (connection.connectionState === 'failed') this.end();
    });
  }

  async offer(): Promise<string> {
    const { connection } = this.link;
    await connection.setLocalDescription(await connection.createOffer());
    await gatherDirectIce(connection, { waitComplete: this.sources.iceServers.length > 0 });
    const sdp = connection.localDescription?.sdp;
    if (!sdp) throw new Error('oferta ausente');
    return sdp;
  }

  async accept({ sdp, token }: PrelogonSession): Promise<void> {
    const { channel, connection } = this.link;
    // The PC reads the token as `tok` on one channel and as `token` on the other, as in the rest of the app.
    this.input.addEventListener('open', () => this.send(this.input, { k: 'auth', tok: token }));
    channel.addEventListener('open', () => this.send(channel, { k: 'auth', token }));
    await connection.setRemoteDescription({ type: 'answer', sdp });
  }

  /** The PC accepted the approval: from here on its screen has to show up. The passkey before it takes the time it takes. */
  approved(): void {
    if (this.done || this.state.phase() === 'live') return;
    this.link.watchdog = setTimeout(() => this.end(), START_TIMEOUT_MS);
  }

  type(text: string): void {
    const clean = Array.from(text.replace(CONTROL, ''));
    for (let at = 0; at < clean.length; at += MAX_TEXT) {
      this.command(TEXT, { text: clean.slice(at, at + MAX_TEXT).join('') });
    }
  }

  press(key: PcKeyV1): void {
    this.command(KEY, { key });
  }

  /** Ends it from this side, without a notice to the page. */
  close(): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.link.watchdog);
    this.link.loop.stop();
    this.picture.clear();
    this.state.link = null;
    this.input.close();
    this.link.channel.close();
    this.link.connection.close();
  }

  private end(signedIn = false): void {
    if (this.done) return;
    this.close();
    this.sources.ended(signedIn);
  }

  private command(type: string, body: Record<string, unknown>): void {
    if (this.state.phase() !== 'live') return;
    this.send(this.input, { k: 'cmd', i: `c${++this.commands}`, t: type, b: body });
    // The image that shows the result comes sooner.
    this.link.loop.hurry();
  }

  private listen(channel: RTCDataChannel, receive: (data: unknown) => void): void {
    channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (this.done) return;
      try {
        receive(data);
      } catch {
        this.end();
      }
    });
    channel.addEventListener('close', () => this.end());
    channel.addEventListener('error', () => this.end());
  }

  private send(channel: RTCDataChannel, message: Record<string, unknown>): void {
    try {
      channel.send(JSON.stringify(message));
    } catch {
      // Never tried again nor reported: the message may be typed text.
      this.end();
    }
  }

  private receiveInput(data: unknown): void {
    const message = parse(data);
    if (message?.['k'] === 'bye') return this.end(message['r'] === 'signed_in');
    // The answer to each command changes nothing here: the image shows the result.
    if (message?.['k'] !== 'ready') return;
    const caps = message['caps'];
    if (!Array.isArray(caps) || ![TEXT, KEY].every((type) => caps.includes(type))) {
      return this.end();
    }
    this.ready = true;
    this.goLive();
  }

  private receiveScreen(data: unknown): void {
    if (typeof data !== 'string') return this.receiveFrame(data);
    const message = parseViewerMessage(data);
    const { state, link } = this;
    if (message.k === 's.same') link.loop.answered();
    if (message.k !== 's.mon') return;
    const asked = link.requested?.view.monitor.id;
    const gone = asked !== undefined && !message.monitors.some(({ id }) => id === asked);
    state.monitors.set(message.monitors);
    state.monitorId.set(chooseMonitor(message.monitors, state.monitorId()).id);
    state.layout.set(message.layout);
    if (state.phase() === 'live') {
      if (gone) link.loop.restart(true);
      return;
    }
    this.goLive();
  }

  /** The PC took the token on both channels and showed its monitors, in whichever order they came. */
  private goLive(): void {
    const { state, link } = this;
    if (!this.ready || state.monitors().length === 0) return;
    clearTimeout(link.watchdog);
    state.phase.set('live');
    link.loop.start();
    this.sources.live();
  }

  private receiveFrame(data: unknown): void {
    const { link, state } = this;
    const { requested } = link;
    const monitor = state.monitors().find(({ id }) => id === requested?.view.monitor.id);
    if (!(data instanceof ArrayBuffer) || link.painting || !requested || !monitor) {
      throw new Error('quadro inválido');
    }
    const frame = link.assembler.push(data, expectedFrameSize(requested.width, monitor));
    if (!frame) return;
    link.painting = true;
    void this.picture.paint(link, frame, requested.view).catch(() => this.end());
  }
}
