import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
  AppHandover,
} from '../../core/native/app-handover/app-handover.service';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore, makeTv } from './tv-test-kit';
import { TV_ROUTES } from './tv.routes';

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
  /** Os três pontos do cabeçalho abrem o menu; o Apps da TV é uma linha dele. */
  const menuButton = () =>
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!;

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

  describe('continuing in the installed app', () => {
    const navigate = vi.fn<(url: string) => void>();
    const okKey = () => root.querySelector<HTMLButtonElement>('app-directional-ring .ok')!;

    beforeEach(async () => {
      navigate.mockClear();
      history.replaceState(null, '', '/tv');
      fixture.destroy();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
          {
            provide: APP_HANDOVER_ENV,
            useValue: {
              userAgent:
                'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0.0.0 Mobile Safari/537.36',
              topLevel: true,
              automated: false,
            },
          },
          { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
        ],
      });
      store.tvs.set([makeTv('tv-1')]);
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      document.body.append(root);
      await render();
    });
    afterEach(() => {
      root.remove();
      history.replaceState(null, '', '/');
    });

    it('takes the first tap on a key, and the second one is for the TV', () => {
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(store.sendKey).not.toHaveBeenCalled();
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('OK');
    });

    it('takes it on the power button too, and never on the menu', async () => {
      menuButton().click();
      await render();
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      byLabel('Desligar a TV').click();
      await render();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(root.querySelector('app-power-sheet')).toBeNull();
    });

    it('takes it with the PC off, before the retry of the keys', () => {
      store.pcOff.set(true);
      okKey().click();
      expect(navigate).toHaveBeenCalledTimes(1);
    });
  });

  it('takes the mark of a browser without the app out of the address, along with an old panel address', async () => {
    fixture.destroy();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: pairApi },
      ],
    });
    const cameBack = vi.spyOn(TestBed.inject(AppHandover), 'cameBack');
    const harness = await RouterTestingHarness.create('/tv?painel=apps&sem-app=1&x=1');
    await harness.fixture.whenStable();
    expect(cameBack).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).url).toBe('/tv?x=1');
  });
});
