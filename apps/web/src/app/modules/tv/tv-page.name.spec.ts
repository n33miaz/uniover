import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore } from './tv-test-kit';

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
  const titleButton = () => root.querySelector<HTMLButtonElement>('h1 button')!;
  const customizeSheet = () => root.querySelector<HTMLElement>('app-tv-customize-sheet dialog');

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

  describe('name and Personalizar', () => {
    it('shows the nickname the owner chose, trimmed, in place of "TV"', async () => {
      TestBed.inject(TvPrefs).set({ name: '  Sala de estar ' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala de estar');
    });

    it.each([
      ['TV', 'short'],
      ['Sala 1', 'short'],
      ['Sala de TV', 'medium'],
      ['Quarto 12', 'medium'],
      ['Sala de estar', 'long'],
      ['Casa da praia - sala', 'long'],
    ])(
      'sets the size class of "%s" to %s, so the long names shrink instead of being cut',
      async (name, size) => {
        TestBed.inject(TvPrefs).set({ name });
        await render();
        expect(root.querySelector('.name')?.getAttribute('data-size')).toBe(size);
      },
    );

    it('falls back to "TV" when the nickname is empty', async () => {
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      await render();
      TestBed.inject(TvPrefs).set({ name: '   ' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('TV');
    });

    it('names the title button after the nickname and what the touch does', async () => {
      expect(titleButton().getAttribute('aria-label')).toBe('TV, personalizar');
      expect(titleButton().getAttribute('aria-haspopup')).toBe('dialog');
      TestBed.inject(TvPrefs).set({ name: 'Quarto' });
      await render();
      expect(titleButton().getAttribute('aria-label')).toBe('Quarto, personalizar');
      // O texto visível é só o nome: o que o toque faz vai no nome acessível.
      expect(titleButton().textContent?.trim()).toBe('Quarto');
    });

    it('opens the sheet on the title, which has no name field: renaming is in the TV picker', async () => {
      expect(customizeSheet()).toBeNull();
      titleButton().click();
      await render();
      expect(customizeSheet()?.hasAttribute('open')).toBe(true);
      expect(root.querySelector('app-tv-customize-sheet h2')?.textContent).toBe('Personalizar');
      expect(root.querySelector('app-tv-customize-sheet input#tv-custom-name')).toBeNull();
    });

    it('closes with Concluir and gives the focus back to the title', async () => {
      titleButton().focus();
      titleButton().click();
      await render();
      const done = [
        ...root.querySelectorAll<HTMLButtonElement>('app-tv-customize-sheet button'),
      ].find((b) => b.textContent?.trim() === 'Concluir')!;
      done.click();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(document.activeElement).toBe(titleButton());
    });

    it('Esc closes it too, and the nickname stays', async () => {
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      titleButton().click();
      await render();
      customizeSheet()!.dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(customizeSheet()).toBeNull();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala');
    });

    it('keeps failures of the remote off the line while the sheet is open', async () => {
      titleButton().click();
      await render();
      store.notice.set({ kind: 'error', text: 'Falhou.' });
      await render();
      expect(line()).toBeNull();
    });

    it('the controls behind the sheet follow the choices at once', async () => {
      titleButton().click();
      await render();
      const choice = (label: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('app-tv-customize-sheet .choice')].find(
          (b) => b.textContent?.trim() === label,
        )!;
      choice('Grande').click();
      await render();
      expect(
        root
          .querySelector<HTMLElement>('app-tv-control .remote')!
          .style.getPropertyValue('--key-scale'),
      ).toBe('1.15');
    });
  });
});
