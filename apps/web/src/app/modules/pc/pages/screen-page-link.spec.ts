import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  EXTEND_MS,
  IMAGE_CHECK_MS,
  PROCESS_LIMIT_MS,
  RENEW_RETRY_MS,
  RENEW_SWAP_LIMIT_MS,
  RENEW_TOUCH_WAITS,
  RENEW_TOUCH_WAIT_MS,
  ScreenConnectionState,
  type ScreenLink,
  type ScreenPhase,
  TAP_RESEND_LIMIT_MS,
} from '../data/screen-connection-state';
import type { ScreenFailureCause } from '../data/screen-failure';
import { ScreenPageLink } from './screen-page-link';

function fakeLink(parentSessionId = 'parent-1') {
  return { parentSessionId, loop: { stop: vi.fn() } } as unknown as ScreenLink;
}

/** A live session on monitor 7 over the channel `parent-1`, on a page on show; every source is writable. */
function setup() {
  const state = new ScreenConnectionState();
  const link = fakeLink();
  state.link = link;
  state.phase.set('live');
  state.monitorId.set(7);
  const sources = {
    state,
    session: {
      open: vi.fn(async (_factory: unknown, parentSessionId: string) => {
        state.standby = fakeLink(parentSessionId);
      }),
      dropStandby: vi.fn(() => {
        state.standby = null;
      }),
      outlivesChannel: vi.fn<(link: ScreenLink) => boolean>(() => false),
      samePc: vi.fn<(link: ScreenLink, next: string) => boolean | null>(() => null),
    },
    reconnection: {
      schedule: vi.fn<(cause: ScreenFailureCause) => boolean>(() => false),
      cancel: vi.fn(() => state.reconnecting.set(false)),
      planQuiet: vi.fn(),
      hurryQuiet: vi.fn(),
      stopQuiet: vi.fn(),
      stillTrying: signal(false),
    },
    background: { pauseIfHidden: vi.fn(() => false) },
    lockedRetry: { cancel: vi.fn() },
    requestExtension: vi.fn(async () => 90_000),
    telemetry: { record: vi.fn() },
    factory: vi.fn<() => RTCPeerConnection>(),
    parentSessionId: signal<string | null>('parent-1'),
    renewing: signal(false),
    canOpen: signal(true),
    allowed: signal(true),
    touching: vi.fn(() => false),
    finish: vi.fn<(next: ScreenPhase, keepView?: boolean) => void>((next) => {
      state.link = null;
      state.phase.set(next);
    }),
    clearView: vi.fn((next: ScreenPhase) => state.phase.set(next)),
  };
  const life = TestBed.runInInjectionContext(() => {
    const created = new ScreenPageLink(sources);
    created.watch();
    return created;
  });
  TestBed.tick();
  return { ...sources, link, life };
}

