import { TestBed } from '@angular/core/testing';
import { AppearanceService } from '../session/appearance.service';
import {
  api,
  clean,
  field,
  harness,
  media,
  render,
  setupLoginPage,
  submitButton,
} from './login.page.harness';

describe('LoginPage', () => {
  setupLoginPage();

  it('keeps a single column on a phone, with a discreet forgot-password link under the form and no PC link', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    const layout = el.querySelector('app-auth-layout')!;
    expect(layout.classList.contains('with-aside')).toBe(false);
    expect(el.querySelector('app-qr-login')?.textContent?.trim()).toBe('');
    const forgot = el.querySelector<HTMLAnchorElement>('.pane a.forgot')!;
    expect(forgot.textContent?.trim()).toBe('Esqueci Minha Senha');
    // Discreto: um link de texto, não um botão da largura toda.
    expect(forgot.classList.contains('ui-btn')).toBe(false);
    expect(forgot.classList.contains('block')).toBe(false);
    expect(forgot.getAttribute('href')).toBe('/recuperar-senha');
    // Logo abaixo do formulário (e do "Entrar").
    expect(el.querySelector('.pane form + a.forgot')).toBe(forgot);
    expect(el.textContent).not.toContain('Conectar um PC');
    expect(el.querySelector('a[href="/conectar"]')).toBeNull();
  });

  it('puts the QR beside the form on a computer and asks for it with no tap, with no PC link or close button', async () => {
    vi.stubGlobal('matchMedia', () => media(true));
    const qrStart = vi.fn().mockReturnValue(new Promise(() => undefined));
    Object.assign(api, { qrStart });
    try {
      const el = await render();
      // A sessão é conferida (sem conta) antes de o QR ser pedido: algumas voltas do laço de eventos.
      for (let i = 0; i < 20 && !qrStart.mock.calls.length; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        harness.fixture.detectChanges();
      }
      expect(qrStart).toHaveBeenCalledTimes(1);
      expect(el.querySelector('app-auth-layout')!.classList.contains('with-aside')).toBe(true);
      expect(el.querySelector('.pane form')).not.toBeNull();
      expect(el.querySelector('.pane app-qr-login')).toBeNull();
      expect(el.querySelector('app-qr-login .caption')?.textContent?.trim()).toBe('Entre com o QR');
      expect(el.textContent).not.toContain('Conectar um PC');
      expect(el.textContent).not.toContain('Fechar');
    } finally {
      Reflect.deleteProperty(api, 'qrStart');
    }
  });

  it('has labeled fields with the right autocomplete and keyboard hints, inside the shared frame', async () => {
    const el = await render();
    expect(el.querySelector('app-auth-layout main')).not.toBeNull();
    expect(el.querySelectorAll('h1')).toHaveLength(1);
    // O título "Entrar" fica só para o leitor de tela: o botão já diz o que a tela faz.
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Entrar');
    expect(el.querySelector('h1')?.classList.contains('ui-visually-hidden')).toBe(true);
    // Sem texto de apoio entre o título e os campos: "Entrar" e os dois campos já dizem o que fazer.
    expect(el.querySelector('h1 + *')?.tagName).toBe('FORM');
    expect(el.querySelector('label[for="login-email"]')?.textContent).toBe('E-mail');
    expect(el.querySelector('label[for="login-password"]')?.textContent).toBe('Senha');
    const email = field(el, 'login-email');
    const password = field(el, 'login-password');
    expect(email.autocomplete).toBe('username');
    expect(email.type).toBe('email');
    expect(email.getAttribute('inputmode')).toBe('email');
    expect(email.getAttribute('autocapitalize')).toBe('none');
    expect(email.getAttribute('autocorrect')).toBe('off');
    expect(email.spellcheck).toBe(false);
    expect(email.getAttribute('enterkeyhint')).toBe('next');
    expect(password.autocomplete).toBe('current-password');
    expect(password.type).toBe('password');
    expect(password.getAttribute('enterkeyhint')).toBe('go');
    expect(el.querySelector('a[href="/recuperar-senha"]')?.textContent).toContain(
      'Esqueci Minha Senha',
    );
    expect(el.textContent).not.toMatch(/lembrar de mim/i);
  });

  it('focuses the e-mail field on a mouse device', async () => {
    vi.stubGlobal('matchMedia', () => media(true));
    const el = await render();
    expect(document.activeElement).toBe(field(el, 'login-email'));
  });

  it('never steals focus on a touch screen (the keyboard would cover the page before it is read)', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    expect(document.activeElement).not.toBe(field(el, 'login-email'));
  });

  it('presses the submit button without taking focus from the field (so a warning cannot move it under the finger)', async () => {
    const el = await render();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    submitButton(el).dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('shows and hides the password with an accessible toggle', async () => {
    const el = await render();
    const toggle = el.querySelector<HTMLButtonElement>('.toggle')!;
    expect(toggle.getAttribute('aria-label')).toBe('Mostrar senha');
    toggle.click();
    harness.fixture.detectChanges();
    expect(field(el, 'login-password').type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    harness.fixture.detectChanges();
    expect(field(el, 'login-password').type).toBe('password');
  });

  it('switches the theme from the page with the saved appearance choice', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    const appearance = TestBed.inject(AppearanceService);
    const theme = el.querySelector<HTMLButtonElement>('app-theme-toggle button')!;
    expect(theme.getAttribute('aria-label')).toBe('Usar tema escuro');
    theme.click();
    harness.fixture.detectChanges();
    expect(appearance.preference()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(theme.getAttribute('aria-label')).toBe('Usar tema claro');
    theme.click();
    harness.fixture.detectChanges();
    expect(appearance.preference()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    appearance.set('auto');
  });

  it('offers account creation and Google, both only announcing that they are coming, with no request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const el = await render();
    const byText = (label: string) =>
      [...el.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => clean(b.textContent) === label,
      )!;
    const google = byText('Continuar com Google');
    const signUp = byText('Criar Conta');
    expect(google.type).toBe('button');
    expect(signUp.type).toBe('button');
    // A marca do Google segue as regras dela: o "G" de quatro cores, sem recolorir.
    const fills = [...google.querySelectorAll('svg path')].map((p) => p.getAttribute('fill'));
    expect(fills).toEqual(['#EA4335', '#4285F4', '#FBBC05', '#34A853']);
    const soon = el.querySelector<HTMLElement>('.soon')!;
    expect(soon.getAttribute('role')).toBe('status');
    expect(clean(soon.textContent)).toBe('');
    google.click();
    harness.fixture.detectChanges();
    expect(clean(soon.textContent)).toBe('Em breve.');
    signUp.click();
    harness.fixture.detectChanges();
    expect(clean(soon.textContent)).toBe('Em breve.');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(document.querySelector('script[src*="google"]')).toBeNull();
  });
});
