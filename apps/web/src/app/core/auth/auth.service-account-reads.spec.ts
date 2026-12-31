import type { SessionState, SessionStatus, AccountRole } from '../session/session-state';
import type { AuthApi, MeResponse } from './auth-api';
import type { AuthConfig } from './auth-config';
import { AccountReads, type UserRefreshTrigger } from './auth.service-account-reads';

const MAX_AGE = 30_000;
const MIN_GAP = 5_000;
const INIT_TIMEOUT = 3_000;

const ME = { id: 'account-1', email: 'person@example.com', displayName: 'Person' } as MeResponse;

interface Pending {
  resolve(me?: MeResponse): void;
  reject(): void;
}

function setup() {
  const state = {
    status: 'authenticated' as SessionStatus,
    role: 'guest' as AccountRole,
    user: null as MeResponse | null,
    epoch: 0,
  };
  // `setUser` answers whether the account really changed; each test decides that answer.
  const setUser = vi.fn<(me: MeResponse) => boolean>(() => false);
  const session = {
    status: () => state.status,
    role: () => state.role,
    user: () => state.user,
    setUser,
  } as unknown as SessionState;

  const reads: Pending[] = [];
  const pending = () =>
    new Promise<MeResponse>((resolve, reject) => {
      reads.push({
        resolve: (me = ME) => resolve(me),
        reject: () => reject(new Error('unreachable')),
      });
    });
  const me = vi.fn<(token: string) => Promise<MeResponse>>(pending);
  const readAuthorized = vi.fn<() => Promise<MeResponse>>(pending);

  const account = new AccountReads(
    session,
    { me } as unknown as AuthApi,
    { userMaxAgeMs: MAX_AGE, userMinGapMs: MIN_GAP, initTimeoutMs: INIT_TIMEOUT } as AuthConfig,
    readAuthorized,
    () => state.epoch,
  );

  /** Runs one complete read through `trigger`; `changed` is what the session reports for it. */
  async function complete(trigger: UserRefreshTrigger, changed = false): Promise<void> {
    setUser.mockReturnValueOnce(changed);
    const read = account.refresh(trigger);
    reads.at(-1)!.resolve();
    await read;
  }

  /** Whether `trigger` starts a new read now; a read that does start is answered as unchanged. */
  async function startsRead(trigger: UserRefreshTrigger): Promise<boolean> {
    const before = reads.length;
    const read = account.refresh(trigger);
    const started = reads.length > before;
    if (started) reads.at(-1)!.resolve();
    await read;
    return started;
  }

  return { account, state, setUser, me, readAuthorized, reads, complete, startsRead };
}

