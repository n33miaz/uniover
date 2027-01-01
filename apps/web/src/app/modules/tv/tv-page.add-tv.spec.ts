import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvSelection } from './data/tv-selection';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  /** The one notice line, only while it has something to say. */
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;
  const dialogs = () => [...root.querySelectorAll<HTMLDialogElement>('app-tv-panel dialog')];
  /** Os três pontos do cabeçalho abrem o menu; o Apps da TV é uma linha dele. */
  const menuButton = () =>
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!;
  const menuRow = (name: string) =>
    [
      ...root.querySelectorAll<HTMLButtonElement>(
        'app-tv-menu button.ui-row, app-tv-menu button.tile',
      ),
    ].find((row) => row.textContent?.includes(name))!;
  const titleButton = () => root.querySelector<HTMLButtonElement>('h1 button')!;

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    const pairApi = {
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

  describe('several TVs', () => {
    const CASA = makeTv('casa', { name: 'Casa', isDefault: true });
    const AMIGO = makeTv('amigo', { name: 'Raphael', kind: 'samsung' });
    const showTvs = async (list = [CASA, AMIGO]) => {
      store.tvs.set(list);
      const selection = TestBed.inject(TvSelection);
      selection.setTvs(list);
      // O store de mentira troca a TV dele; a escolha de verdade (nome, preferências) é a do TvSelection.
      store.selectTv.mockImplementation((id) => selection.select(id));
      await render();
    };
    const switchSheet = () => root.querySelector<HTMLElement>('app-tv-switcher');

    describe('connecting a new TV', () => {
      const addFlow = () => root.querySelector<HTMLElement>('app-tv-add-flow');
      const addButton = () =>
        root.querySelector<HTMLButtonElement>('app-tv-switcher button.ui-btn.add')!;
      const openAddFlow = async () => {
        await showTvs();
        titleButton().click();
        await render();
        addButton().click();
        await render();
        await render();
      };
      const becomeGuest = () => {
        const user = TestBed.inject(SessionState).user()!;
        TestBed.inject(SessionState).setUser({ ...user, role: 'guest' });
      };

      it('lets an owner with a single TV connect the second one from the menu', async () => {
        await showTvs([CASA]);
        expect(root.querySelector('h1 .chevron')).toBeNull();
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        await render();
        await render();
        expect(addFlow()).not.toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');

        root.querySelector<HTMLButtonElement>('app-tv-panel button[aria-label="Fechar"]')?.click();
        await render();
        await render();
        await showTvs([CASA, AMIGO]);
        expect(root.querySelector('h1 .chevron')).not.toBeNull();
      });

      it('opens the add flow for a guest without a PC of its own, from the menu', async () => {
        await showTvs([CASA]);
        becomeGuest();
        await render();
        await render();
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        await render();
        await render();
        expect(addFlow()).not.toBeNull();
      });

      it('closes the add flow when another account takes the session', async () => {
        await openAddFlow();
        const user = TestBed.inject(SessionState).user()!;
        TestBed.inject(SessionState).setUser({ ...user, id: 'outra-conta' });
        await render();
        expect(addFlow()).toBeNull();
        expect(dialogs()).toHaveLength(0);
      });

      it('does not open the add flow when the TV list empties while the menu closes', async () => {
        await showTvs([CASA]);
        menuButton().click();
        await render();
        menuRow('Conectar nova TV').click();
        store.tvs.set([]);
        store.status.set('unconfigured');
        await render();
        await render();
        expect(addFlow()).toBeNull();
      });

      it('replaces the TV sheet with the add flow', async () => {
        await openAddFlow();
        expect(switchSheet()).toBeNull();
        expect(addFlow()).not.toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');
      });

      it('lets the add flow speak the failure while it is open', async () => {
        await openAddFlow();
        store.notice.set({ kind: 'error', text: 'A TV não respondeu a tempo.' });
        await render();
        expect(label()).toBe('Toque de Novo');
        expect(root.querySelector('app-tv-panel [role="alert"]')?.textContent?.trim()).toBe(
          'A TV não respondeu a tempo.',
        );
      });

      it('closes the add flow when the account stops being the owner', async () => {
        await openAddFlow();
        becomeGuest();
        await render();
        expect(addFlow()).toBeNull();
        expect(dialogs()).toHaveLength(0);
      });

      describe('with the exit animation on', () => {
        const tick = async (ms = 0) => {
          fixture.detectChanges();
          await vi.advanceTimersByTimeAsync(ms);
          fixture.detectChanges();
        };

        beforeEach(() => {
          Object.defineProperty(window, 'matchMedia', {
            value: () => ({ matches: false }),
            configurable: true,
          });
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        });

        afterEach(() => {
          vi.useRealTimers();
          Reflect.deleteProperty(window, 'matchMedia');
        });

        it('opens the add flow only after the TV sheet has left: one modal at a time', async () => {
          await showTvs();
          titleButton().click();
          await tick();
          addButton().click();
          await tick();
          expect(dialogs()).toHaveLength(1);
          expect(dialogs()[0].classList.contains('leaving')).toBe(true);
          expect(addFlow()).toBeNull();

          await tick(300);
          await tick();
          expect(switchSheet()).toBeNull();
          expect(dialogs()).toHaveLength(1);
          expect(addFlow()).not.toBeNull();
        });

        it('does not open the add flow if the account stopped being the owner during the exit', async () => {
          await showTvs();
          titleButton().click();
          await tick();
          addButton().click();
          await tick();
          becomeGuest();
          await tick(300);
          await tick();
          expect(addFlow()).toBeNull();
          expect(dialogs()).toHaveLength(0);
        });
      });
    });
  });

  it('opens "Conectar nova TV" when the address asks to choose a TV, and cleans the address', async () => {
    TestBed.inject(SessionState).setUser({
      id: 'tv-page-user',
      email: 'tv@example.com',
      displayName: 'TV',
      role: 'owner',
      permissions: ['module:tv', 'tv:control'],
    });
    await render();
    const router = TestBed.inject(Router);
    await router.navigate([], { queryParams: { escolher: 'casa' } });
    await render();
    await render();
    expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');
    expect(router.url).not.toContain('escolher');
  });
});
