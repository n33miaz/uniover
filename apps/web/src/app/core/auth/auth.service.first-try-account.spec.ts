import 'fake-indexeddb/auto';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from './auth-api';
import { authInterceptor } from './auth.interceptor';
import { setupAuthService, tokens } from './auth.service.harness';

const tokenOf = (account: string, serial = 1) =>
  `h.${btoa(JSON.stringify({ sub: account, serial }))}.s`;
const userOf = (account: string) => ({
  id: account,
  email: `${account}@exemplo.com`,
  displayName: account,
});

describe('AuthService: the first try belongs to the account that made the request', () => {
  const { api, service, session } = setupAuthService();

  /** The renewal cookie of the browser now answers for this account. */
  function cookieOf(account: string): void {
    api.me.mockResolvedValue(userOf(account));
    api.refresh.mockResolvedValue(tokens(tokenOf(account, 2)));
  }

  /** The token in memory runs out. */
  const endToken = () => vi.setSystemTime(Date.now() + 700_000);

  async function openAs(account: string): Promise<void> {
    cookieOf(account);
    api.refresh.mockResolvedValue(tokens(tokenOf(account)));
    await service().init();
    api.refresh.mockReset();
  }

  it('does not send when the renewal of an ended token brings another account', async () => {
    await openAs('ana');
    endToken();
    cookieOf('bia');
    const call = vi.fn().mockResolvedValue('ok');

    await expect(service().authorized(call)).rejects.toMatchObject({
      status: 401,
      kind: 'unauthenticated',
    });
    expect(call).not.toHaveBeenCalled();
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('sends the next request, which the new account makes', async () => {
    await openAs('ana');
    endToken();
    cookieOf('bia');
    await service()
      .authorized(vi.fn())
      .catch(() => undefined);
    const call = vi.fn().mockResolvedValue('ok');

    expect(await service().authorized(call)).toBe('ok');
    expect(call).toHaveBeenCalledWith(tokenOf('bia', 2));
  });

  it('sends when the renewal of an ended token brings the same account', async () => {
    await openAs('ana');
    endToken();
    cookieOf('ana');
    const call = vi.fn().mockResolvedValue('ok');

    expect(await service().authorized(call)).toBe('ok');
    expect(call).toHaveBeenCalledWith(tokenOf('ana', 2));
  });

  it('sends on the first start, when no account is known yet', async () => {
    cookieOf('ana');
    const call = vi.fn().mockResolvedValue('ok');

    expect(await service().authorized(call)).toBe('ok');
    expect(call).toHaveBeenCalledWith(tokenOf('ana', 2));
  });

  it('reads the account that the renewal brought', async () => {
    await openAs('ana');
    cookieOf('bia');
    await service().renew();
    await vi.waitFor(() => expect(session().user()?.id).toBe('bia'));
    api.me.mockClear();
    api.me.mockResolvedValue({ ...userOf('bia'), displayName: 'Bia B' });
    vi.setSystemTime(Date.now() + 600_000 - 1_000);
    api.refresh.mockResolvedValue(tokens(tokenOf('bia', 3)));

    expect(await service().authorized((token) => api.me(token))).toMatchObject({ id: 'bia' });
  });

  it('does not send an HTTP command when the renewal brings another account', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: api },
      ],
    });
    const backend = TestBed.inject(HttpTestingController);
    session().setToken(tokenOf('ana'), 600);
    endToken();
    cookieOf('bia');

    const result = firstValueFrom(TestBed.inject(HttpClient).post('/api/v1/tv/command', {}));

    await expect(result).rejects.toMatchObject({ status: 401, kind: 'unauthenticated' });
    backend.expectNone('/api/v1/tv/command');
  });
});
