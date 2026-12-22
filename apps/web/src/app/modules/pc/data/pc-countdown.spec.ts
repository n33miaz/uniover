import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountScope } from '../../../core/session/account-scope';
import { PcCountdownState } from './pc-countdown';

describe('PcCountdownState', () => {
  const account = signal<string | null>('account-a');
  let state: PcCountdownState;

  const countdown = (countdownId: string, ms = 60_000) => ({
    account: account(),
    pc: null,
    kind: 'SHUTDOWN' as const,
    countdownId,
    seenOutcome: null,
    expiresAt: Date.now() + ms,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    account.set('account-a');
    TestBed.configureTestingModule({
      providers: [{ provide: AccountScope, useValue: { id: account } }],
    });
    state = TestBed.inject(PcCountdownState);
  });

  afterEach(() => vi.useRealTimers());

  it('shows no countdown to another account and the same one again on switching back', () => {
    state.begin(countdown('a'));
    account.set('account-b');
    expect(state.current()).toBeNull();
    account.set(null);
    expect(state.current()).toBeNull();

    account.set('account-a');
    expect(state.current()?.countdownId).toBe('a');
    state.end(state.current()!);
    expect(state.current()).toBeNull();
  });

  it('keeps the countdown of one account while another account starts its own', () => {
    state.begin(countdown('a'));
    account.set('account-b');
    state.begin(countdown('b'));
    expect(state.current()?.countdownId).toBe('b');

    account.set('account-a');
    expect(state.current()?.countdownId).toBe('a');
  });

  it('a late end of an older countdown keeps the newer one', () => {
    const older = state.begin(countdown('a'));
    state.begin(countdown('b'));
    state.end(older);
    expect(state.current()?.countdownId).toBe('b');
  });

  it('the expiry of an older countdown keeps the newer one', () => {
    state.begin(countdown('a', 1_000));
    state.begin(countdown('b', 60_000));
    vi.advanceTimersByTime(1_500);
    expect(state.current()?.countdownId).toBe('b');
  });

  it('expires each countdown at its own time, in every account', () => {
    state.begin(countdown('a', 1_000));
    account.set('account-b');
    state.begin(countdown('b', 5_000));
    vi.advanceTimersByTime(1_500);
    expect(state.current()?.countdownId).toBe('b');
    account.set('account-a');
    expect(state.current()).toBeNull();
    account.set('account-b');
    vi.advanceTimersByTime(4_000);
    expect(state.current()).toBeNull();
  });

  it('a countdown that already expired is never held', () => {
    state.begin(countdown('a', 0));
    expect(state.current()).toBeNull();
  });
});
