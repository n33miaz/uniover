import { signal } from '@angular/core';
import { type ScreenPhase } from '../data/screen-connection-state';
import { ScreenPageOpening, type ScreenOpeningSources } from './screen-page-opening';

/** An opening over fake parts that records, in order, what it asked of them. */
function setup() {
  const calls: string[] = [];
  const record = (name: string) => vi.fn(() => void calls.push(name));
  const state = {
    link: null as object | null,
    phase: signal<ScreenPhase>('idle'),
    reconnecting: signal(false),
    monitorId: signal<number | null>(null),
    failure: signal<string | null>(null),
  };
  const signals = {
    canOpen: signal(true),
    warm: signal(false),
    parentSessionId: signal<string | null>('parent-1'),
    probing: signal(false),
    directBlock: signal<string | null>(null),
    unavailable: signal(false),
  };
  const factory = () => ({}) as RTCPeerConnection;
  const lockedRetry = { scheduled: false, cancel: record('lockedRetry.cancel') };
  const approval = { directBlock: signals.directBlock, retry: vi.fn(() => Promise.resolve()) };
  const session = {
    open: vi.fn(() => {
      calls.push('session.open');
      return Promise.resolve();
    }),
  };
  // Closing the session in use forgets its link and monitor, as the page does.
  const close = vi.fn(() => {
    calls.push('close');
    state.link = null;
    state.monitorId.set(null);
  });
  const sources = {
    state,
    canOpen: signals.canOpen,
    warm: signals.warm,
    factory,
    parentSessionId: signals.parentSessionId,
    probing: signals.probing,
    approval,
    lockedRetry,
    reconnection: { cancel: record('reconnection.cancel') },
    background: { forgetResume: record('background.forgetResume') },
    loadingLight: { tapped: record('loadingLight.tapped'), unavailable: signals.unavailable },
    session,
    linkLife: { stopTrying: record('linkLife.stopTrying') },
    retryChannel: record('retryChannel'),
    close,
  };
  const create = (overrides: Partial<Record<keyof ScreenOpeningSources, unknown>> = {}) =>
    new ScreenPageOpening({ ...sources, ...overrides } as unknown as ScreenOpeningSources);
  return { calls, state, signals, factory, lockedRetry, approval, session, create };
}

const STOPPED = ['background.forgetResume', 'lockedRetry.cancel', 'reconnection.cancel', 'close'];
const OPENED = ['linkLife.stopTrying', 'session.open'];