describe('AccountReads', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  describe('single flight', () => {
    it('shares the read in flight with every trigger', async () => {
      const { account, readAuthorized, me, reads, setUser } = setup();

      const first = account.refresh('foreground');
      const others = [
        account.refresh('foreground'),
        account.refresh('forbidden'),
        account.refresh('renewal', 'new-token'),
      ];

      for (const other of others) expect(other).toBe(first);
      expect(readAuthorized).toHaveBeenCalledTimes(1);
      expect(me).not.toHaveBeenCalled();

      reads[0].resolve();
      await first;
      expect(setUser).toHaveBeenCalledExactlyOnceWith(ME);
    });

    it('starts a new read once the previous one has settled', async () => {
      const { complete, readAuthorized } = setup();

      await complete('renewal');
      await complete('renewal');

      expect(readAuthorized).toHaveBeenCalledTimes(2);
    });

    it('makes a refresh join the first read of a new token', async () => {
      const { account, me, readAuthorized, reads } = setup();

      const first = account.load('login-token');

      expect(account.refresh('renewal')).toBe(first);
      expect(me).toHaveBeenCalledExactlyOnceWith('login-token');
      expect(readAuthorized).not.toHaveBeenCalled();

      reads[0].resolve();
      await first;
    });

    it('keeps the newer read shared when the replaced one settles', async () => {
      const { account, reads } = setup();

      const older = account.refresh('renewal');
      const newer = account.load('login-token');
      reads[0].resolve();
      await older;

      expect(account.refresh('renewal')).toBe(newer);
      expect(reads).toHaveLength(2);

      reads[1].resolve();
      await newer;
    });
  });

  describe('which token reads', () => {
    it('uses the freshly issued token when one is given', async () => {
      const { account, me, readAuthorized, reads } = setup();

      const read = account.refresh('renewal', 'new-token');
      reads[0].resolve();
      await read;

      expect(me).toHaveBeenCalledExactlyOnceWith('new-token');
      expect(readAuthorized).not.toHaveBeenCalled();
    });
  });

  describe('who may read', () => {
    it.each<SessionStatus>(['unknown', 'anonymous', 'pending'])(
      'does not read while the session is %s',
      async (status) => {
        const { state, startsRead } = setup();
        state.status = status;

        expect(await startsRead('renewal')).toBe(false);
      },
    );

    it('never re-reads on a 403 for the owner, but does for the other triggers', async () => {
      const { state, startsRead } = setup();
      state.role = 'owner';

      expect(await startsRead('forbidden')).toBe(false);
      expect(await startsRead('renewal')).toBe(true);
    });
  });

  describe('minimum age per trigger', () => {
    it('reads on renewal however recent the last read is', async () => {
      const { complete, startsRead } = setup();
      await complete('renewal');

      expect(await startsRead('renewal')).toBe(true);
    });

    it.each<[UserRefreshTrigger, number]>([
      ['foreground', MAX_AGE],
      ['forbidden', MIN_GAP],
    ])('holds %s back until the last read is %i ms old', async (trigger, gap) => {
      const { complete, startsRead } = setup();
      await complete('renewal');

      await advance(gap - 1);
      expect(await startsRead(trigger)).toBe(false);

      await advance(1);
      expect(await startsRead(trigger)).toBe(true);
    });

    it('counts the age from the start of the read, not from its answer', async () => {
      const { account, reads, startsRead } = setup();
      const slow = account.refresh('renewal');
      await advance(MAX_AGE);
      reads[0].resolve();
      await slow;

      expect(await startsRead('foreground')).toBe(true);
    });
  });

  describe('403 backoff', () => {
    it('waits the full age after a 403 read that brought no change', async () => {
      const { complete, startsRead } = setup();
      await complete('forbidden');

      await advance(MAX_AGE - 1);
      expect(await startsRead('forbidden')).toBe(false);

      await advance(1);
      expect(await startsRead('forbidden')).toBe(true);
    });

    it('keeps the short gap after a 403 read that brought a change', async () => {
      const { complete, startsRead } = setup();
      await complete('forbidden', true);

      await advance(MIN_GAP);

      expect(await startsRead('forbidden')).toBe(true);
    });

    it.each<UserRefreshTrigger>(['renewal', 'foreground'])(
      'returns to the short gap when a %s read brings a change',
      async (trigger) => {
        const { complete, startsRead } = setup();
        await complete('forbidden');
        await advance(MAX_AGE);

        await complete(trigger, true);
        await advance(MIN_GAP);

        expect(await startsRead('forbidden')).toBe(true);
      },
    );

    it('is not lengthened by an unchanged read from another trigger', async () => {
      const { complete, startsRead } = setup();
      await complete('renewal');

      await advance(MIN_GAP);

      expect(await startsRead('forbidden')).toBe(true);
    });

    it('is not shortened by an unchanged read from another trigger', async () => {
      const { complete, startsRead } = setup();
      await complete('forbidden');
      await complete('renewal');

      await advance(MIN_GAP);

      expect(await startsRead('forbidden')).toBe(false);
    });

    it('also backs off when the 403 read fails', async () => {
      const { account, reads, startsRead } = setup();
      const read = account.refresh('forbidden');
      reads[0].reject();
      await read;

      await advance(MAX_AGE - 1);
      expect(await startsRead('forbidden')).toBe(false);

      await advance(1);
      expect(await startsRead('forbidden')).toBe(true);
    });
  });

  describe('session ended mid-flight', () => {
    it('discards the answer of the previous session', async () => {
      const { account, state, reads, setUser } = setup();
      const read = account.refresh('renewal');

      state.epoch++;
      reads[0].resolve();
      await read;

      expect(setUser).not.toHaveBeenCalled();
    });

    it('discards the first read of a token too', async () => {
      const { account, state, reads, setUser } = setup();
      const read = account.load('login-token');

      state.epoch++;
      reads[0].resolve();
      await read;

      expect(setUser).not.toHaveBeenCalled();
    });

    it('does not let a discarded 403 answer lengthen the gap', async () => {
      const { account, state, reads, startsRead } = setup();
      const read = account.refresh('forbidden');
      state.epoch++;
      reads[0].resolve();
      await read;

      await advance(MIN_GAP);

      expect(await startsRead('forbidden')).toBe(true);
    });

    it('frees the next read after discarding', async () => {
      const { account, state, reads, startsRead } = setup();
      const read = account.refresh('renewal');
      state.epoch++;
      reads[0].resolve();
      await read;

      expect(await startsRead('renewal')).toBe(true);
    });
  });

  describe('failure', () => {
    it('resolves, leaves the session alone and allows a retry', async () => {
      const { account, reads, setUser, startsRead } = setup();
      const read = account.refresh('renewal');

      reads[0].reject();
      await expect(read).resolves.toBeUndefined();

      expect(setUser).not.toHaveBeenCalled();
      expect(await startsRead('renewal')).toBe(true);
    });

    it('counts the failed attempt toward the minimum age', async () => {
      const { account, reads, startsRead } = setup();
      const read = account.refresh('renewal');
      reads[0].reject();
      await read;

      await advance(MAX_AGE - 1);
      expect(await startsRead('foreground')).toBe(false);

      await advance(1);
      expect(await startsRead('foreground')).toBe(true);
    });

    it('clears a failed first read of a token', async () => {
      const { account, reads, setUser, startsRead } = setup();
      const read = account.load('login-token');

      reads[0].reject();
      await expect(read).resolves.toBeUndefined();

      expect(setUser).not.toHaveBeenCalled();
      expect(await startsRead('renewal')).toBe(true);
    });
  });

  describe('ensure', () => {
    it('reads nothing when the user is already loaded', async () => {
      const { account, state, reads } = setup();
      state.user = ME;

      await account.ensure();

      expect(reads).toHaveLength(0);
    });

    it('gives up waiting at half the start timeout and leaves the read in flight', async () => {
      const { account, reads, setUser } = setup();
      const settled = vi.fn();
      void account.ensure().then(settled);

      await advance(INIT_TIMEOUT / 2 - 1);
      expect(settled).not.toHaveBeenCalled();

      await advance(1);
      expect(settled).toHaveBeenCalled();

      const inFlight = account.refresh('renewal');
      expect(reads).toHaveLength(1);
      reads[0].resolve();
      await inFlight;
      expect(setUser).toHaveBeenCalledExactlyOnceWith(ME);
    });
  });
});
