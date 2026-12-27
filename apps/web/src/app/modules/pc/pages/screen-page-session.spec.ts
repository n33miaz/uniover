import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import {
  IMAGE_SILENCE_MS,
  RENEW_MS,
  START_TIMEOUT_MS,
  ScreenConnectionState,
  type ScreenLink,
} from '../data/screen-connection-state';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import { ScreenPageSession, type ScreenSessionSources } from './screen-page-session';

class FakeChannel extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  binaryType = '';

  receive(data: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: typeof data === 'string' ? data : JSON.stringify(data) }),
    );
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
  readonly setRemoteDescription = vi.fn(async () => {
    this.channel.dispatchEvent(new Event('open'));
  });

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }
}

const ANSWER = { sessionId: 'screen-1', sdp: 'ANSWER', token: 'token-1', scopes: ['screen'] };
const MONITORS = {
  k: 's.mon',
  monitors: [
    { id: 3, width: 1280, height: 1024, primary: false },
    { id: 7, width: 1920, height: 1080, primary: true },
  ],
  layout: 1,
};

function setup({ blocks = false } = {}) {
  const state = new ScreenConnectionState();
  const visible = signal(true);
  const peer = new FakeConnection();
  const signaling = {
    offer: vi.fn(async () => ANSWER),
    close: vi.fn(async () => undefined),
  };
  const page = {
    resetView: vi.fn<ScreenSessionSources['resetView']>(),
    paint: vi.fn<ScreenSessionSources['paint']>(async () => undefined),
    lost: vi.fn<ScreenSessionSources['lost']>(),
    fail: vi.fn<ScreenSessionSources['fail']>(),
    accepted: vi.fn<ScreenSessionSources['accepted']>(),
    stopped: vi.fn<ScreenSessionSources['stopped']>(),
  };
  const session = TestBed.runInInjectionContext(
    () =>
      new ScreenPageSession({
        state,
        signaling: signaling as unknown as ScreenSessionSources['signaling'],
        current: computed(
          () => state.monitors().find((item) => item.id === state.monitorId()) ?? null,
        ),
        visible,
        active: () => true,
        blocks: () => blocks,
        ...page,
      }),
  );
  const open = (monitorId: number | null = null) =>
    session.open(() => peer as unknown as RTCPeerConnection, 'parent-1', monitorId);
  const link = (): ScreenLink => state.link!;
  const sent = () =>
    peer.channel.send.mock.calls.map(([text]) => JSON.parse(text) as Record<string, unknown>);
  return { state, visible, peer, signaling, page, session, open, link, sent };
}

