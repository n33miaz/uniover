import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScreenConnectionState, type ScreenLink } from '../data/screen-connection-state';
import { ScreenPageBackground } from './screen-page-background';

/** A page on show with a live session on monitor 7, the channel up and every source writable. */
function setup() {
  const state = new ScreenConnectionState();
  const loop = { start: vi.fn(), stop: vi.fn() };
  const openSession = () => {
    state.link = { loop } as unknown as ScreenLink;
    state.phase.set('live');
  };
  openSession();
  state.monitorId.set(7);
  const view = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', defaultView: view });
  const sources = {
    doc: doc as unknown as Document,
    state,
    canOpen: signal(true),
    graceMs: signal(1_000),
    lockedRetry: { cancel: vi.fn(), resume: vi.fn() },
    cancelReconnect: vi.fn(() => state.reconnecting.set(false)),
    close: vi.fn<(next: 'idle' | 'paused', keepView?: boolean) => void>((next) => {
      state.link = null;
      state.phase.set(next);
    }),
    reopen: vi.fn<(monitorId: number | null) => void>(),
    reconnect: vi.fn(() => false),
  };
  const background = TestBed.runInInjectionContext(() => {
    const created = new ScreenPageBackground(sources);
    created.watch();
    return created;
  });
  TestBed.tick();
  const turn = (visibility: DocumentVisibilityState) => {
    doc.visibilityState = visibility;
    doc.dispatchEvent(new Event('visibilitychange'));
    TestBed.tick();
  };
  return {
    ...sources,
    background,
    loop,
    openSession,
    hide: () => turn('hidden'),
    show: () => turn('visible'),
    emit: (type: 'pagehide' | 'pageshow') => view.dispatchEvent(new Event(type)),
  };
}