describe('ScreenPageLink', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('the direct channel under the screen', () => {
    it('renewed, opens another session on the new channel and holds the image', () => {
      const { state, link, session, factory, parentSessionId, finish } = setup();
      parentSessionId.set('parent-2');
      TestBed.tick();
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-2', 7, true);
      expect(link.ended).toBe(true);
      expect(link.loop.stop).toHaveBeenCalledOnce();
      expect(state.link).toBe(link);
      expect(finish).not.toHaveBeenCalled();
    });

    it('renewed on another PC, does not hold the image of the last one', () => {
      const { session, factory, parentSessionId, finish } = setup();
      session.samePc.mockReturnValue(false);
      parentSessionId.set('parent-2');
      TestBed.tick();
      expect(finish).toHaveBeenCalledExactlyOnceWith('connecting');
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-2', null);
    });

    it('renewed on another PC while hidden, takes the image away and waits for the return', () => {
      const { state, session, background, parentSessionId, finish, clearView } = setup();
      background.pauseIfHidden.mockImplementation(() => {
        state.link = null;
        state.phase.set('paused');
        return true;
      });
      session.samePc.mockReturnValue(false);
      parentSessionId.set('parent-2');
      TestBed.tick();
      expect(clearView).toHaveBeenCalledExactlyOnceWith('paused');
      expect(finish).not.toHaveBeenCalled();
      expect(session.open).not.toHaveBeenCalled();
    });

    it('renewed, holds the image only for a limited time', () => {
      const { parentSessionId, finish } = setup();
      parentSessionId.set('parent-2');
      TestBed.tick();
      vi.advanceTimersByTime(RENEW_SWAP_LIMIT_MS - 1);
      expect(finish).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(finish).toHaveBeenCalledExactlyOnceWith('failed');
    });

    it('renewed with only a quiet attempt open, hurries the next attempt', () => {
      const { state, session, reconnection, parentSessionId } = setup();
      state.link = null;
      state.standby = fakeLink();
      parentSessionId.set('parent-2');
      TestBed.tick();
      expect(session.dropStandby).toHaveBeenCalledOnce();
      expect(reconnection.hurryQuiet).toHaveBeenCalledOnce();
      expect(session.open).not.toHaveBeenCalled();
    });

    it.each([
      [true, 'direct-lost'],
      [false, 'access-lost'],
    ] as const)('lost with the permission %s, fails with %s', (permitted, cause) => {
      const { state, allowed, canOpen } = setup();
      allowed.set(permitted);
      canOpen.set(false);
      TestBed.tick();
      expect(state.failure()).toBe(cause);
    });

    it('lost while hidden, pauses without a failure', () => {
      const { state, background, canOpen, reconnection, telemetry, finish } = setup();
      background.pauseIfHidden.mockReturnValue(true);
      canOpen.set(false);
      TestBed.tick();
      expect(background.pauseIfHidden).toHaveBeenCalledOnce();
      expect(state.failure()).toBeNull();
      expect(reconnection.schedule).not.toHaveBeenCalled();
      expect(telemetry.record).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
    });

    it('lost with the permission while hidden, still fails', () => {
      const { state, background, allowed, canOpen } = setup();
      background.pauseIfHidden.mockReturnValue(true);
      allowed.set(false);
      canOpen.set(false);
      TestBed.tick();
      expect(state.failure()).toBe('access-lost');
    });

    it('fails an ended session when the renewal that explained it did not come to be', () => {
      const { state, link, life, renewing, finish } = setup();
      renewing.set(true);
      TestBed.tick();
      life.lost(link, 'channel-closed');
      expect(link.ended).toBe(true);
      expect(finish).not.toHaveBeenCalled();
      renewing.set(false);
      TestBed.tick();
      expect(state.failure()).toBe('channel-closed');
      expect(finish).toHaveBeenCalledExactlyOnceWith('failed');
    });
  });

  describe('the direct channel that dropped with the image still arriving', () => {
    /** The channel went away, and the PC keeps the session for the next one. */
    function dropped() {
      const page = setup();
      page.link.sessionId = 'screen-1';
      page.session.outlivesChannel.mockReturnValue(true);
      page.session.samePc.mockReturnValue(true);
      page.parentSessionId.set(null);
      page.canOpen.set(false);
      TestBed.tick();
      return page;
    }
    type Page = ReturnType<typeof dropped>;
    async function back({ parentSessionId, canOpen }: Page, parent = 'parent-2') {
      parentSessionId.set(parent);
      canOpen.set(true);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }

    it('keeps the session as it is, with no failure and no reconnect', () => {
      const { state, link, finish, telemetry, reconnection } = dropped();
      vi.advanceTimersByTime(10 * IMAGE_CHECK_MS);
      expect(state.link).toBe(link);
      expect(state.phase()).toBe('live');
      expect(link.loop.stop).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
      expect(telemetry.record).not.toHaveBeenCalled();
      expect(reconnection.schedule).not.toHaveBeenCalled();
    });

    it('goes on under the next channel, which only confirms the session', async () => {
      const page = dropped();
      await back(page);
      expect(page.link.parentSessionId).toBe('parent-2');
      expect(page.requestExtension).toHaveBeenCalledExactlyOnceWith('screen-1', 'parent-2');
      expect(page.session.open).not.toHaveBeenCalled();
      expect(page.link.ended).toBeUndefined();
      await vi.advanceTimersByTimeAsync(10 * IMAGE_CHECK_MS);
      expect(page.finish).not.toHaveBeenCalled();
    });

    it.each([
      ['a refusal', () => Promise.reject(new HttpErrorResponse({ status: 403 }))],
      ['a confirmation', () => Promise.resolve(10_000)],
    ])('ignores %s asked under the channel that was replaced', async (_case, answer) => {
      let late!: () => void;
      const page = setup();
      page.link.sessionId = 'screen-1';
      page.requestExtension.mockImplementationOnce(() =>
        new Promise<void>((resolve) => (late = resolve)).then(answer),
      );
      page.life.confirmed(page.link);
      await vi.advanceTimersByTimeAsync(EXTEND_MS);
      page.session.outlivesChannel.mockReturnValue(true);
      page.session.samePc.mockReturnValue(true);
      await back(page as Page);
      expect(page.requestExtension).toHaveBeenLastCalledWith('screen-1', 'parent-2');
      const { renew, limit } = page.link;

      late();
      await vi.advanceTimersByTimeAsync(0);
      expect(page.finish).not.toHaveBeenCalled();
      expect(page.telemetry.record).not.toHaveBeenCalled();
      expect(page.link.renew).toBe(renew);
      expect(page.link.limit).toBe(limit);
    });

    it.each([false, null])(
      'ends at once under the channel of another PC, or of one it does not know (%s)',
      async (same) => {
        const page = dropped();
        page.session.samePc.mockReturnValue(same);
        await back(page);
        expect(page.finish).toHaveBeenCalledExactlyOnceWith('connecting');
        expect(page.requestExtension).not.toHaveBeenCalled();
        // The monitors are of the other PC: none of the last one is asked for.
        expect(page.session.open).toHaveBeenCalledExactlyOnceWith(page.factory, 'parent-2', null);
        expect(page.telemetry.record).not.toHaveBeenCalled();
      },
    );

    it('takes the usual path when the image stops too', () => {
      const { state, session, finish, link } = dropped();
      session.outlivesChannel.mockReturnValue(false);
      vi.advanceTimersByTime(IMAGE_CHECK_MS);
      expect(finish).toHaveBeenCalledExactlyOnceWith('failed');
      expect(state.failure()).toBe('direct-lost');
      expect(link.parentSessionId).toBe('parent-1');
    });

    it('ends at once without the permission', () => {
      const { state, allowed } = dropped();
      allowed.set(false);
      TestBed.tick();
      expect(state.failure()).toBe('access-lost');
    });

    it('asks for no more time while the channel is away', async () => {
      const { life, link, parentSessionId, canOpen, session, requestExtension } = setup();
      link.sessionId = 'screen-1';
      session.outlivesChannel.mockReturnValue(true);
      life.confirmed(link);
      await vi.advanceTimersByTimeAsync(EXTEND_MS - 1);
      parentSessionId.set(null);
      canOpen.set(false);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(2);
      expect(requestExtension).not.toHaveBeenCalled();
    });

    it('drops what was opening behind it on the channel that went away', () => {
      const { state, life, link, session, parentSessionId, canOpen, finish } = setup();
      life.renew(link);
      session.outlivesChannel.mockReturnValue(true);
      parentSessionId.set(null);
      canOpen.set(false);
      TestBed.tick();
      expect(state.standby).toBeNull();
      expect(finish).not.toHaveBeenCalled();
    });

    it('opens another session behind before its process ends on the PC', async () => {
      const page = dropped();
      await back(page);
      await vi.advanceTimersByTimeAsync(PROCESS_LIMIT_MS - 2 * EXTEND_MS - 1000);
      expect(page.session.open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(EXTEND_MS + 1000);
      expect(page.session.open).toHaveBeenCalledOnce();
      expect(page.finish).not.toHaveBeenCalled();
    });
  });

  describe('renewal', () => {
    it('opens the same monitor behind the session in use, once', () => {
      const { life, link, session, factory } = setup();
      life.renew(link);
      life.renew(link);
      expect(session.open).toHaveBeenCalledExactlyOnceWith(factory, 'parent-1', 7, true);
    });

    it('waits for a touch in progress, up to the limit', () => {
      const { life, link, session, touching } = setup();
      touching.mockReturnValue(true);
      life.renew(link);
      vi.advanceTimersByTime(RENEW_TOUCH_WAIT_MS * RENEW_TOUCH_WAITS - 1);
      expect(session.open).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(session.open).toHaveBeenCalledOnce();
    });

    it('is tried again when the session behind fails and the one in use is alive', () => {
      const { state, life, link, session, telemetry } = setup();
      life.renew(link);
      life.fail(state.standby, 'channel-closed');
      expect(state.standby).toBeNull();
      expect(telemetry.record).not.toHaveBeenCalled();
      vi.advanceTimersByTime(RENEW_RETRY_MS);
      expect(session.open).toHaveBeenCalledTimes(2);
    });

    it('opens nothing while the page is hidden', () => {
      const { life, link, session, background } = setup();
      background.pauseIfHidden.mockReturnValue(true);
      life.renew(link);
      expect(session.open).not.toHaveBeenCalled();
    });
  });

  describe('a drop', () => {
    it.each(['locked', 'stopped'] as const)('of a %s PC is a notice, not a failure', (view) => {
      const { state, life, link, telemetry, finish } = setup();
      state.viewState.set(view);
      life.lost(link, 'channel-closed');
      expect(finish).toHaveBeenCalledExactlyOnceWith(view);
      expect(telemetry.record).not.toHaveBeenCalled();
    });

    it('is recorded once and replaced with the last frame kept', () => {
      const { life, link, reconnection, telemetry, finish } = setup();
      reconnection.schedule.mockReturnValue(true);
      life.lost(link, 'frame-timeout');
      life.lost(link, 'channel-closed');
      expect(telemetry.record).toHaveBeenCalledExactlyOnceWith({
        kind: 'command-failure',
        module: 'pc',
        code: 'screen.frame-timeout',
        transport: 'direct',
      });
      expect(finish).toHaveBeenCalledExactlyOnceWith('connecting', true);
    });

    it('while hidden is not a failure', () => {
      const { life, link, background, telemetry, finish } = setup();
      background.pauseIfHidden.mockReturnValue(true);
      life.lost(link, 'channel-closed');
      expect(telemetry.record).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
    });
  });

  describe('giving up', () => {
    it('ends the reconnect with the cause and goes on trying behind the button', () => {
      const { state, life, reconnection, clearView } = setup();
      state.link = null;
      state.reconnecting.set(true);
      life.giveUp('channel-closed');
      expect(reconnection.cancel).toHaveBeenCalledOnce();
      expect(state.failure()).toBe('channel-closed');
      expect(clearView).toHaveBeenCalledExactlyOnceWith('failed');
      expect(reconnection.planQuiet).toHaveBeenCalledOnce();
    });

    it('stops for good after a refusal', () => {
      const { state, life, reconnection } = setup();
      state.link = null;
      state.reconnecting.set(true);
      life.giveUp('forbidden');
      expect(reconnection.planQuiet).not.toHaveBeenCalled();
    });
  });

  describe('a tap refused by a session being replaced', () => {
    it('waits for the new session', async () => {
      const { state, life, link } = setup();
      state.standby = fakeLink();
      const renewed = life.renewedSince(link);
      state.link = state.standby;
      state.standby = null;
      await vi.advanceTimersByTimeAsync(50);
      await expect(renewed).resolves.toBe(true);
    });

    it('is given up after the limit, and at once with no renewal in progress', async () => {
      const { state, life, link } = setup();
      await expect(life.renewedSince(link)).resolves.toBe(false);
      state.standby = fakeLink();
      const renewed = life.renewedSince(link);
      await vi.advanceTimersByTimeAsync(TAP_RESEND_LIMIT_MS);
      await expect(renewed).resolves.toBe(false);
    });
  });
});