describe('ScreenPageOpening', () => {
  describe('canReconnect', () => {
    it.each<ScreenPhase>(['idle', 'connecting', 'live', 'paused', 'locked', 'stopped', 'failed'])(
      'is offered on a page that is not warm, in the %s phase and while reconnecting',
      (phase) => {
        const { state, create } = setup();
        state.phase.set(phase);
        state.reconnecting.set(true);
        expect(create().canReconnect()).toBe(true);
      },
    );

    it.each<[ScreenPhase, boolean]>([
      ['idle', true],
      ['connecting', false],
      ['live', false],
      ['paused', true],
      ['locked', true],
      ['stopped', true],
      ['failed', true],
    ])('on a warm page in the %s phase is %s', (phase, offered) => {
      const { state, signals, create } = setup();
      signals.warm.set(true);
      state.phase.set(phase);
      expect(create().canReconnect()).toBe(offered);
    });

    it('is not offered on a warm page that is already reconnecting', () => {
      const { state, signals, create } = setup();
      signals.warm.set(true);
      state.phase.set('failed');
      state.reconnecting.set(true);
      expect(create().canReconnect()).toBe(false);
    });

    it('follows the direct channel', () => {
      const { signals, create } = setup();
      const opening = create();
      expect(opening.canReconnect()).toBe(true);
      signals.canOpen.set(false);
      expect(opening.canReconnect()).toBe(false);
    });
  });

  describe('open', () => {
    it.each<[number | null | undefined, number | null]>([
      [undefined, null],
      [null, null],
      [0, 0],
      [2, 2],
    ])('opens a session asked for monitor %s', async (asked, expected) => {
      const { calls, factory, session, create } = setup();
      await create().open(asked);
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-1', expected);
      expect(calls).toEqual(OPENED);
    });

    it('cancels a scheduled retry of a locked PC first', async () => {
      const { calls, lockedRetry, create } = setup();
      lockedRetry.scheduled = true;
      await create().open();
      expect(calls).toEqual(['lockedRetry.cancel', ...OPENED]);
    });

    it.each<[string, (parts: ReturnType<typeof setup>) => void]>([
      ['a session is in use', ({ state }) => (state.link = {})],
      ['the direct channel is away', ({ signals }) => signals.canOpen.set(false)],
      ['there is no parent session', ({ signals }) => signals.parentSessionId.set(null)],
      ['the parent session id is empty', ({ signals }) => signals.parentSessionId.set('')],
      ['a screen probe holds the lease', ({ signals }) => signals.probing.set(true)],
    ])('does nothing while %s', async (_reason, arrange) => {
      const parts = setup();
      parts.lockedRetry.scheduled = true;
      arrange(parts);
      await parts.create().open();
      expect(parts.calls).toEqual([]);
    });

    it('does nothing on a device without peer connections', async () => {
      const { calls, create } = setup();
      await create({ factory: null }).open();
      expect(calls).toEqual([]);
    });

    it('passes on the failure of the session', async () => {
      const { session, create } = setup();
      session.open.mockRejectedValue(new Error('no offer'));
      await expect(create().open()).rejects.toThrow('no offer');
    });
  });

  describe('stop', () => {
    it('drops every way back before closing, with or without a session', () => {
      const { calls, create } = setup();
      create().stop();
      expect(calls).toEqual(STOPPED);
    });
  });

  describe('reconnect', () => {
    it('closes the session and opens another on the same monitor', () => {
      const { calls, state, factory, session, create } = setup();
      state.link = {};
      state.monitorId.set(2);
      create().reconnect();
      expect(calls).toEqual([...STOPPED, ...OPENED]);
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-1', 2);
    });

    it('keeps the screen as it is while the direct channel is away', () => {
      const { calls, state, signals, create } = setup();
      state.link = {};
      signals.canOpen.set(false);
      create().reconnect();
      expect(calls).toEqual([]);
      expect(state.link).not.toBeNull();
    });
  });

  describe('ask', () => {
    it('lets a first try still within its time go on', () => {
      const { calls, state, approval, create } = setup();
      state.link = {};
      state.failure.set('device-pending');
      create().ask();
      expect(calls).toEqual(['loadingLight.tapped']);
      expect(approval.retry).not.toHaveBeenCalled();
    });

    it('starts over a try that is past its time, on the same monitor', () => {
      const { calls, state, signals, factory, session, create } = setup();
      state.link = {};
      state.monitorId.set(1);
      signals.unavailable.set(true);
      create().ask();
      expect(calls).toEqual(['loadingLight.tapped', ...STOPPED, ...OPENED]);
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-1', 1);
    });

    it('asks at once when no session is in use', () => {
      const { calls, state, approval, create } = setup();
      create().ask();
      expect(calls).toEqual(['loadingLight.tapped', ...STOPPED, ...OPENED]);
      expect(approval.retry).not.toHaveBeenCalled();
      expect(state.phase()).toBe('idle');
    });

    it('asks for the channel again when it is away, and clears the failure', () => {
      const { calls, state, signals, create } = setup();
      signals.canOpen.set(false);
      state.phase.set('failed');
      state.failure.set('timeout');
      create().ask();
      expect(calls).toEqual(['loadingLight.tapped', ...STOPPED, 'retryChannel']);
      expect(state.failure()).toBeNull();
      expect(state.phase()).toBe('idle');
    });

    // With the channel up the block is the failure on show; without it, what refused the channel.
    it.each([true, false])('asks for approval again, direct channel up: %s', (canOpen) => {
      for (const block of ['device-pending', 'device-unknown']) {
        const { state, signals, approval, create } = setup();
        signals.canOpen.set(canOpen);
        (canOpen ? state.failure : signals.directBlock).set(block);
        create().ask();
        expect(approval.retry).toHaveBeenCalledOnce();
      }
    });

    it.each([true, false])(
      'does not ask again for a denied or forbidden device, direct channel up: %s',
      (canOpen) => {
        for (const block of ['device-denied', 'forbidden']) {
          const { state, signals, approval, create } = setup();
          signals.canOpen.set(canOpen);
          (canOpen ? state.failure : signals.directBlock).set(block);
          create().ask();
          expect(approval.retry).not.toHaveBeenCalled();
        }
      },
    );

    it('reads only the block that applies to the state of the channel', () => {
      const up = setup();
      up.signals.directBlock.set('device-pending');
      up.create().ask();
      expect(up.approval.retry).not.toHaveBeenCalled();

      const away = setup();
      away.signals.canOpen.set(false);
      away.state.failure.set('device-pending');
      away.create().ask();
      expect(away.approval.retry).not.toHaveBeenCalled();
    });
  });
});
