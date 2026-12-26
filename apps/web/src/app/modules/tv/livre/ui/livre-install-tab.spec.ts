import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LivreAction, TvLivreStore } from '../data/livre-store';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from '../data/livre-types';
import { LivreInstallTab } from './livre-install-tab';

const FACTORY = 'com.exemplo.fabrica';

function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: '1.0.0',
    publishedVersion: null,
    isHome: false,
    factoryLauncher: null,
    disabledPackages: [],
    apps: [],
    stateAt: '2026-10-31T12:00:00Z',
    config: DEFAULT_LIVRE_CONFIG,
    hasPhoto: false,
    revision: 0,
    extended: false,
    launcherLevel: null,
    applyDeferred: false,
    notice: null,
    ...overrides,
  };
}

describe('LivreInstallTab', () => {
  const store = {
    view: signal<TvLivreView | null>(view()),
    busy: signal<LivreAction | null>(null),
    canUse: signal(true),
    updateAvailable: signal(false),
    restoreVisible: signal(true),
    install: vi.fn(),
    update: vi.fn(),
    setHome: vi.fn(),
    refresh: vi.fn(),
    restore: vi.fn(),
  };
  let fixture: ComponentFixture<LivreInstallTab>;
  let el: HTMLElement;

  beforeEach(() => {
    store.view.set(view());
    store.busy.set(null);
    store.canUse.set(true);
    store.updateAvailable.set(false);
    store.restoreVisible.set(true);
    for (const action of [
      store.install,
      store.update,
      store.setHome,
      store.refresh,
      store.restore,
    ]) {
      action.mockReset();
    }
    TestBed.configureTestingModule({ providers: [{ provide: TvLivreStore, useValue: store }] });
  });

  afterEach(() => el.remove());

  async function render(overrides: Partial<TvLivreView> = {}): Promise<void> {
    store.view.set(view(overrides));
    fixture = TestBed.createComponent(LivreInstallTab);
    el = fixture.nativeElement as HTMLElement;
    // Focus only works on elements attached to the document.
    document.body.append(el);
    await settle();
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    TestBed.tick();
  }

  const q = <T extends Element = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const button = (label: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
  const option = () => q<HTMLInputElement>('.option input');

  it('draws nothing for a TV that is not compatible', async () => {
    await render({ supported: false });
    expect(el.children).toHaveLength(0);
  });

  it('hides the version of a TV without the TV Livre', async () => {
    await render({ installed: false, version: '1.0.0' });
    expect(q('.status').textContent).not.toContain('Versão');
  });

  it('shows when the state was read, and nothing for a missing or unreadable date', async () => {
    await render();
    expect(q('.refresh .hint').textContent).toMatch(/Estado das \d{2}:\d{2}/);

    for (const stateAt of [null, 'ontem']) {
      store.view.set(view({ stateAt }));
      await settle();
      expect(el.querySelector('.refresh .hint')).toBeNull();
    }
  });

  it('updates, not installs, when there is a newer version, as the main action', async () => {
    store.updateAvailable.set(true);
    await render();
    expect(q('.status').textContent).toContain('Há versão nova');
    expect(button('Atualizar').classList).toContain('primary');
    expect(button('Usar Como Tela Inicial').classList).toContain('secondary');

    button('Atualizar').click();
    expect(store.update).toHaveBeenCalledTimes(1);
    expect(store.install).not.toHaveBeenCalled();
  });

  it('turns every action off while the TV cannot be used', async () => {
    store.canUse.set(false);
    await render();
    for (const label of ['Verificar', 'Atualizar', 'Usar Como Tela Inicial']) {
      expect(button(label).disabled).toBe(true);
    }
    expect(button('Voltar ao Original').disabled).toBe(true);
    expect(option().disabled).toBe(true);
  });

  it.each<[LivreAction, string]>([
    ['refresh', 'Verificar'],
    ['install', 'Atualizar'],
    ['update', 'Atualizar'],
    ['set-home', 'Usar Como Tela Inicial'],
    ['restore', 'Voltar ao Original'],
  ])('marks only the button of the running %s as busy', async (action, label) => {
    store.busy.set(action);
    await render();
    const busy = [...el.querySelectorAll('button[aria-busy="true"]')];
    expect(busy).toEqual([button(label)]);
    expect(el.querySelectorAll('.ui-spinner')).toHaveLength(1);
    expect([...el.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
  });

  it('sends the factory option as it is left after being turned on and off again', async () => {
    await render();
    option().click();
    option().click();
    button('Usar Como Tela Inicial').click();
    expect(store.setHome).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([
    ['there is no factory launcher', null, [FACTORY]],
    ['only another package is disabled', `${FACTORY}/.Home`, ['com.exemplo.outro']],
  ])('says the factory screen stays on when %s', async (_, factoryLauncher, disabledPackages) => {
    await render({ isHome: true, factoryLauncher, disabledPackages });
    expect(option().checked).toBe(false);
    expect(q('.option .hint').textContent).toContain('continua ativa');
  });

  it('reads a factory launcher given as a package alone', async () => {
    await render({ factoryLauncher: FACTORY, disabledPackages: [FACTORY] });
    expect(option().checked).toBe(true);
    // Not the home screen yet: the hint still explains when the option applies.
    expect(q('.option .hint').textContent).toContain('só é aplicada ao tocar');
  });

  it('leaves out the way back when the store does not offer it', async () => {
    store.restoreVisible.set(false);
    await render();
    expect(el.querySelector('.restore')).toBeNull();
  });

  it('moves the focus to Cancelar on asking, and back to the button on giving up', async () => {
    await render();
    button('Voltar ao Original').click();
    await settle();
    expect(document.activeElement).toBe(button('Cancelar'));

    button('Cancelar').click();
    await settle();
    expect(document.activeElement).toBe(button('Voltar ao Original'));
    expect(store.restore).not.toHaveBeenCalled();
  });

  it('does not let the confirmation through once the TV is busy', async () => {
    await render();
    button('Voltar ao Original').click();
    await settle();
    store.busy.set('refresh');
    await settle();

    expect(button('Voltar ao Original').disabled).toBe(true);
    button('Voltar ao Original').click();
    expect(store.restore).not.toHaveBeenCalled();
    expect(button('Cancelar').disabled).toBe(false);
  });
});
