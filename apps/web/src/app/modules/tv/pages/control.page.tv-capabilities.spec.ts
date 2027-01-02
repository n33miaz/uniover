import { TestBed } from '@angular/core/testing';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { FakeTvStore, makeTv } from '../tv-test-kit';
import { ControlPage } from './control.page';
import { byControlLabel, renderControlPage, setupControlPage } from './control.page-spec-kit';

describe('ControlPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<ControlPage>>;
  let root: HTMLElement;

  const render = () => renderControlPage(fixture);
  const byLabel = (label: string, scope: ParentNode = root) => byControlLabel(root, label, scope);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
  });

  describe('what the TV in use can do', () => {
    const prefs = () => TestBed.inject(TvPrefs);
    const roundLabels = () =>
      [...root.querySelectorAll('.round-grid .round')].map((el) => el.getAttribute('aria-label'));
    const cols = () => root.querySelector('.round-grid')!.getAttribute('data-cols');
    const useTv = (overrides: Parameters<typeof makeTv>[1]) => {
      TestBed.inject(TvSelection).setTvs([makeTv('tv', { isDefault: true, ...overrides })]);
      render();
    };
    // Um agente de antes de declarar teclas: só tem as Entradas, que o contrato antigo já trazia.
    const SAMSUNG = { kind: 'samsung', capabilities: ['tv.remote', 'tv.kind.samsung'] } as const;

    afterEach(() => localStorage.clear());

    it('has no Keyboard button on a TV that does not take text, and the round grid stays whole', () => {
      useTv(SAMSUNG);
      expect(byLabel('Teclado')).toBeNull();
      // O mudo segue sobre o volume; o lugar do Teclado, sobre o canal, fica vazio.
      expect(root.querySelectorAll('.aux-row .aux')).toHaveLength(1);
      expect(roundLabels()).toEqual([
        'Voltar',
        'Início da TV',
        'Configurações da TV',
        'Anterior',
        'Pausar',
        'Próxima',
      ]);
      expect(cols()).toBe('3');
    });

    it('keeps the Keyboard on an Android, whatever else it lacks, and adds nothing to a full grid', () => {
      useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.key.v3', 'tv.key.INPUT'] });
      expect(byLabel('Teclado')).not.toBeNull();
      expect(roundLabels()).toHaveLength(6);
    });

    it('without the media keys the grid is one row of three, on a Samsung too', () => {
      useTv(SAMSUNG);
      prefs().set({ showMedia: false });
      render();
      expect(roundLabels()).toEqual(['Voltar', 'Início da TV', 'Configurações da TV']);
      expect(cols()).toBe('3');
      prefs().set({ pillLayout: 'row' });
      render();
      expect(cols()).toBe('3');
    });

    describe('the gear', () => {
      it('opens the TV settings screen where the agent can (Android TV)', async () => {
        useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'] });
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.openSettings).toHaveBeenCalledExactlyOnceWith('SETTINGS');
        expect(store.sendKey).not.toHaveBeenCalled();
      });

      it('sends the key that opens the settings menu on a Samsung', async () => {
        useTv(SAMSUNG);
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('MENU');
        expect(store.openSettings).not.toHaveBeenCalled();
      });

      it('sends nothing while the remote cannot send', async () => {
        useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'] });
        store.canSend.set(false);
        render();
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.openSettings).not.toHaveBeenCalled();
        expect(byLabel('Configurações da TV').classList.contains('off')).toBe(true);
      });
    });

    describe('extra buttons', () => {
      const FULL_SAMSUNG = {
        kind: 'samsung',
        capabilities: [
          'tv.remote',
          'tv.kind.samsung',
          'tv.key.v3',
          ...['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE', 'PLAY'].map(
            (key) => `tv.key.${key}`,
          ),
        ],
      } as const;
      const extras = () => roundLabels().slice(6);

      it('adds no extra key to the full grid of a Samsung by default', () => {
        useTv(FULL_SAMSUNG);
        expect(extras()).toEqual([]);
        expect(root.querySelectorAll('.round-grid .round')).toHaveLength(6);
      });

      it('shows the keys the person chose, in the grid and by their names, with the row completed', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['GUIDE'] });
        render();
        expect(extras()).toEqual(['Guia', 'Entradas', 'Informações']);
        prefs().set({ extraKeys: ['RED', 'BLUE'] });
        render();
        expect(extras()).toEqual(['Vermelho', 'Azul', 'Entradas']);
        expect(roundLabels().length % 3).toBe(0);
      });

      it('draws a colour key as a coloured disc, an icon key as its icon and the others as a short word', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['RED', 'PLAY', 'TOOLS'] });
        render();
        const faces = [...root.querySelectorAll('.round-grid .round')].slice(6);
        expect(faces[0]!.querySelector('.swatch')?.getAttribute('data-color')).toBe('red');
        expect(faces[1]!.querySelector('app-tv-icon')).not.toBeNull();
        expect(faces[2]!.querySelector('.word')?.textContent).toBe('Ferram.');
      });

      it('sends the extra key the button names', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['GUIDE'] });
        render();
        byLabel('Guia').click();
        expect(store.sendKey).toHaveBeenCalledWith('GUIDE');
      });

      it('keeps every combination of options without an empty cell', () => {
        useTv(FULL_SAMSUNG);
        for (const buttonSize of ['compact', 'comfortable', 'large'] as const) {
          for (const showMedia of [true, false]) {
            for (const pillLayout of ['sides', 'row'] as const) {
              for (const extraKeys of [null, ['BLUE'], ['RED', 'BLUE', 'GUIDE']] as const) {
                prefs().set({ buttonSize, showMedia, pillLayout, extraKeys });
                render();
                const columns = Number(cols());
                expect(roundLabels().length % columns).toBe(0);
              }
            }
          }
        }
      });
    });

    it('does not hide anything while nothing is known about the TV (agent off)', () => {
      useTv({ kind: null, capabilities: [], online: false });
      expect(byLabel('Teclado')).not.toBeNull();
    });
  });
});
