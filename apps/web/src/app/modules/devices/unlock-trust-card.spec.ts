import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { DevicesApi } from './devices-api';
import { UnlockTrustCard, UnlockTrustGate } from './unlock-trust-card';

const CODE = '7KQ2-M4TD-0XPA-9BCE';

describe('unlock trust', () => {
  const unlockTrustCode = vi.fn();
  const unlockEnabled = vi.fn();
  const passkeys = vi.fn();

  beforeEach(() => {
    unlockTrustCode.mockReset().mockResolvedValue(CODE);
    unlockEnabled.mockReset().mockResolvedValue(true);
    passkeys.mockReset().mockResolvedValue([{ id: 'p1' }]);
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: { unlockTrustCode, unlockEnabled } },
        { provide: AuthApi, useValue: { passkeys } },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('token') },
        },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(UnlockTrustCard);
    fixture.componentRef.setInput('agentId', 'a1');
    fixture.componentRef.setInput('name', 'PC de casa');
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const click = async (selector: string) => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
      await settle();
    };
    return { el, click };
  }

  it('shows the four groups only while the card is open', async () => {
    const { el, click } = await render();
    expect(el.textContent).not.toContain('7KQ2');

    await click('.toggle');
    const groups = Array.from(el.querySelectorAll('.code li'));
    expect(groups.map((g) => g.querySelector('[aria-hidden]')?.textContent)).toEqual(
      CODE.split('-'),
    );
    expect(groups[0].querySelector('.ui-visually-hidden')?.textContent).toContain(
      'Grupo 1 de 4: 7 K Q 2',
    );
    expect(el.textContent).toContain('Nunca');

    await click('.toggle');
    expect(el.querySelector('.code')).toBeNull();
    expect(el.textContent).not.toContain('7KQ2');
  });

  it('stays out of the page for a computer of another account', async () => {
    unlockTrustCode.mockResolvedValue(null);
    const { el } = await render();
    expect(el.textContent?.trim()).toBe('');
  });

  it('offers to try again after a network failure', async () => {
    unlockTrustCode.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    const { el, click } = await render();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();

    await click('.retry');
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('.toggle')).not.toBeNull();
  });

  it('opens nothing for an account without a passkey, and asks for no code', async () => {
    passkeys.mockResolvedValue([]);
    expect(await TestBed.inject(UnlockTrustGate).read()).toBe('needs-passkey');
    expect(unlockTrustCode).not.toHaveBeenCalled();
  });

  it('says nothing while the server has the lock off, without reading passkeys', async () => {
    unlockEnabled.mockResolvedValue(false);
    expect(await TestBed.inject(UnlockTrustGate).read()).toBe('off');
    expect(passkeys).not.toHaveBeenCalled();
  });
});

describe('DevicesApi unlock trust', () => {
  let api: DevicesApi;
  let http: HttpTestingController;
  const URL = '/api/v1/devices/agents/a1/unlock-trust';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(DevicesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('reads the feature from the module info', async () => {
    const read = api.unlockEnabled();
    http.expectOne('/api/v1/devices/info').flush({ features: ['pc.unlock.v1'] });
    expect(await read).toBe(true);
  });

  it('answers the code, and nothing for a 404', async () => {
    const found = api.unlockTrustCode('a1');
    http.expectOne(URL).flush({ device: 'agent-pc', keys: ['k'], code: CODE });
    expect(await found).toBe(CODE);

    const missing = api.unlockTrustCode('a1');
    http.expectOne(URL).flush(null, { status: 404, statusText: 'Not Found' });
    expect(await missing).toBeNull();
  });

  it('reads the computer in use', async () => {
    const read = api.currentPc();
    http.expectOne('/api/v1/pc/status').flush({ agentId: 'g1', name: 'PC' });
    expect(await read).toEqual({ id: 'g1', name: 'PC', unlock: false });
  });

  it('refuses an answer out of shape', async () => {
    const read = api.unlockTrustCode('a1');
    http.expectOne(URL).flush({ device: 'agent-pc', keys: ['k'], code: '<b>' });
    await expect(read).rejects.toThrow();
  });
});
