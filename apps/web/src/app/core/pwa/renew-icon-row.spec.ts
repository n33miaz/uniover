import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AppIdentityNotice } from './app-identity-notice';
import { InstallEnvInput } from './install-env';
import { INSTALL_ENV } from './install-hint.service';
import { RenewIconRow } from './renew-icon-row';

const IPHONE: InstallEnvInput = {
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  standalone: true,
};
const IPAD: InstallEnvInput = {
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
  maxTouchPoints: 5,
  standalone: true,
};
const ANDROID: InstallEnvInput = {
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile',
};
const CODE = 'AbC_123-xyz45678';

describe('RenewIconRow', () => {
  const writeText = vi.fn();

  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    HTMLDialogElement.prototype.showModal ??= () => undefined;
    HTMLDialogElement.prototype.close ??= () => undefined;
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    });
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(env: InstallEnvInput, outdatedApp: string | null) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: INSTALL_ENV, useValue: env },
        { provide: AppIdentityNotice, useValue: { outdatedApp } },
      ],
    });
    const fixture = TestBed.createComponent(RenewIconRow);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const open = async () => {
      host.querySelector('button')!.click();
      await settle();
    };
    return { host, settle, open };
  }

  it.each([
    ['iPhone', IPHONE],
    ['iPad', IPAD],
  ])('shows one row on an old installation of an %s, with nothing open', async (_, env) => {
    const { host } = await render(env, 'root');
    expect(host.hidden).toBe(false);
    expect(host.querySelector('.ui-row-title')?.textContent).toBe('Atualizar Nome e Ícone');
    expect(host.querySelector('dialog')).toBeNull();
  });

  it.each([
    ['a current installation', IPHONE, null],
    ['an old installation on Android', ANDROID, 'root'],
  ])('is absent on %s', async (_, env, app) => {
    const { host } = await render(env, app);
    expect(host.hidden).toBe(true);
    expect(host.querySelector('button')).toBeNull();
  });

  it('tells the steps in order, and to remove the old app only at the end', async () => {
    const { host, open } = await render(IPHONE, 'root');
    await open();
    const titles = [...host.querySelectorAll('.step-title')].map((el) => el.textContent?.trim());
    expect(titles).toEqual([
      'Abra este endereço no Safari',
      'Toque em Compartilhar',
      'Toque em Adicionar à Tela de Início',
      'Abra o ícone novo',
      'Cole o código aqui',
      'Só então remova o app antigo',
    ]);
  });

  it.each([
    ['root', '/instalar'],
    ['tv', '/tv/'],
  ])('copies the address that installs the app %s', async (app, path) => {
    const { host, open, settle } = await render(IPHONE, app);
    await open();
    host.querySelector<HTMLButtonElement>('.copy')!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(location.origin + path);
    expect(host.querySelector('.address-text')?.textContent).toContain(location.origin + path);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Endereço copiado');
  });

  it('takes the pasted code to the confirmation of the sign-in by QR, spaces and all', async () => {
    const { host, open, settle } = await render(IPHONE, 'root');
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await open();
    const field = host.querySelector<HTMLInputElement>('input')!;
    field.value = ' AbC_ 123- xyz4 5678 ';
    field.dispatchEvent(new Event('input'));
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    await vi.waitFor(() =>
      expect(go).toHaveBeenCalledWith(['/entrar/qr'], {
        queryParams: { codigo: CODE },
        state: { newApp: true },
      }),
    );
  });

  it('asks again for something that is not a code, and goes nowhere', async () => {
    const { host, open, settle } = await render(IPHONE, 'root');
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await open();
    const field = host.querySelector<HTMLInputElement>('input')!;
    field.value = 'abc';
    field.dispatchEvent(new Event('input'));
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('16 letras');
  });
});
