import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { AccountSwitch } from './account-switch';

describe('AccountSwitch', () => {
  const auth = { logout: vi.fn(), loginUrlTree: (next: string) => `login:${next}` };
  const router = { navigateByUrl: vi.fn() };
  const create = () => TestBed.inject(AccountSwitch);

  beforeEach(() => {
    auth.logout.mockReset().mockResolvedValue(true);
    router.navigateByUrl.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: Router, useValue: router },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('signs out first and then asks who it is, with the way back and never the code', async () => {
    let signedOut!: () => void;
    auth.logout.mockReturnValue(new Promise<void>((done) => (signedOut = done)));
    const accounts = create();
    const done = accounts.leave({ path: '/conectar', sheet: 'pair', code: 'BCDF-2345' });
    expect(accounts.leaving()).toBe(true);
    void accounts.leave({ path: '/conectar' });
    expect(auth.logout).toHaveBeenCalledOnce();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    signedOut();
    await done;
    expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('login:/conectar', {
      replaceUrl: true,
    });
    expect(accounts.leaving()).toBe(false);
  });

  it('gives the code back once, only to the screen it came from', async () => {
    const accounts = create();
    await accounts.leave({ path: '/conectar', sheet: 'pair', code: 'BCDF-2345' });
    expect(accounts.resume('/ajustes/dispositivos')).toBeNull();
    expect(accounts.resume('/conectar')).toEqual({ sheet: 'pair', code: 'BCDF-2345' });
    expect(accounts.resume('/conectar')).toBeNull();
  });

  it('forgets the code when it can no longer be valid', async () => {
    vi.useFakeTimers({ now: 0 });
    const accounts = create();
    await accounts.leave({ path: '/conectar', sheet: 'pair', code: 'BCDF-2345' });
    vi.setSystemTime(10 * 60_000);
    expect(accounts.resume('/conectar')).toBeNull();
  });
});
