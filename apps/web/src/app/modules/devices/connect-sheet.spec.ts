import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionState } from '../../core/session/session-state';
import { ConnectSheet } from './connect-sheet';
import { InstallerOffers } from './installer-offer';

const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

describe('ConnectSheet', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }),
  );
  afterEach(() => vi.restoreAllMocks());

  async function render(userAgent = WINDOWS) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const fixture = TestBed.createComponent(ConnectSheet);
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, closed: () => closed };
  }

  const steps = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('ol.steps > li')).map((li) => li.textContent?.trim());

  it('opens as a modal sheet with the single path: one link on the PC, one QR on the phone', async () => {
    const { el } = await render();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe('connect-title');
    expect(el.querySelector('h2')?.textContent).toBe('Conectar Este PC');
    expect(steps(el)).toEqual([
      'Baixe e abra o arquivo neste PC',
      'Permita no Windows',
      'Aponte o celular para o QR',
    ]);
    expect(el.querySelector('.file')?.textContent?.trim()).toBe(
      'conectar-uniover.cmd · Windows 10 ou 11',
    );
    expect(el.textContent).not.toContain('só uma vez');
    expect(el.querySelector('.remove-info')?.textContent).toContain('Aplicativos instalados');
    // A remoção não desfaz os ajustes de energia e de rede que a instalação fez: a folha diz isso.
    const removal = el.querySelector('.remove-info')?.textContent?.replace(/\s+/g, ' ');
    expect(removal).toContain(
      'mudanças de energia e de rede feitas na instalação não são desfeitas',
    );
    expect(removal).not.toContain('continuam como estão');
    expect(el.querySelector('.tv-note')?.textContent).toContain('uma vez só');
  });

  it('links to the public page with the browser warnings', async () => {
    const { el } = await render();
    // O parâmetro diz à página que o arquivo já baixou: quem segue o link não baixa outra vez.
    expect(el.querySelector('a.help')?.getAttribute('href')).toBe('/conectar?tenho-arquivo=1');
  });

  it('on the Windows PC downloads the connector file from the site', async () => {
    const { el } = await render();
    const link = el.querySelector<HTMLAnchorElement>('a.primary')!;
    expect(link.textContent?.trim()).toBe('Baixar para Windows');
    expect(link.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    expect(link.getAttribute('download')).toBe('conectar-uniover.cmd');
    expect(el.querySelector('.address')).toBeNull();
  });

  it('offers the guided installer, its steps and its name in Installed Apps once the release has it', async () => {
    const url = '/conectar/UniOver-Instalador.exe';
    TestBed.inject(InstallerOffers).windows.set({
      kind: 'exe',
      file: 'UniOver-Instalador.exe',
      url,
      sha256: null,
    });
    const { el } = await render();
    expect(el.querySelector('a.primary')?.getAttribute('href')).toBe(url);
    expect(el.querySelector('.file')?.textContent).toContain('UniOver-Instalador.exe');
    expect(steps(el)[1]).toBe('Siga a janela do UniOver');
    expect(el.querySelector('.remove-info')?.textContent).toContain('"UniOver Agent"');
  });

  it('on the phone shows the address to open on the PC and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { el, fixture } = await render(ANDROID);
    expect(el.querySelector('a.primary')).toBeNull();
    expect(steps(el)[0]).toBe('No PC, abra o endereço abaixo e baixe o programa');
    const url = el.querySelector('code.url')!.textContent!;
    expect(url).toBe(`${location.origin}/conectar`);
    el.querySelector<HTMLButtonElement>('button.copy')!.click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith(url);
    expect(el.querySelector('button.copy')?.textContent?.trim()).toBe('Copiado');
    expect(el.querySelector('[role="status"]')?.textContent?.trim()).toBe('Endereço copiado.');
  });

  it('keeps the address on screen when the clipboard is refused', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('negado'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { el, fixture } = await render(ANDROID);
    el.querySelector<HTMLButtonElement>('button.copy')!.click();
    await fixture.whenStable();
    expect(el.querySelector('button.copy')?.textContent?.trim()).toBe('Copiar');
    expect(el.querySelector('code.url')).not.toBeNull();
  });

  it('asks the page to take it away when the user closes it, once', async () => {
    const { el, closed } = await render();
    const button = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Fechar',
    )!;
    button.click();
    button.click();
    expect(closed()).toBe(1);
  });

  it.each([
    [
      'the close button',
      (dialog: HTMLDialogElement) =>
        Array.from(dialog.querySelectorAll('button'))
          .find((b) => b.textContent?.trim() === 'Fechar')!
          .click(),
    ],
    [
      'Escape',
      (dialog: HTMLDialogElement) =>
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })),
    ],
    [
      'the backdrop',
      (dialog: HTMLDialogElement) => {
        const outside = { bubbles: true, button: 0, clientX: -1, clientY: -1 };
        const down = new MouseEvent('pointerdown', outside);
        Object.defineProperty(down, 'isPrimary', { value: true });
        dialog.dispatchEvent(down);
        dialog.dispatchEvent(new MouseEvent('click', outside));
      },
    ],
  ])('gives the focus back to the opener after closing with %s', async (_way, dismiss) => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      const { el, closed } = await render();
      // jsdom does not move the focus on showModal.
      el.querySelector('button')!.focus();
      expect(document.activeElement).not.toBe(opener);

      dismiss(el.querySelector('dialog')!);

      expect(closed()).toBe(1);
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('closes on Escape without leaving the browser to close it by itself', async () => {
    const { el, closed } = await render();
    const cancel = new Event('cancel', { cancelable: true });
    el.querySelector('dialog')!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(closed()).toBe(1);
  });

  it('explains the Windows warning beside the download, only on Windows', async () => {
    const { el } = await render();
    expect(el.querySelector('app-download-help summary')?.textContent?.trim()).toBe(
      'Se o Windows Avisar',
    );
    TestBed.resetTestingModule().configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    expect((await render(ANDROID)).el.querySelector('app-download-help')).toBeNull();
  });

  it('says whose the computer will be and that a phone counts with its own account', async () => {
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'ana@example.com', displayName: 'Ana' });
    const { el } = await render();
    expect(el.querySelector('app-pc-owner')?.textContent).toContain('Este computador será de Ana');
    expect(el.querySelector('.phone-account')?.textContent?.trim()).toBe(
      'Pelo celular, vale a conta que está aberta nele.',
    );
    localStorage.clear();
  });
});
