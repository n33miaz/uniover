import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  EXTEND_MS,
  RENEW_TOUCH_WAIT_MS,
  ScreenConnectionState,
} from '../data/screen-connection-state';
import { createScreenPageConnection, type ScreenConnectionSources } from './screen-page-connection';

class FakeChannel extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  binaryType = '';

  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  readonly close = vi.fn();
  readonly channel = new FakeChannel();
  readonly createDataChannel = vi.fn(() => this.channel);
  readonly createOffer = vi.fn(async () => ({ type: 'offer' as const, sdp: 'OFFER' }));
  readonly setRemoteDescription = vi.fn(async () => undefined);

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }
}

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';
  readonly defaultView = new EventTarget();

  show(visibility: DocumentVisibilityState): void {
    this.visibilityState = visibility;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

const ANSWER = { sessionId: 'screen-1', sdp: 'ANSWER', token: 'token-1', scopes: ['screen'] };
const monitorList = (layout: number) => ({
  k: 's.mon',
  monitors: [{ id: 3, width: 1280, height: 1024, primary: true }],
  layout,
});

function setup({ webRtc = true } = {}) {
  const state = new ScreenConnectionState();
  const doc = new FakeDocument();
  const peers: FakeConnection[] = [];
  const factory = vi.fn(() => {
    const peer = new FakeConnection();
    peers.push(peer);
    return peer as unknown as RTCPeerConnection;
  });
  const signals = {
    canOpen: signal(true),
    warm: signal(false),
    allowed: signal(true),
    parentSessionId: signal<string | null>('parent-1'),
    renewing: signal(false),
  };
  const signaling = {
    offer: vi.fn(async () => ANSWER),
    close: vi.fn(async () => undefined),
  };
  const extension = { extend: vi.fn(async () => 90_000) };
  const telemetry = { record: vi.fn() };
  const direct = {
    pcSessionId: signals.parentSessionId,
    renewing: signals.renewing,
    retryNow: vi.fn(),
  };
  const screenInput = {
    touching: false,
    notice: signal<string | null>(null),
    settleTouch: vi.fn(),
    resetZoom: vi.fn(),
  };
  const picture = { current: () => state.monitors()[0] ?? null, paint: vi.fn(), clear: vi.fn() };
  const open = vi.fn();
  const hiddenGraceMs = signal(0);
  const sources = {
    doc,
    state,
    access: { allowed: signals.allowed, blocks: () => false },
    direct,
    signaling,
    extension,
    telemetry,
    factory: webRtc ? factory : null,
    canOpen: signals.canOpen,
    warm: signals.warm,
    active: signal(true),
    hiddenGraceMs,
    reconnectDelaysMs: signal([1_000]),
    reconnectLimitMs: signal(5_000),
    quietRetryMs: signal(20_000),
    probing: signal(false),
    picture,
    screenInput,
    approval: { directBlock: signal(null), retry: vi.fn() },
    loadingLight: { tapped: vi.fn(), unavailable: signal(false) },
    open,
  };
  const connection = TestBed.runInInjectionContext(() =>
    createScreenPageConnection(sources as unknown as ScreenConnectionSources),
  );
  /** A session accepted by the PC, with the monitor list already on the page. */
  const live = async () => {
    await connection.opening.open(3);
    peers[0].channel.receive(monitorList(1));
  };
  const watch = () => {
    TestBed.runInInjectionContext(() => {
      connection.background.watch();
      connection.reconnection.watch();
    });
    TestBed.tick();
  };
  return {
    state,
    doc,
    peers,
    factory,
    signals,
    signaling,
    extension,
    telemetry,
    direct,
    screenInput,
    picture,
    open,
    hiddenGraceMs,
    connection,
    live,
    watch,
  };
}

describe('createScreenPageConnection', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('asks nothing of the page or the PC while it is being wired', () => {
    const { factory, signaling, open, picture, telemetry } = setup();

    expect(factory).not.toHaveBeenCalled();
    expect(signaling.offer).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(picture.clear).not.toHaveBeenCalled();
    expect(telemetry.record).not.toHaveBeenCalled();
  });

  describe('opening', () => {
    it('offers the screen under the direct channel of the moment', async () => {
      const { connection, signals, signaling, state } = setup();
      signals.parentSessionId.set('parent-2');

      await connection.opening.open(3);

      expect(signaling.offer).toHaveBeenCalledExactlyOnceWith('OFFER', {
        scopes: ['screen'],
        tvId: null,
        parentSessionId: 'parent-2',
      });
      expect(state.link?.sessionId).toBe('screen-1');
      expect(state.monitorId()).toBe(3);
    });

    it('opens nothing where the browser has no WebRTC', async () => {
      const { connection, signaling, state } = setup({ webRtc: false });

      await connection.opening.open(3);
      connection.linkLife.openBehind(3);

      expect(signaling.offer).not.toHaveBeenCalled();
      expect(state.link).toBeNull();
      expect(state.standby).toBeNull();
    });

    it('closes the session and clears the screen when stopped', async () => {
      const { connection, live, state, peers, signaling, picture } = setup();
      await live();

      connection.opening.stop();

      expect(state.link).toBeNull();
      expect(state.phase()).toBe('idle');
      expect(peers[0].close).toHaveBeenCalled();
      expect(signaling.close).toHaveBeenCalledWith('screen-1', true);
      expect(picture.clear).toHaveBeenCalled();
    });

    it('asks the direct channel to come back on a tap while it is away', () => {
      const { connection, signals, direct, open, signaling } = setup();
      signals.canOpen.set(false);

      connection.opening.ask();

      expect(direct.retryNow).toHaveBeenCalledOnce();
      expect(open).not.toHaveBeenCalled();
      expect(signaling.offer).not.toHaveBeenCalled();
    });
  });

  describe('the open session', () => {
    it('asks the server for more time once the PC took the offer', async () => {
      const { live, extension, state } = setup();
      await live();
      // No frame is served here: without this the frame timeout would end the session first.
      state.link!.loop.stop();

      await vi.advanceTimersByTimeAsync(EXTEND_MS);

      expect(extension.extend).toHaveBeenCalledExactlyOnceWith('screen-1', 'parent-1');
    });

    it('drops the pending touch and the zoom when the monitors are rearranged', async () => {
      const { live, peers, screenInput } = setup();
      await live();
      expect(screenInput.settleTouch).not.toHaveBeenCalled();

      peers[0].channel.receive(monitorList(2));

      expect(screenInput.settleTouch).toHaveBeenCalledOnce();
      expect(screenInput.resetZoom).toHaveBeenCalledOnce();
    });

    it('does not ask for frames while the page is hidden', async () => {
      const { connection, doc, peers, state, hiddenGraceMs, watch } = setup();
      // Time to stay open while hidden: the session is still there when the PC answers.
      hiddenGraceMs.set(30_000);
      watch();
      await connection.opening.open(3);
      doc.show('hidden');

      peers[0].channel.receive(monitorList(1));

      expect(state.phase()).toBe('live');
      expect(peers[0].channel.send).not.toHaveBeenCalled();
    });

    it('ends as stopped when the owner stops the view on the PC', async () => {
      const { live, peers, state, picture } = setup();
      await live();

      peers[0].channel.receive({ k: 's.state', state: 'stopped' });

      expect(state.phase()).toBe('stopped');
      expect(state.link).toBeNull();
      expect(picture.clear).toHaveBeenCalled();
    });

    it('fails and records the cause when the channel closes', async () => {
      const { live, peers, state, telemetry } = setup();
      await live();

      peers[0].channel.dispatchEvent(new Event('close'));

      expect(state.phase()).toBe('failed');
      expect(state.failure()).toBe('channel-closed');
      expect(state.link).toBeNull();
      expect(telemetry.record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: 'command-failure', module: 'pc', transport: 'direct' }),
      );
    });

    it('records a refused offer as a failure of the server path', async () => {
      const { connection, signaling, state, telemetry } = setup();
      signaling.offer.mockRejectedValueOnce(new Error('refused'));

      await connection.opening.open(3);

      expect(state.phase()).toBe('failed');
      expect(state.link).toBeNull();
      expect(telemetry.record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ transport: 'cloud' }),
      );
    });

    it('waits for the finger to leave before opening the replacement', async () => {
      const { connection, live, state, screenInput, signaling } = setup();
      await live();
      screenInput.touching = true;

      connection.linkLife.renew(state.link!);
      expect(signaling.offer).toHaveBeenCalledOnce();

      screenInput.touching = false;
      await vi.advanceTimersByTimeAsync(RENEW_TOUCH_WAIT_MS);

      expect(signaling.offer).toHaveBeenCalledTimes(2);
      expect(state.standby).not.toBeNull();
    });

    it('reports lost access when the permission is gone at renewal', async () => {
      const { connection, live, state, signals } = setup();
      await live();
      signals.canOpen.set(false);
      signals.allowed.set(false);

      connection.linkLife.renew(state.link!);

      expect(state.failure()).toBe('access-lost');
      expect(state.phase()).toBe('failed');
    });
  });

  describe('reopening by itself', () => {
    it('asks the page to reopen while the PC stays locked', async () => {
      const { connection, state, open } = setup();
      state.phase.set('locked');

      connection.lockedRetry.start(3);
      expect(state.autoResume()).toBe(true);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(open).toHaveBeenCalledExactlyOnceWith(3);
    });

    it('gives up the locked retry once the page is no longer locked', async () => {
      const { connection, state, open } = setup();
      state.phase.set('locked');
      connection.lockedRetry.start(3);
      state.phase.set('idle');

      await vi.advanceTimersByTimeAsync(3_000);

      expect(open).not.toHaveBeenCalled();
      expect(state.autoResume()).toBe(false);
    });

    it('pauses a hidden page with the last frame and reopens it on return', async () => {
      const { live, doc, state, picture, open, watch } = setup();
      watch();
      await live();

      doc.show('hidden');

      expect(state.phase()).toBe('paused');
      expect(state.link).toBeNull();
      expect(picture.clear).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();

      doc.show('visible');

      expect(open).toHaveBeenCalledExactlyOnceWith(3);
    });

    it.each([
      { allowed: true, phase: 'connecting', reconnecting: true },
      { allowed: false, phase: 'paused', reconnecting: false },
    ])(
      'on return without the direct channel, with access $allowed, is $phase',
      async ({ allowed, phase, reconnecting }) => {
        const { live, doc, state, signals, watch } = setup();
        signals.warm.set(true);
        watch();
        await live();
        doc.show('hidden');
        signals.canOpen.set(false);
        signals.allowed.set(allowed);

        doc.show('visible');

        expect(state.phase()).toBe(phase);
        expect(state.reconnecting()).toBe(reconnecting);
      },
    );

    it('reopens a warm screen after a drop, keeping the last frame', async () => {
      const { live, peers, state, signals, picture, open, watch } = setup();
      signals.warm.set(true);
      watch();
      await live();

      peers[0].channel.dispatchEvent(new Event('close'));

      expect(state.phase()).toBe('connecting');
      expect(state.reconnecting()).toBe(true);
      expect(picture.clear).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1_000);
      TestBed.tick();

      expect(open).toHaveBeenCalledExactlyOnceWith(3);
    });

    it('drops the image once it waited too long, and goes on trying behind', async () => {
      const { live, peers, state, signals, picture, connection, watch } = setup();
      signals.warm.set(true);
      watch();
      await live();
      peers[0].channel.dispatchEvent(new Event('close'));

      await vi.advanceTimersByTimeAsync(5_000);

      expect(state.phase()).toBe('failed');
      expect(state.failure()).toBe('channel-closed');
      expect(state.reconnecting()).toBe(false);
      expect(picture.clear).toHaveBeenCalled();
      expect(connection.reconnection.stillTrying()).toBe(true);

      await vi.advanceTimersByTimeAsync(20_000);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);

      expect(peers).toHaveLength(2);
      expect(state.standby?.connection).toBe(peers[1]);
      expect(state.phase()).toBe('failed');
    });
  });
});
