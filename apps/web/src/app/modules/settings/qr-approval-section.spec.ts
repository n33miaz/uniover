import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { QrApprovalApi } from './qr-approval-api';
import { QrApprovalSection } from './qr-approval-section';

const refusal = (status: number, kind: string) =>
  new HttpErrorResponse({ status, error: { type: `https://example.test/problems/${kind}` } });

describe('QrApprovalSection', () => {
  const api = { get: vi.fn(), set: vi.fn() };

  beforeEach(() => {
    api.get.mockReset().mockResolvedValue(false);
    api.set.mockReset().mockImplementation((always: boolean) => Promise.resolve(always));
    TestBed.configureTestingModule({
      providers: [
        { provide: QrApprovalApi, useValue: api },
        { provide: SessionState, useValue: { status: signal('authenticated') } },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(QrApprovalSection);
    const el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const toggle = () => el.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const flip = async () => {
      toggle().click();
      await settle();
    };
    const type = async (password: string) => {
      const input = el.querySelector<HTMLInputElement>('#qr-approval-password')!;
      input.value = password;
      input.dispatchEvent(new Event('input'));
      await settle();
    };
    const submit = async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    };
    return { el, toggle, flip, type, submit, settle };
  }

  afterEach(() => document.body.replaceChildren());

  it('shows what the account has', async () => {
    api.get.mockResolvedValue(true);
    const { toggle } = await render();
    expect(toggle().checked).toBe(true);
  });

  it('turns it on at once, without asking for anything', async () => {
    const { el, toggle, flip } = await render();
    expect(toggle().checked).toBe(false);
    await flip();
    expect(api.set).toHaveBeenCalledExactlyOnceWith(true, undefined);
    expect(toggle().checked).toBe(true);
    expect(el.querySelector('form')).toBeNull();
  });

  it('asks for the password before turning it off, and stays on until the API accepts', async () => {
    api.get.mockResolvedValue(true);
    const { el, toggle, flip, type, submit } = await render();
    await flip();
    expect(api.set).not.toHaveBeenCalled();
    expect(toggle().checked).toBe(true);
    expect(document.activeElement?.id).toBe('qr-approval-password');

    await type('senha-atual');
    await submit();
    expect(api.set).toHaveBeenCalledExactlyOnceWith(false, 'senha-atual');
    expect(toggle().checked).toBe(false);
    expect(el.querySelector('form')).toBeNull();
  });

  it('sends nothing with an empty password, and cancelling keeps it on', async () => {
    api.get.mockResolvedValue(true);
    const { el, toggle, flip, submit, settle } = await render();
    await flip();
    await submit();
    expect(api.set).not.toHaveBeenCalled();

    el.querySelector<HTMLButtonElement>('button.secondary')!.click();
    await settle();
    expect(el.querySelector('form')).toBeNull();
    expect(toggle().checked).toBe(true);
    expect(document.activeElement).toBe(toggle());
  });

  it.each([
    [refusal(403, 'invalid-password'), 'Senha incorreta.'],
    [refusal(429, 'login-locked'), 'Muitas tentativas. Espere um pouco e tente de novo.'],
    [new HttpErrorResponse({ status: 0 }), 'Não foi possível mudar a opção agora. Tente de novo.'],
  ])('keeps it on and says why when turning it off fails', async (error, text) => {
    api.get.mockResolvedValue(true);
    api.set.mockRejectedValue(error);
    const { el, toggle, flip, type, submit } = await render();
    await flip();
    await type('errada');
    await submit();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(text);
    expect(toggle().checked).toBe(true);
    expect(el.querySelector('form')).not.toBeNull();
  });

  it('says nothing when the person gives up the passkey', async () => {
    api.get.mockResolvedValue(true);
    api.set.mockRejectedValue(refusal(403, 'step-up-required'));
    const { el, toggle, flip, type, submit } = await render();
    await flip();
    await type('senha-atual');
    await submit();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(toggle().checked).toBe(true);
  });

  it('offers to read again after a failure', async () => {
    api.get.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    const { el, toggle, settle } = await render();
    expect(toggle()).toBeNull();
    el.querySelector<HTMLButtonElement>('.failed button')!.click();
    await settle();
    expect(toggle().checked).toBe(false);
  });

  it('shows nothing when the API does not have the option yet', async () => {
    api.get.mockResolvedValue(null);
    const { el } = await render();
    expect(el.textContent!.trim()).toBe('');
  });
});

describe('QrApprovalApi', () => {
  it('reads and writes the option of the account', async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const api = TestBed.inject(QrApprovalApi);
    const http = TestBed.inject(HttpTestingController);

    const read = api.get();
    http.expectOne('/api/v1/identity/me/preferences').flush({ alwaysConfirmQrLogin: true });
    expect(await read).toBe(true);

    const old = api.get();
    http.expectOne('/api/v1/identity/me/preferences').flush({ version: 0, home: null });
    expect(await old).toBeNull();

    const written = api.set(false, 'senha-atual');
    const patch = http.expectOne({ method: 'PATCH', url: '/api/v1/identity/me/preferences' });
    expect(patch.request.body).toEqual({ alwaysConfirmQrLogin: false, password: 'senha-atual' });
    patch.flush({ alwaysConfirmQrLogin: false });
    expect(await written).toBe(false);
  });
});
