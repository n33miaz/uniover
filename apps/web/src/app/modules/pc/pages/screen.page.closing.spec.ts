import { signal } from '@angular/core';
import {
  ScreenConnectionState,
  type ScreenLink,
  type ScreenPhase,
} from '../data/screen-connection-state';
import { ScreenPageClosing } from './screen.page.closing';

/** A closing over fake parts that records, in order, what it asked of them. */
function setup(options: { linked?: boolean; phase?: ScreenPhase } = {}) {
  const calls: string[] = [];
  const record = (name: string) => vi.fn(() => void calls.push(name));
  const state = new ScreenConnectionState();
  const link = {} as ScreenLink;
  if (options.linked ?? true) state.link = link;
  state.phase.set(options.phase ?? 'live');
  state.monitorId.set(2);
  const notice = signal<string | null>('touch refused');
  const session = {
    forgetImage: record('session.forgetImage'),
    close: vi.fn<(link: ScreenLink) => void>(() => {
      calls.push('session.close');
      state.link = null;
    }),
  };
  const lockedRetry = {
    cancel: record('lockedRetry.cancel'),
    start: vi.fn<(monitorId: number | null) => void>(() => void calls.push('lockedRetry.start')),
  };
  const closing = new ScreenPageClosing({
    state,
    session,
    lockedRetry,
    reconnection: { cancel: record('reconnection.cancel') },
    linkLife: { stopTrying: record('linkLife.stopTrying') },
    screenInput: {
      settleTouch: record('settleTouch'),
      resetZoom: record('resetZoom'),
      notice,
    },
    picture: {
      clear: vi.fn(() => {
        calls.push('picture.clear');
        state.monitorId.set(null);
      }),
    },
  });
  return { calls, state, link, notice, session, lockedRetry, closing };
}

const CLEARED = ['settleTouch', 'resetZoom', 'picture.clear'];

describe('ScreenPageClosing', () => {
  it('takes the image, the zoom, the touch and its notice off the screen', () => {
    const { calls, state, notice, closing } = setup();
    closing.clearView('failed');
    expect(calls).toEqual(CLEARED);
    expect(notice()).toBeNull();
    expect(state.phase()).toBe('failed');
  });

  it.each<[ScreenPhase, string[]]>([
    [
      'idle',
      ['lockedRetry.cancel', 'reconnection.cancel', 'linkLife.stopTrying', 'session.forgetImage'],
    ],
    [
      'stopped',
      ['lockedRetry.cancel', 'reconnection.cancel', 'linkLife.stopTrying', 'session.forgetImage'],
    ],
    ['failed', ['lockedRetry.cancel', 'reconnection.cancel', 'linkLife.stopTrying']],
    ['paused', ['lockedRetry.cancel', 'linkLife.stopTrying']],
    ['connecting', ['linkLife.stopTrying']],
  ])('moving to %s, ends only the attempts that phase has no use for', (next, ended) => {
    const { calls, state, link, session, closing } = setup();
    closing.finish(next);
    expect(calls).toEqual([...ended, 'session.close', ...CLEARED]);
    expect(session.close).toHaveBeenCalledExactlyOnceWith(link);
    expect(state.phase()).toBe(next);
  });

  it('retries a locked PC with the monitor that was on show before the screen was cleared', () => {
    const { calls, state, lockedRetry, closing } = setup();
    closing.finish('locked');
    expect(calls).toEqual([
      'reconnection.cancel',
      'linkLife.stopTrying',
      'session.close',
      ...CLEARED,
      'lockedRetry.start',
    ]);
    expect(state.monitorId()).toBeNull();
    expect(lockedRetry.start).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('keeps the last image for the session that replaces the closed one', () => {
    const { calls, state, notice, closing } = setup();
    closing.finish('connecting', true);
    expect(calls).toEqual(['linkLife.stopTrying', 'session.close']);
    expect(state.phase()).toBe('connecting');
    expect(state.monitorId()).toBe(2);
    expect(notice()).toBe('touch refused');
  });

  it.each<[ScreenPhase, ScreenPhase, ScreenPhase, boolean]>([
    ['paused', 'idle', 'idle', true],
    ['failed', 'idle', 'failed', false],
    ['paused', 'stopped', 'paused', false],
  ])('with no session, from %s to %s ends in %s', (phase, next, final, cleared) => {
    const { calls, state, session, closing } = setup({ linked: false, phase });
    closing.finish(next);
    expect(session.close).not.toHaveBeenCalled();
    expect(calls.includes('picture.clear')).toBe(cleared);
    expect(state.phase()).toBe(final);
  });
});
