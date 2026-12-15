import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectPage } from './connect.page';

const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15';

const STEP_TITLES = ['Abra o arquivo baixado', 'Permita no Windows', 'Aprove pelo celular'];

describe('ConnectPage', () => {
  const auth = { init: vi.fn() };

  beforeEach(() => {
    auth.init.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthService, useValue: auth }],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function render(userAgent = WINDOWS) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const fixture = TestBed.createComponent(ConnectPage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const texts = (el: HTMLElement, selector: string) =>
    Array.from(el.querySelectorAll(selector)).map((n) =>
      n.textContent?.replace(/\s+/g, ' ').trim(),
    );

  it('on Windows has one main action: the download of the connector', async () => {
    const { el } = await render();
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.textContent?.trim()).toBe('Baixar o Programa');
    expect(link.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    expect(link.getAttribute('download')).toBe('conectar-uniover.cmd');
    expect(el.querySelectorAll('.ui-btn.primary')).toHaveLength(1);
    expect(el.querySelector('.lead')?.textContent).toContain('este computador e a TV pelo celular');
  });

  it('explains the three steps with the exact buttons of the real warnings', async () => {
    const { el } = await render();
    expect(texts(el, 'ol.steps > li .step-title')).toEqual(STEP_TITLES);
    const [open, allow, approve] = texts(el, 'ol.steps > li .step-text');
    expect(open).toContain(
      'Se o navegador avisar, clique em Manter e depois em Manter mesmo assim.',
    );
    expect(allow).toContain('O Windows protegeu o computador');
    expect(allow).toContain('Mais informações e em Executar assim mesmo');
    expect(allow).toContain('clique em Sim');
    expect(approve).toContain('toque em Aprovar');
    expect(texts(el, 'ol.steps strong')).toEqual([
      'Manter',
      'Manter mesmo assim',
      'Mais informações',
      'Executar assim mesmo',
      'Sim',
    ]);
    expect(el.querySelector('.why-warnings')?.textContent).toContain('programas pouco baixados');
    expect(el.querySelector('.why-warnings')?.textContent).toContain(
      'do navegador e do SmartScreen',
    );
    // O instalador pode pedir permissão de novo (tela de bloqueio): nada de prometer "só uma vez".
    expect(el.textContent).not.toContain('só uma vez');
  });

  it('never calls the code open source, only public', async () => {
    const { el } = await render();
    const text = (el.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).not.toMatch(/código aberto/i);
    expect(text).not.toMatch(/código[^.]{0,40} é aberto/i);
    expect(text).toContain('O código do UniOver é público e pode ser lido');
  });

  it('says what happens at the end and keeps what it does and why it is safe one tap away', async () => {
    const { el } = await render();
    expect(el.querySelector('.after')?.textContent).toContain(
      'diz se este PC e a TV ficaram prontos',
    );
    expect(el.querySelector('.after')?.textContent).not.toContain('Tudo pronto');
    expect(el.querySelector('.after')?.textContent).toContain(
      'o app do celular pede uma vez o código',
    );
    expect(texts(el, 'details.more > summary')).toEqual([
      'O Que o Programa Faz',
      'Por Que É Seguro',
    ]);
    for (const details of Array.from(el.querySelectorAll('details.more'))) {
      expect((details as HTMLDetailsElement).open).toBe(false);
    }
    const [does, safe] = texts(el, 'details.more');
    expect(does).toContain('Inicia sozinho quando você entra no Windows');
    expect(does).toContain('Na tomada, o PC não entra em suspensão');
    expect(safe).toContain('Só funciona depois que alguém com conta no UniOver aprova este PC');
    expect(safe).toContain('repositório público');
    expect(safe).toContain('se você recusar, o resto funciona');
    expect(safe).toContain('Aplicativos instalados');
    expect(safe).toContain('energia e de rede do PC continuam como estão');
    expect(safe).not.toContain('instalacao.log');
  });

  it('without a session offers to sign in and come back, besides the download without an account', async () => {
    const { el } = await render();
    expect(auth.init).toHaveBeenCalledOnce();
    expect(el.querySelector('.who')).toBeNull();
    expect(el.querySelector('a.download')).not.toBeNull();
    const login = el.querySelector<HTMLAnchorElement>('.login a')!;
    expect(login.textContent?.trim()).toBe('Entrar');
    expect(login.getAttribute('href')).toBe('/entrar?next=%2Fconectar');
  });

  it('with a session says who it is, keeps the download and hides the sign in', async () => {
    TestBed.inject(SessionState).setToken('token', 600);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Raphael',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await render();
    expect(el.querySelector('.who')?.textContent).toContain('Você entrou como Raphael.');
    expect(el.querySelector('.login')).toBeNull();
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(texts(el, 'ol.steps > li .step-title')).toEqual(STEP_TITLES);
  });

  it('on a phone sends the person to the Windows computer, with the address to open there', async () => {
    const { el } = await render(IPHONE);
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('ol.steps')).toBeNull();
    expect(el.querySelector('.lead')).toBeNull();
    expect(el.querySelector('.not-windows')?.textContent).toContain(
      'Abra esta página no computador com Windows que você quer conectar.',
    );
    expect(el.querySelector('.not-windows')?.textContent).toContain('aprova o computador pelo app');
    expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
  });

  it('on another computer says the program is only for Windows', async () => {
    const { el } = await render(MAC);
    expect(el.querySelector('a.download')).toBeNull();
    expect(el.querySelector('.not-windows')?.textContent).toContain(
      'O programa é só para Windows. Abra esta página num computador com Windows.',
    );
    expect(el.querySelector('.address')?.textContent?.trim()).toBe(`${location.host}/conectar`);
  });

  it('copies the address and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { el, fixture } = await render(IPHONE);
    const copy = el.querySelector<HTMLButtonElement>('button.copy')!;
    expect(copy.textContent?.trim()).toBe('Copiar Endereço');
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/conectar`);
    expect(el.querySelector('.copied')?.textContent).toContain('Endereço copiado.');
    Reflect.deleteProperty(navigator, 'clipboard');
  });
});
