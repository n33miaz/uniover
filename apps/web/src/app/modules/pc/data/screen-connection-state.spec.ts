import {
  EXTEND_MS,
  EXTEND_RETRY_MS,
  EXTEND_TRIES,
  LOCKED_RETRY_DELAYS_MS,
  RECONNECT_DELAYS_MS,
  RENEW_MS,
  RENEW_TOUCH_WAIT_MS,
  RENEW_TOUCH_WAITS,
  SESSION_LIMIT_MS,
  ScreenConnectionState,
} from './screen-connection-state';

describe('ScreenConnectionState', () => {
  it('starts idle, with no session and nothing of a picture', () => {
    const state = new ScreenConnectionState();

    expect(state.phase()).toBe('idle');
    expect(state.viewState()).toBe('ok');
    expect(state.monitors()).toEqual([]);
    expect([state.monitorId(), state.layout(), state.painted(), state.cursor()]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect([state.hasFrame(), state.reconnecting(), state.autoResume()]).toEqual([
      false,
      false,
      false,
    ]);
    expect(state.failure()).toBeNull();
    expect([state.link, state.standby, state.retiring]).toEqual([null, null, null]);
  });

  it('keeps what one page changed away from another', () => {
    const changed = new ScreenConnectionState();
    changed.phase.set('live');
    changed.monitorId.set(3);

    const fresh = new ScreenConnectionState();

    expect(fresh.phase()).toBe('idle');
    expect(fresh.monitorId()).toBeNull();
  });
});

describe('screen session timings', () => {
  it('ask for more time, with every retry, before the session runs out', () => {
    expect(EXTEND_MS + EXTEND_TRIES * EXTEND_RETRY_MS).toBeLessThan(SESSION_LIMIT_MS);
  });

  it('renew a touched session before it runs out', () => {
    expect(RENEW_MS + RENEW_TOUCH_WAITS * RENEW_TOUCH_WAIT_MS).toBeLessThan(SESSION_LIMIT_MS);
  });

  it.each([
    ['of a locked PC', LOCKED_RETRY_DELAYS_MS],
    ['of a dropped session', RECONNECT_DELAYS_MS],
  ])('never shorten the wait between the attempts %s', (_, delays) => {
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
  });

  it('reconnect a dropped session at once the first time', () => {
    expect(RECONNECT_DELAYS_MS[0]).toBe(0);
  });
});