describe('ScreenPageBackground', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('hidden', () => {
    it('pauses the frames and closes the session, with the last frame kept, only after the grace time', () => {
      const { background, loop, lockedRetry, close, hide } = setup();
      hide();
      expect(background.visible()).toBe(false);
      expect(loop.stop).toHaveBeenCalledOnce();
      expect(lockedRetry.cancel).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(999);
      expect(close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(close).toHaveBeenCalledExactlyOnceWith('paused', true);
    });

    it('closes at once with no grace time', () => {
      const { graceMs, close, hide } = setup();
      graceMs.set(0);
      hide();
      expect(close).toHaveBeenCalledExactlyOnceWith('paused', true);
    });

    it('counts the grace time from the last time it was hidden', () => {
      const { close, hide, show } = setup();
      hide();
      vi.advanceTimersByTime(900);
      show();
      hide();
      vi.advanceTimersByTime(900);
      expect(close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(100);
      expect(close).toHaveBeenCalledOnce();
    });

    it('takes a reconnect under way to the paused state, to open again on return', () => {
      const { state, cancelReconnect, close, reopen, hide, show } = setup();
      state.link = null;
      state.phase.set('connecting');
      state.reconnecting.set(true);
      hide();
      expect(cancelReconnect).toHaveBeenCalledOnce();
      expect(state.phase()).toBe('paused');
      expect(close).not.toHaveBeenCalled();
      show();
      expect(reopen).toHaveBeenCalledExactlyOnceWith(7);
    });

    it('with nothing open, stays as it is and opens nothing on return', () => {
      const { state, reopen, hide, show } = setup();
      state.link = null;
      state.phase.set('failed');
      hide();
      show();
      expect(state.phase()).toBe('failed');
      expect(reopen).not.toHaveBeenCalled();
    });
  });

  describe('back on show', () => {
    it('within the grace time asks for frames again in the same session', () => {
      const { background, loop, close, reopen, hide, show } = setup();
      hide();
      show();
      expect(background.visible()).toBe(true);
      expect(loop.start).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1_000);
      expect(close).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();
    });

    it.each<[string, (state: ScreenConnectionState) => void]>([
      ['is not live yet', (state) => state.phase.set('connecting')],
      ['was ended by the PC', (state) => (state.link!.ended = true)],
    ])('asks for no frame in a session that %s', (_name, change) => {
      const { state, loop, hide, show } = setup();
      change(state);
      hide();
      show();
      expect(loop.start).not.toHaveBeenCalled();
    });

    it('opens the same monitor once after the session was closed', () => {
      const { openSession, reopen, hide, show } = setup();
      hide();
      vi.advanceTimersByTime(1_000);
      expect(reopen).not.toHaveBeenCalled();
      show();
      expect(reopen).toHaveBeenCalledExactlyOnceWith(7);
      openSession();
      hide();
      show();
      expect(reopen).toHaveBeenCalledOnce();
    });

    it('waits for the direct channel before it opens', () => {
      const { canOpen, reopen, hide, show } = setup();
      hide();
      vi.advanceTimersByTime(1_000);
      canOpen.set(false);
      show();
      expect(reopen).not.toHaveBeenCalled();
      canOpen.set(true);
      TestBed.tick();
      expect(reopen).toHaveBeenCalledExactlyOnceWith(7);
    });

    it('hands over to the reconnect when the direct channel is still away', () => {
      const { state, canOpen, reconnect, reopen, hide, show } = setup();
      reconnect.mockReturnValue(true);
      hide();
      vi.advanceTimersByTime(1_000);
      canOpen.set(false);
      show();
      expect(reconnect).toHaveBeenCalledOnce();
      expect(state.phase()).toBe('connecting');
      // From here on the reconnect opens the session: the return does not open a second one.
      canOpen.set(true);
      TestBed.tick();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('never closes the session that replaced one dropped while hidden', () => {
      const { state, openSession, close, hide, show } = setup();
      hide();
      state.link = null;
      state.phase.set('connecting');
      state.reconnecting.set(true);
      vi.advanceTimersByTime(300);
      show();
      openSession();
      vi.advanceTimersByTime(1_000);
      expect(close).not.toHaveBeenCalled();
      expect(state.phase()).toBe('live');
    });

    it('does not open while hidden when the direct channel comes back', () => {
      const { canOpen, reopen, hide } = setup();
      hide();
      vi.advanceTimersByTime(1_000);
      canOpen.set(false);
      TestBed.tick();
      canOpen.set(true);
      TestBed.tick();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('does not open once the screen was stopped', () => {
      const { background, canOpen, reopen, hide, show } = setup();
      hide();
      vi.advanceTimersByTime(1_000);
      canOpen.set(false);
      show();
      background.forgetResume();
      canOpen.set(true);
      TestBed.tick();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('checks a locked PC again', () => {
      const { state, lockedRetry, hide, show } = setup();
      state.link = null;
      state.phase.set('locked');
      hide();
      expect(lockedRetry.resume).not.toHaveBeenCalled();
      show();
      expect(lockedRetry.resume).toHaveBeenCalledOnce();
    });
  });

  describe('a session that ended or is due for a change', () => {
    it('is left to the page while it is on show', () => {
      const { background, close } = setup();
      expect(background.pauseIfHidden()).toBe(false);
      expect(close).not.toHaveBeenCalled();
    });

    it('closes without waiting for the grace time while hidden, only once', () => {
      const { background, close, reopen, hide, show } = setup();
      hide();
      expect(background.pauseIfHidden()).toBe(true);
      expect(close).toHaveBeenCalledExactlyOnceWith('paused', true);
      vi.advanceTimersByTime(1_000);
      expect(close).toHaveBeenCalledOnce();
      show();
      expect(reopen).toHaveBeenCalledExactlyOnceWith(7);
    });
  });

  describe('going away', () => {
    it('closes the session and marks the page as leaving until it is restored', () => {
      const { background, lockedRetry, cancelReconnect, close, reopen, emit, show } = setup();
      emit('pagehide');
      expect(background.leaving()).toBe(true);
      expect(lockedRetry.cancel).toHaveBeenCalledOnce();
      expect(cancelReconnect).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledExactlyOnceWith('idle');
      emit('pageshow');
      expect(background.leaving()).toBe(false);
      show();
      expect(reopen).not.toHaveBeenCalled();
    });

    it('drops the pending grace time and stops following the page when destroyed', () => {
      const { background, loop, close, hide, show, emit } = setup();
      hide();
      background.destroy();
      expect(close).toHaveBeenCalledExactlyOnceWith('idle');
      vi.advanceTimersByTime(1_000);
      show();
      emit('pagehide');
      expect(close).toHaveBeenCalledOnce();
      expect(loop.start).not.toHaveBeenCalled();
      expect(background.visible()).toBe(false);
      expect(background.leaving()).toBe(false);
    });
  });
});