describe('ScreenPageSession', () => {
  it('tells the direct channel about every piece of the image', async () => {
    const { open, peer } = setup();
    await open(3);
    const sign = TestBed.inject(DirectScreenSign);
    expect(sign.lastHeard('parent-1')).toBe(0);
    peer.channel.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(8) }));
    expect(sign.lastHeard('parent-1')).toBeGreaterThan(0);
    expect(sign.lastHeard('parent-2')).toBe(0);
  });

  it('outlives the channel only when the PC keeps it and its image still arrives', async () => {
    const { session, open, link, peer } = setup();
    await open(3);
    const sign = TestBed.inject(DirectScreenSign);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      sign.outlive('parent-1');
      expect(session.outlivesChannel(link())).toBe(false); // nothing came yet
      peer.channel.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(8) }));
      expect(session.outlivesChannel(link())).toBe(true);
      sign.outlive('parent-2');
      expect(session.outlivesChannel(link())).toBe(false);
      sign.outlive('parent-1');
      clock.mockReturnValue(now + IMAGE_SILENCE_MS + 1);
      expect(session.outlivesChannel(link())).toBe(false);
      clock.mockReturnValue(now);
      link().ended = true;
      expect(session.outlivesChannel(link())).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('after a network change outlives the channel only with bytes that came since', async () => {
    const { session, open, link, peer } = setup();
    await open(3);
    const sign = TestBed.inject(DirectScreenSign);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const bytes = () =>
      peer.channel.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(8) }));
    try {
      sign.outlive('parent-1');
      bytes();
      expect(session.outlivesChannel(link())).toBe(true);
      sign.networkChanged();
      expect(session.outlivesChannel(link())).toBe(false);
      expect(sign.lastHeard('parent-1')).toBe(0);
      clock.mockReturnValue(now + 1);
      bytes();
      expect(session.outlivesChannel(link())).toBe(true);
      expect(sign.lastHeard('parent-1')).toBe(now + 1);
    } finally {
      clock.mockRestore();
    }
  });

  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('opens under the parent session and authorizes the channel', async () => {
    const { state, signaling, page, open, link, sent } = setup();
    state.viewState.set('locked');
    state.failure.set('setup');
    await open(3);

    expect(signaling.offer).toHaveBeenCalledWith('OFFER', {
      scopes: ['screen'],
      tvId: null,
      parentSessionId: 'parent-1',
    });
    expect(link().sessionId).toBe('screen-1');
    expect(sent()).toEqual([{ k: 'auth', token: 'token-1' }]);
    expect(state.phase()).toBe('connecting');
    expect(state.viewState()).toBe('ok');
    expect(state.failure()).toBeNull();
    expect(state.monitorId()).toBe(3);
    expect(page.fail).not.toHaveBeenCalled();
  });

  it('fails without a link when the connection cannot be created', async () => {
    const { state, page, session } = setup();
    await session.open(
      () => {
        throw new Error('unsupported');
      },
      'parent-1',
      null,
    );

    expect(state.link).toBeNull();
    expect(page.fail).toHaveBeenCalledExactlyOnceWith(null, 'setup');
  });

  it('reports the step that failed', async () => {
    const offer = setup();
    offer.peer.createOffer.mockRejectedValueOnce(new Error('offer'));
    await offer.open();
    expect(offer.page.fail).toHaveBeenCalledExactlyOnceWith(offer.link(), 'local-offer');

    const scope = setup();
    scope.signaling.offer.mockResolvedValueOnce({ ...ANSWER, scopes: [] });
    await scope.open();
    expect(scope.page.fail).toHaveBeenCalledExactlyOnceWith(scope.link(), 'scope-missing');

    const answer = setup();
    answer.peer.setRemoteDescription.mockRejectedValueOnce(new Error('answer'));
    await answer.open();
    expect(answer.page.fail).toHaveBeenCalledExactlyOnceWith(answer.link(), 'remote-answer');
  });

  it('reports a refused offer as a cloud failure', async () => {
    const { signaling, page, open, link } = setup();
    signaling.offer.mockRejectedValueOnce(new Error('refused'));
    await open();

    expect(page.fail).toHaveBeenCalledExactlyOnceWith(link(), expect.any(String), 'cloud');
  });

  it('closes on the server a session answered after it was closed here', async () => {
    const { state, signaling, page, session, open, link, peer } = setup();
    signaling.offer.mockImplementationOnce(async () => {
      session.close(link());
      return ANSWER;
    });
    await open();

    expect(state.link).toBeNull();
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('screen-1', true);
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
    expect(page.fail).not.toHaveBeenCalled();
  });

  it('ignores the answer to an offer whose channel was replaced', async () => {
    const accepted = setup();
    accepted.signaling.offer.mockImplementationOnce(async () => {
      accepted.link().ended = true;
      return ANSWER;
    });
    await accepted.open();
    expect(accepted.signaling.close).toHaveBeenCalledExactlyOnceWith('screen-1', true);
    expect(accepted.page.accepted).not.toHaveBeenCalled();

    const refused = setup();
    refused.signaling.offer.mockImplementationOnce(async () => {
      refused.link().ended = true;
      throw new Error('refused');
    });
    await refused.open();
    expect(refused.page.fail).not.toHaveBeenCalled();
  });

  it('closes the channel, the connection and the server session, with no timer left', async () => {
    const { state, signaling, page, session, open, link, peer } = setup();
    await open();
    session.close(link());
    vi.advanceTimersByTime(RENEW_MS + START_TIMEOUT_MS);

    expect(state.link).toBeNull();
    expect(peer.channel.close).toHaveBeenCalledTimes(1);
    expect(peer.close).toHaveBeenCalledTimes(1);
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('screen-1', true);
    expect(page.lost).not.toHaveBeenCalled();
  });

  it('goes live with the monitor list, asks for a frame and tells the time of the session runs', async () => {
    const { state, page, open, link, peer, sent } = setup();
    await open();
    peer.channel.receive(MONITORS);

    expect(state.phase()).toBe('live');
    expect(state.monitorId()).toBe(7);
    expect(sent().at(-1)).toMatchObject({ k: 's.get', monitor: 7, width: 1280 });

    page.lost.mockClear();
    vi.advanceTimersByTime(RENEW_MS);
    expect(page.accepted).toHaveBeenCalledExactlyOnceWith(link());
    expect(page.lost).not.toHaveBeenCalledWith(link(), 'start-timeout');
  });

  /** Opens the session and answers its first request; the page has drawn `shown`. Gives what is asked next. */
  async function secondRequest(made: ReturnType<typeof setup>, shown: number) {
    await made.open();
    made.peer.channel.receive(MONITORS);
    made.link().shown = shown;
    made.peer.channel.receive({ k: 's.same', crc: 1 });
    vi.advanceTimersByTime(1_000);
    return made.sent().at(-1);
  }

  it('names the image on show to a PC that sends only what changed', async () => {
    const made = setup({ blocks: true });
    const next = await secondRequest(made, 12);

    const [, first] = made.sent();
    expect(first).toMatchObject({ k: 's.get', reset: true });
    expect(first).not.toHaveProperty('base');
    expect(next).toMatchObject({ k: 's.get', reset: false, base: 12 });
    expect(made.link().requested).toMatchObject({ base: 12 });
  });

  it('asks a PC of before with the fields it knows', async () => {
    const next = await secondRequest(setup(), 12);

    expect(next).toMatchObject({ k: 's.get', reset: false });
    expect(next).not.toHaveProperty('base');
  });

  it('goes live without asking for frames while the page is hidden', async () => {
    const { state, visible, open, peer, sent } = setup();
    visible.set(false);
    await open();
    peer.channel.receive(MONITORS);

    expect(state.phase()).toBe('live');
    expect(sent().some((message) => message['k'] === 's.get')).toBe(false);
  });

  it('resets the view only when the arrangement changes', async () => {
    const { page, open, peer } = setup();
    await open();
    peer.channel.receive(MONITORS);
    peer.channel.receive(MONITORS);
    expect(page.resetView).not.toHaveBeenCalled();

    peer.channel.receive({ ...MONITORS, layout: 2 });
    expect(page.resetView).toHaveBeenCalledTimes(1);
  });

  it('follows the state of the PC and tells the page when the owner stops', async () => {
    const { state, page, open, peer } = setup();
    await open();
    peer.channel.receive({ k: 's.state', state: 'locked' });
    expect(state.viewState()).toBe('locked');
    expect(page.stopped).not.toHaveBeenCalled();

    peer.channel.receive({ k: 's.state', state: 'stopped' });
    expect(state.viewState()).toBe('stopped');
    expect(page.stopped).toHaveBeenCalledTimes(1);
  });

  it('reports each way the session drops', async () => {
    const { page, open, link, peer } = setup();
    await open();
    peer.connectionState = 'disconnected';
    peer.dispatchEvent(new Event('connectionstatechange'));
    expect(page.lost).not.toHaveBeenCalled();

    peer.connectionState = 'failed';
    peer.dispatchEvent(new Event('connectionstatechange'));
    peer.channel.dispatchEvent(new Event('close'));
    peer.channel.dispatchEvent(new Event('error'));
    peer.channel.receive('not json');
    vi.advanceTimersByTime(START_TIMEOUT_MS);

    expect(page.lost.mock.calls).toEqual(
      [
        'connection-failed',
        'channel-closed',
        'channel-error',
        'invalid-message',
        'start-timeout',
      ].map((cause) => [link(), cause]),
    );
  });

  it('ignores messages of a session that is no longer the open one', async () => {
    const { state, page, session, open, link, peer } = setup();
    await open();
    session.close(link());
    peer.channel.receive(MONITORS);
    peer.channel.receive('not json');

    expect(state.monitors()).toEqual([]);
    expect(page.lost).not.toHaveBeenCalled();
  });
});
