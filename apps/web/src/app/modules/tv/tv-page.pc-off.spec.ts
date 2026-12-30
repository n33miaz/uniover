import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let pairApi: {
    hasPcPairingHistory: ReturnType<typeof vi.fn<TvApi['hasPcPairingHistory']>>;
    pair: ReturnType<typeof vi.fn<(code?: string) => Promise<void>>>;
    cancelPair: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const byLabel = (name: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  /** The one notice line, only while it has something to say. */
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;
  const lineButton = () => line()?.querySelector<HTMLButtonElement>('.act') ?? null;

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    pairApi = {
      hasPcPairingHistory: vi.fn<TvApi['hasPcPairingHistory']>().mockResolvedValue(false),
      pair: vi.fn<(code?: string) => Promise<void>>().mockResolvedValue(undefined),
      cancelPair: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: pairApi },
        // O passo a passo "Conectar nova TV" lê os PCs ao abrir; aqui só importa que ele abre e fecha.
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-page-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  describe('PC Desligado', () => {
    const pcOff = async () => {
      store.tvs.set([makeTv('tv1', { online: false })]);
      store.status.set('pc-off');
      store.pcOff.set(true);
      store.canSend.set(false);
      store.disabledReason.set('PC Desligado desde 28/10 19:24');
      await render();
    };

    it('the Teclado key drops its highlight when its panel closes after the PC went off', async () => {
      const key = byLabel('Teclado');
      key.click();
      await render();
      expect(key.getAttribute('aria-expanded')).toBe('true');
      await pcOff();
      root.querySelector<HTMLButtonElement>('app-tv-keyboard button[aria-label="Pronto, fechar"]')!.click();
      await render();
      expect(root.querySelector('app-tv-keyboard')).toBeNull();
      expect(key.classList.contains('open')).toBe(false);
      expect(key.getAttribute('aria-expanded')).toBe('false');
    });

    const endSpin = () => {
      const end = new Event('animationend', { bubbles: true });
      Object.assign(end, { animationName: '_ngcontent-x_retry-spin' });
      root.querySelector('.ring')!.dispatchEvent(end);
    };

    it('shows the notice with "Tentar", and nothing running until something is retried', async () => {
      await pcOff();
      expect(label()).toBe('Falha ao Conectar');
      expect(line()!.textContent).toContain('PC Desligado desde 28/10 19:24');
      expect(lineButton()!.textContent?.trim()).toBe('Tentar');
      expect(line()!.querySelector('.run')).toBeNull();
      expect(root.querySelector('.empty')).toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();

      let release!: () => void;
      store.refresh.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      lineButton()!.click();
      await render();
      expect(line()!.querySelector('.run')).not.toBeNull();
      release();
      await render();
      await render();
      expect(line()!.querySelector('.run')).toBeNull();
      expect(store.wake).toHaveBeenCalled();
    });

    it('keeps the keys alive', async () => {
      await pcOff();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(true);
      expect(root.querySelector('app-tv-control')!.hasAttribute('inert')).toBe(false);
      expect(byLabel('Mudo').disabled).toBe(false);
      expect(byLabel('Teclado').classList.contains('off')).toBe(false);
      expect(root.querySelector<HTMLButtonElement>('.power')!.disabled).toBe(true);
    });

    it('any key retries once while the ring turns, sends nothing, and the next press waits for the turn to end', async () => {
      await pcOff();
      const ring = root.querySelector('.ring')!;
      byLabel('Mudo').click();
      byLabel('Para cima').click();
      root.querySelector<HTMLButtonElement>('.ok')!.click();
      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(ring.classList.contains('spin')).toBe(true);

      // O fim de outra animação (o toque de um ícone, o brilho da borda) não encerra a volta.
      byLabel('Para cima').dispatchEvent(new Event('animationend', { bubbles: true }));
      byLabel('Mudo').click();
      expect(store.refresh).toHaveBeenCalledTimes(1);

      endSpin();
      await render();
      expect(ring.classList.contains('spin')).toBe(false);
      byLabel('Teclado').click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(2);
      expect(root.querySelector('app-tv-keyboard')).toBeNull();
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('is the same for who only watches: the notice, and the shortcuts retry', async () => {
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: TvStore, useValue: store }],
      });
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@b.c',
        displayName: 'Alice',
        role: 'guest',
        permissions: ['module:tv'],
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement as HTMLElement;
      await pcOff();
      expect(root.querySelector('app-tv-view-only')!.hasAttribute('inert')).toBe(false);
      lineButton()!.click();
      expect(store.refresh).toHaveBeenCalledTimes(1);
    });

    it('shows nothing of this in any other case: not for the agent off without a date, not when all is fine', async () => {
      await render();
      expect(line()).toBeNull();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(false);
      expect(root.querySelector('app-tv-control')!.hasAttribute('inert')).toBe(false);

      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector('.tv')!.classList.contains('pc-off')).toBe(false);
      expect(line()).not.toBeNull();
    });

    it('the state dot of the header is the plain red disc, and stays on top of the dimmed controls', async () => {
      await pcOff();
      const dot = root.querySelector('.head app-status-dot svg')!;
      expect(dot.getAttribute('data-phase')).toBe('pc-off');
      expect(dot.getAttribute('data-color')).toBe('red');
      expect(
        root.querySelector('.head app-status-indicator button')!.hasAttribute('disabled'),
      ).toBe(false);
    });
  });
});
