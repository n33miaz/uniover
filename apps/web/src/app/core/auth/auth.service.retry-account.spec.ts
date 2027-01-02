import 'fake-indexeddb/auto';
import { ApiProblem } from './api-problem';
import { setupAuthService, tokens } from './auth.service.harness';

/** A token the session can tell the account of; `serial` makes two tokens of one account differ. */
const tokenOf = (account: string, serial = 1) =>
  `h.${btoa(JSON.stringify({ sub: account, serial }))}.s`;
const userOf = (account: string) => ({
  id: account,
  email: `${account}@exemplo.com`,
  displayName: account,
});

describe('AuthService: a repeated call belongs to the account of the first try', () => {
  const { api, stepUp, service } = setupAuthService();

  const expired = () => new ApiProblem(401, '', 'x');
  const needsPasskey = () =>
    new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'a.b');

  /** Signs in here, the way a password, an invite or a QR code does. */
  async function signIn(account: string, serial = 1): Promise<void> {
    api.me.mockResolvedValue(userOf(account));
    await service().signInWithTokens(tokens(tokenOf(account, serial)));
  }

  /** The renewal cookie of the browser now answers for this account. */
  function cookieOf(account: string, serial = 2): void {
    api.me.mockResolvedValue(userOf(account));
    api.refresh.mockResolvedValue(tokens(tokenOf(account, serial)));
  }

  beforeEach(async () => {
    api.refresh.mockResolvedValue(tokens(tokenOf('ana')));
    api.me.mockResolvedValue(userOf('ana'));
    await service().init();
    api.refresh.mockReset();
  });

  it('does not repeat when another account signed in here before the refusal came', async () => {
    const refusal = expired();
    const call = vi.fn(async () => {
      await service().logout();
      await signIn('bia');
      throw refusal;
    });

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not repeat when the renewal brings the account another tab signed in', async () => {
    cookieOf('bia');
    const refusal = expired();
    const call = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue('ok');

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('does not repeat when the person signed out before the refusal came', async () => {
    const refusal = expired();
    const call = vi.fn(async () => {
      await service().logout();
      api.refresh.mockRejectedValue(expired());
      throw refusal;
    });

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('repeats once when the same account already has a newer token', async () => {
    const call = vi
      .fn()
      .mockImplementationOnce(async () => {
        await signIn('ana', 2);
        throw expired();
      })
      .mockResolvedValue('ok');

    expect(await service().authorized(call)).toBe('ok');
    expect(call).toHaveBeenNthCalledWith(2, tokenOf('ana', 2));
    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('repeats once when the renewal brings the same account', async () => {
    cookieOf('ana');
    const call = vi.fn().mockRejectedValueOnce(expired()).mockResolvedValue('ok');

    expect(await service().authorized(call)).toBe('ok');
    expect(call).toHaveBeenNthCalledWith(2, tokenOf('ana', 2));
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('does not repeat when another account signed in during the passkey confirmation', async () => {
    stepUp.confirm.mockImplementation(async () => {
      await signIn('bia');
      return true;
    });
    const refusal = needsPasskey();
    const call = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue('ok');

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('gives the first refusal when the person signed out during the passkey confirmation', async () => {
    stepUp.confirm.mockImplementation(async () => {
      await service().logout();
      return true;
    });
    const refusal = needsPasskey();
    const call = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue('ok');

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not repeat when the renewal after the confirmation brings another account', async () => {
    stepUp.confirm.mockImplementation(async () => {
      // The token ran out while the dialog was open, and the cookie changed meanwhile.
      vi.setSystemTime(Date.now() + 700_000);
      cookieOf('bia');
      return true;
    });
    const refusal = needsPasskey();
    const call = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue('ok');

    await expect(service().authorized(call)).rejects.toBe(refusal);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
