import { TestBed } from '@angular/core/testing';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TV_SWATCH_COLORS } from '../data/tv-extras';
import { MoreKeysPanel } from './more-keys-panel';

describe('MoreKeysPanel', () => {
  let store: FakeTvStore;
  let root: HTMLElement;
  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button.key')];
  const names = () => buttons().map((button) => button.querySelector('.name')?.textContent?.trim());

  beforeEach(() => {
    localStorage.clear();
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    TestBed.inject(TvSelection).setTvs([
      makeTv('tv', {
        isDefault: true,
        kind: 'samsung',
        capabilities: [
          'tv.remote',
          'tv.kind.samsung',
          'tv.key.v3',
          ...['INPUT', 'GUIDE', 'RED', 'PLAY'].map((key) => `tv.key.${key}`),
        ],
      }),
    ]);
    const fixture = TestBed.createComponent(MoreKeysPanel);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('lists the keys the TV has that the main screen does not show, by name', () => {
    // A grade de seis botões já fecha: nenhum extra vai para a tela principal, então a Fonte também fica aqui.
    expect(names()).toEqual(['Entradas', 'Guia', 'Reproduzir', 'Vermelho']);
    expect(buttons()[3]!.querySelector('.swatch')?.getAttribute('data-color')).toBe('red');
    // Same colour map as the main screen's extra keys.
    expect(
      buttons()[3]!.querySelector<HTMLElement>('.swatch')!.style.getPropertyValue('--swatch'),
    ).toBe(TV_SWATCH_COLORS.red);
    expect(buttons()[2]!.querySelector('app-tv-icon')).not.toBeNull();
    expect(buttons()[1]!.querySelector('.word')?.textContent).toBe('Guia');
  });

  it('reaches every key with Tab, in screen order, named only by its label', () => {
    for (const button of buttons()) {
      // Botão nativo, sem tabindex próprio: a ordem do Tab é a da grade.
      expect(button.type).toBe('button');
      expect(button.disabled).toBe(false);
      expect(button.hasAttribute('tabindex')).toBe(false);
      // O desenho (ícone, cor ou sigla) é escondido do leitor de tela, que ouve só o nome.
      expect(button.querySelector('.face')?.getAttribute('aria-hidden')).toBe('true');
      expect(button.hasAttribute('aria-label')).toBe(false);
    }
  });

  it('sends the key of the button that was tapped', () => {
    buttons()[1]!.click();
    expect(store.sendKey).toHaveBeenCalledWith('GUIDE');
  });
});
