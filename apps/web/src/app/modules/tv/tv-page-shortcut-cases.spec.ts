import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { createFakeTvStore, FakeTvStore, makeShortcut } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, dialogs } = tvPageActions(() => ({ fixture, root }));
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;

  beforeEach(async () => {
    ({ store, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);
  describe('suggested shortcuts', () => {
    const tapSuggestion = async (name: string) => {
      root.querySelector<HTMLButtonElement>(`.shortcut.suggestion[aria-label="${name}"]`)!.click();
      await render();
    };

    beforeEach(async () => {
      // A faixa só é medida depois de desenhada, e o jsdom não faz layout: a medida vem do dublê, e a tela nasce de novo.
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
      fixture.destroy();
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      // A TV informou estes apps, nenhum no controle: as sugestões saem daqui.
      store.shortcuts.set([
        makeShortcut(1, { package: 'com.exemplo.radio', tvLabel: 'Rádio', enabled: false }),
        makeShortcut(2, { package: 'com.netflix.ninja', tvLabel: 'Netflix', enabled: false }),
        makeShortcut(3, {
          package: 'com.google.android.youtube.tv',
          tvLabel: 'YouTube',
          enabled: false,
        }),
        makeShortcut(4, { package: 'com.wbd.stream', tvLabel: 'Max', enabled: false }),
      ]);
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: TvStore, useValue: store }],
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

    afterEach(() => vi.restoreAllMocks());

    it('a tap opens the panel of that suggestion, which Remover closes and remembers', async () => {
      await tapSuggestion('Sugestão: Netflix');
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Netflix');
      expect(root.querySelector('app-tv-suggestion')).not.toBeNull();

      [...root.querySelectorAll<HTMLButtonElement>('app-tv-suggestion button')]
        .find((b) => b.textContent?.trim() === 'Remover sugestão')!
        .click();
      await render();
      expect(root.querySelector('app-tv-panel')).toBeNull();
      expect(root.querySelector('.shortcut.suggestion[aria-label="Sugestão: Netflix"]')).toBeNull();
      expect(TestBed.inject(TvPrefs).dismissedSuggestions()).toEqual(['com.netflix.ninja']);
    });

    it('offers the installed apps, well-known brands first', () => {
      const offered = [...root.querySelectorAll('.shortcut.suggestion')].map((el) =>
        el.getAttribute('aria-label'),
      );
      expect(offered).toEqual([
        'Sugestão: YouTube',
        'Sugestão: Netflix',
        'Sugestão: Max',
        'Sugestão: Rádio',
      ]);
    });

    it('choosing another app closes the suggestion first and then opens the picker, one modal at a time', async () => {
      await tapSuggestion('Sugestão: YouTube');
      [...root.querySelectorAll<HTMLButtonElement>('app-tv-suggestion button')]
        .find((b) => b.textContent?.trim() === 'Escolher outro app')!
        .click();
      await render();
      await render();
      expect(root.querySelector('app-tv-suggestion')).toBeNull();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
      const names = [...root.querySelectorAll('app-tv-apps-modal .row .name')].map((el) =>
        el.textContent?.trim(),
      );
      expect(names).toContain('Max');
      root
        .querySelector<HTMLInputElement>('app-tv-apps-modal input[aria-label="Mostrar Max"]')!
        .click();
      await render();
      await render();
      expect(store.setShortcutEnabled).toHaveBeenCalledWith('s4', true);
      // O modal fica aberto: dá para ocultar e mostrar outros apps seguidos; quem fecha é o botão do painel.
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
    });

    it('shows a failure above the suggestion, as for any panel', async () => {
      await tapSuggestion('Sugestão: Max');
      store.notice.set({ kind: 'error', text: 'Falhou.' });
      await render();
      expect(label()).toBe('Toque de Novo');
    });
  });
});
