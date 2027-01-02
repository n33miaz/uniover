import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { PermissionAsk, PermissionPending, TvPermissionService } from './tv-permission.service';
import { TvPromptLease } from './tv-prompt-lease';
import { TvWaitingRequests, WAITING_GAP_MS } from './tv-waiting-requests';
import { TvWaitingWatch } from './tv-waiting-watch';

describe('TvWaitingWatch', () => {
  const account = signal<string | null>('ana');
  const permissions = signal<string[]>(['module:tv', 'tv:control']);
  const current = signal<PermissionPending | null>(null);
  const following = signal(false);
  const accepted = signal<string | null>(null);
  const lost = signal(false);
  const needed = vi.fn<() => Promise<boolean>>();
  const ask = vi.fn<(tvId: string) => Promise<PermissionAsk>>();
  const release = vi.fn();
  const hold = vi.fn();
  let visibility: DocumentVisibilityState;
  let requests: TvWaitingRequests;
  let watch: TvWaitingWatch;

  const clear = () =>
    ['ana', 'bia'].forEach((id) => localStorage.removeItem(`uniover.tv.waiting.${id}`));
  const pass = async (ms: number) => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  const show = (state: DocumentVisibilityState) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    clear();
    account.set('ana');
    permissions.set(['module:tv', 'tv:control']);
    current.set(null);
    following.set(false);
    accepted.set(null);
    lost.set(false);
    needed.mockReset().mockResolvedValue(true);
    ask.mockReset().mockResolvedValue('standby');
    release.mockReset();
    hold.mockReset().mockResolvedValue({ lost, release });
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SessionState,
          useValue: {
            accountId: account,
            isAuthenticated: () => account() !== null,
            user: () => ({ role: 'guest', permissions: permissions() }),
          },
        },
        {
          provide: TvPermissionService,
          useValue: { current, following, accepted, ask, acceptReader: () => needed },
        },
        { provide: TvPromptLease, useValue: { hold } },
      ],
    });
    requests = TestBed.inject(TvWaitingRequests);
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    watch = TestBed.inject(TvWaitingWatch);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clear();
  });
  const start = () => watch.start(TestBed.inject(Injector));

  it('tries at once on opening and then every 30 seconds, until the TV turns on', async () => {
    start();
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(1);
    await pass(30_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
    ask.mockResolvedValue('asked');
    await pass(30_000);
    expect(watch.delivered()).toMatchObject({ tvId: 'tv-1', name: 'Sala' });
    expect(requests.all()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(2);
    await pass(300_000);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('stays quiet in the background and tries on coming back', async () => {
    visibility = 'hidden';
    start();
    await pass(120_000);
    expect(ask).not.toHaveBeenCalled();
    show('visible');
    await pass(0);
    expect(ask).toHaveBeenCalledOnce();
  });

  it.each(['unreachable', 'standby', 'noscreen', 'offline'] as const)(
    'tries again soon after %s: the TV got nothing',
    async (outcome) => {
      ask.mockResolvedValue(outcome);
      await watch.turn();
      expect(requests.take('tv-1')).toBe(true);
    },
  );

  it.each(['noanswer', 'failed', 'elsewhere', 'unsupported'] as const)(
    'waits longer after %s: the question may be on the TV',
    async (outcome) => {
      ask.mockResolvedValue(outcome);
      await watch.turn();
      await watch.turn();
      expect(ask).toHaveBeenCalledOnce();
      vi.setSystemTime(Date.now() + WAITING_GAP_MS);
      await watch.turn();
      expect(ask).toHaveBeenCalledTimes(2);
    },
  );

  it('forgets a TV that is not of the account any more', async () => {
    ask.mockResolvedValue('gone');
    await watch.turn();
    expect(requests.all()).toEqual([]);
    expect(watch.delivered()).toBeNull();
  });

  it('asks nothing on a TV that accepted already', async () => {
    needed.mockResolvedValue(false);
    await watch.turn();
    expect(ask).not.toHaveBeenCalled();
    expect(requests.all()).toEqual([]);
    expect(accepted()).toBe('tv-1');
  });

  it('one question at a time: the second TV waits for the sheet of the first', async () => {
    requests.keep({ tvId: 'tv-2', name: 'Quarto' });
    ask.mockResolvedValue('asked');
    await watch.turn();
    await watch.turn();
    expect(ask.mock.calls).toEqual([['tv-1']]);
    watch.delivered.set(null);
    await watch.turn();
    expect(ask.mock.calls).toEqual([['tv-1'], ['tv-2']]);
  });

  it('asks nothing while the person asks, or reads the sheet of another TV', async () => {
    following.set(true);
    await watch.turn();
    following.set(false);
    current.set({ tvId: 'tv-2', name: 'Quarto' });
    await watch.turn();
    expect(ask).not.toHaveBeenCalled();
    current.set({ tvId: 'tv-1', name: 'Sala' });
    await watch.turn();
    expect(ask).toHaveBeenCalledOnce();
  });

  it('goes on waiting when the screen goes to the background during the request', async () => {
    ask.mockImplementation(async () => {
      lost.set(true);
      return 'asked';
    });
    await watch.turn();
    expect(watch.delivered()).toBeNull();
    expect(requests.all()).toHaveLength(1);
  });

  it('a change of account during the request touches nothing of the new one', async () => {
    ask.mockImplementation(async () => {
      account.set('bia');
      requests.keep({ tvId: 'tv-1', name: 'Sala da Bia' });
      return 'asked';
    });
    await watch.turn();
    expect(release).toHaveBeenCalledOnce();
    expect(watch.delivered()).toBeNull();
    expect(requests.all()).toMatchObject([{ name: 'Sala da Bia' }]);
  });

  it('leaves the requests of the phone, and the accounts that only watch, alone', async () => {
    requests.end('tv-1');
    requests.keep({ tvId: 'tv-3', nativeId: 'n3', name: 'Cozinha' });
    await watch.turn();
    requests.keep({ tvId: 'tv-1', name: 'Sala' });
    permissions.set(['module:tv']);
    start();
    await pass(60_000);
    expect(ask).not.toHaveBeenCalled();
  });
});
