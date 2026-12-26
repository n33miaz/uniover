import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { PcFilesWait } from './pc-files-wait';

describe('PcFilesWait', () => {
  const serverState = signal<'ok' | 'offline' | 'waking'>('ok');
  let gone: AbortController;

  const wait = (lost: boolean) => {
    const state = { over: false };
    void TestBed.inject(PcFilesWait)
      .for(1_000, gone.signal, lost)
      .then(() => (state.over = true));
    TestBed.tick();
    return state;
  };
  const server = async (next: 'ok' | 'offline' | 'waking') => {
    serverState.set(next);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    serverState.set('ok');
    gone = new AbortController();
    TestBed.configureTestingModule({
      providers: [{ provide: ConnectivityService, useValue: { serverState } }],
    });
  });
  afterEach(() => vi.useRealTimers());

  it.each([false, true])('ends when the time passes (lost: %s)', async (lost) => {
    const state = wait(lost);
    await vi.advanceTimersByTimeAsync(999);
    expect(state.over).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.over).toBe(true);
  });

  it('ends at once when the caller gives up, and leaves no timer behind', async () => {
    const state = wait(true);
    gone.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.over, vi.getTimerCount()]).toEqual([true, 0]);
  });

  it('does not start for a caller already gone', async () => {
    gone.abort();
    const state = wait(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.over).toBe(true);
  });

  it.each(['offline', 'waking'] as const)(
    'ends when the connection returns after being %s',
    async (away) => {
      const state = wait(true);
      await server(away);
      expect(state.over).toBe(false);
      await server('ok');
      expect([state.over, vi.getTimerCount()]).toEqual([true, 0]);
    },
  );

  it('ends on the return of a connection that was already down', async () => {
    serverState.set('offline');
    const state = wait(true);
    await server('ok');
    expect(state.over).toBe(true);
  });

  it('waits the whole time when the connection was not what failed', async () => {
    const state = wait(false);
    await server('offline');
    await server('ok');
    expect(state.over).toBe(false);
  });
});
