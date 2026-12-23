import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { UnsavedWork } from '../pwa/unsaved-work';
import { ApiProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { ResetPasswordPage } from './reset-password.page';

describe('ResetPasswordPage', () => {
  const api = { resetPassword: vi.fn() };
  const token = 'a'.repeat(43);

  beforeEach(() => {
    api.resetPassword.mockReset();
    history.replaceState(null, '', `/redefinir-senha#token=${token}`);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthApi, useValue: api }],
    });
  });

  afterEach(() => history.replaceState(null, '', '/'));

  async function render() {
    const fixture = TestBed.createComponent(ResetPasswordPage);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  function type(el: HTMLElement, id: string, value: string): void {
    const field = el.querySelector<HTMLInputElement>(`#${id}`)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }

  async function submit(fixture: ComponentFixture<ResetPasswordPage>, el: HTMLElement) {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('takes the secret out of the address and sends it only in the request body', async () => {
    api.resetPassword.mockResolvedValue(undefined);
    const { fixture, el } = await render();
    expect(location.hash).toBe('');
    type(el, 'reset-password', 'nova-senha-segura');
    type(el, 'reset-confirmation', 'nova-senha-segura');
    await submit(fixture, el);
    expect(api.resetPassword).toHaveBeenCalledWith(token, 'nova-senha-segura', undefined);
    expect(el.textContent).toContain('Senha alterada');
  });

  it('requests a second factor when the account has one', async () => {
    api.resetPassword.mockRejectedValueOnce(new ApiProblem(428, 'second-factor-required', 'x'));
    api.resetPassword.mockResolvedValueOnce(undefined);
    const { fixture, el } = await render();
    type(el, 'reset-password', 'nova-senha-segura');
    type(el, 'reset-confirmation', 'nova-senha-segura');
    await submit(fixture, el);
    expect(el.querySelector('#reset-factor')).not.toBeNull();
    type(el, 'reset-factor', '654321');
    await submit(fixture, el);
    expect(api.resetPassword).toHaveBeenLastCalledWith(token, 'nova-senha-segura', '654321');
  });

  it('holds automatic reloads while the link secret lives only in memory, and lets go on leaving', async () => {
    const { fixture } = await render();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.reasons()).toContain('secret');
    fixture.destroy();
    expect(unsaved.reasons()).not.toContain('secret');
  });

  describe('a new link that reaches the screen already open', () => {
    const fresh = 'b'.repeat(43);

    async function openAt(address: string, bar = '/') {
      history.replaceState(null, '', bar);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'redefinir-senha', component: ResetPasswordPage }]),
          { provide: AuthApi, useValue: api },
        ],
      });
      const harness = await RouterTestingHarness.create(address);
      // The test router does not write to the address bar, which the page reads when it opens.
      return { harness, el: harness.routeNativeElement! };
    }

    async function deliver(harness: RouterTestingHarness, token: string) {
      await TestBed.inject(Router).navigateByUrl(`/redefinir-senha#token=${token}`);
      await harness.fixture.whenStable();
      harness.detectChanges();
    }

    it('leaves no secret in the address the router keeps, on opening and on the next link', async () => {
      const link = `/redefinir-senha#token=${token}`;
      const { harness, el } = await openAt(link, link);
      await harness.fixture.whenStable();
      harness.detectChanges();
      const router = TestBed.inject(Router);
      expect(router.url).toBe('/redefinir-senha');
      expect(el.querySelector('form')).not.toBeNull();
      await deliver(harness, fresh);
      expect(router.url).toBe('/redefinir-senha');
      expect(el.querySelector('form')).not.toBeNull();
    });

    it('replaces the invalid link notice with the form and uses the new secret', async () => {
      api.resetPassword.mockResolvedValue(undefined);
      const { harness, el } = await openAt('/redefinir-senha');
      expect(el.querySelector('form')).toBeNull();
      await deliver(harness, fresh);
      expect(el.querySelector('form')).not.toBeNull();
      type(el, 'reset-password', 'nova-senha-segura');
      type(el, 'reset-confirmation', 'nova-senha-segura');
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(api.resetPassword).toHaveBeenCalledExactlyOnceWith(
        fresh,
        'nova-senha-segura',
        undefined,
      );

      // A finished reset does not hide the next link either.
      expect(el.querySelector('form')).toBeNull();
      await deliver(harness, 'c'.repeat(43));
      expect(el.querySelector<HTMLInputElement>('#reset-password')?.value).toBe('');
    });
  });
});
