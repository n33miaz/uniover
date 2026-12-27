import { InstallHintAnswers } from '../modules/preferences-api';
import { InstallHintAccountMemory } from './install-hint-account-memory';
import { INSTALL_HINT_SYNC_TIMEOUT_MS } from './install-hint-helpers';
import { readMemory, writeMemory } from './install-hint-memory';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.UTC(2026, 5, 1);
const DAY = 24 * 60 * 60 * 1000;
const current = () => true;
const nothing = () => undefined;

describe('InstallHintAccountMemory', () => {
  const getInstallHint = vi.fn<() => Promise<InstallHintAnswers>>();
  const saveInstallHint = vi.fn<(scopes: InstallHintAnswers) => Promise<InstallHintAnswers>>();
  let answers: InstallHintAccountMemory;

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    getInstallHint.mockReset().mockResolvedValue({});
    saveInstallHint.mockReset().mockResolvedValue({});
    answers = new InstallHintAccountMemory({ getInstallHint, saveInstallHint });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keeps an answer on the device and sends nothing before an account is confirmed', () => {
    answers.remember('tv', { never: true });

    expect(answers.account()).toBeNull();
    expect(answers.syncedFor()).toBeNull();
    expect(answers.recall('tv').never).toBe(true);
    expect(readMemory('tv', null).never).toBe(true);
    expect(saveInstallHint).not.toHaveBeenCalled();
  });

  it('reports the latest dismissal across every app', () => {
    expect(answers.lastDismissedAt()).toBeUndefined();

    answers.remember('tv', { dismissedAt: NOW - DAY });
    answers.remember('treino', { dismissedAt: NOW });
    answers.remember('root', { dismissedAt: NOW - 2 * DAY });

    expect(answers.lastDismissedAt()).toBe(NOW);
  });

  it('merges both sides and sends only what the account does not know, never "installed"', async () => {
    writeMemory('tv', { never: true, installed: true }, null);
    getInstallHint.mockResolvedValue({ treino: { dismissedAt: NOW } });

    await answers.syncAccount(ACCOUNT, current, nothing);

    expect(answers.account()).toBe(ACCOUNT);
    expect(answers.syncedFor()).toBe(ACCOUNT);
    expect(readMemory('treino', ACCOUNT).dismissedAt).toBe(NOW);
    expect(readMemory('tv', ACCOUNT)).toMatchObject({ never: true, installed: true });
    expect(saveInstallHint).toHaveBeenCalledTimes(1);
    expect(saveInstallHint.mock.calls[0][0]).toEqual({
      tv: { dismissedAt: undefined, never: true },
    });
  });

  it('runs the hook on the account memory, before the remote answer is merged', async () => {
    writeMemory('root', { installed: true }, null);
    getInstallHint.mockResolvedValue({ root: { never: true } });
    const seen: unknown[] = [];

    await answers.syncAccount(ACCOUNT, current, () =>
      seen.push([
        answers.account(),
        answers.recall('root').installed,
        answers.recall('root').never,
      ]),
    );

    expect(seen).toEqual([[ACCOUNT, true, undefined]]);
    expect(answers.recall('root').never).toBe(true);
  });

  it('confirms the account without a remote answer in time, and asks again on the next call', async () => {
    vi.useFakeTimers();
    getInstallHint.mockReturnValueOnce(new Promise(() => undefined));
    const confirmed = vi.fn();

    const waiting = answers.syncAccount(ACCOUNT, current, confirmed);
    await vi.advanceTimersByTimeAsync(INSTALL_HINT_SYNC_TIMEOUT_MS);
    await waiting;
    expect(answers.syncedFor()).toBe(ACCOUNT);
    expect(confirmed).toHaveBeenCalledTimes(1);

    await answers.syncAccount(ACCOUNT, current, confirmed);
    await answers.syncAccount(ACCOUNT, current, confirmed);
    expect(getInstallHint).toHaveBeenCalledTimes(2);
  });

  it('drops the answer of a session that is no longer current', async () => {
    getInstallHint.mockResolvedValue({ root: { never: true } });
    const confirmed = vi.fn();

    await answers.syncAccount(ACCOUNT, () => false, confirmed);

    expect(confirmed).not.toHaveBeenCalled();
    expect(answers.account()).toBeNull();
    expect(answers.syncedFor()).toBeNull();
    expect(answers.recall('root').never).toBeUndefined();
  });

  it('holds an answer given while accounts change and stores it only for the new one', async () => {
    await answers.syncAccount(ACCOUNT, current, nothing);
    let respond!: (remote: InstallHintAnswers) => void;
    getInstallHint.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));

    const switching = answers.syncAccount(OTHER, current, nothing);
    answers.remember('tv', { never: true });
    expect(readMemory('tv', null)).toEqual({});
    expect(saveInstallHint).not.toHaveBeenCalled();

    respond({});
    await switching;
    expect(readMemory('tv', OTHER).never).toBe(true);
    expect(readMemory('tv', ACCOUNT)).toEqual({});
    expect(saveInstallHint).toHaveBeenCalledTimes(1);
  });
});
