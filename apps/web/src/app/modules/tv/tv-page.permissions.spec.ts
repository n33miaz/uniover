import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore } from './tv-test-kit';

describe('TvPage by permission', () => {
  let store: FakeTvStore;
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;

  const ALL = [
    'module:tv',
    'tv:control',
    'tv:power',
    'tv:launch',
    'tv:edit-shortcuts',
    'tv:history',
    'module:training',
  ];
  const grant = (role: 'guest' | 'owner', ...permissions: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role,
      permissions,
    });
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const open = async (role: 'guest' | 'owner', ...permissions: string[]) => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    grant(role, ...permissions);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement as HTMLElement;
    await render();
  };
  const head = () => [...root.querySelectorAll('.head .lead > *, .head .actions > *')];
  /** O ponto de estado é um componente: o rótulo dele é o do botão que ele traz. */
  const labels = () =>
    head().map(
      (el) =>
        el.getAttribute('aria-label') ?? el.querySelector('button')?.getAttribute('aria-label'),
    );
  const STATE = 'Estado do controle: Conectada';
  const titleButton = () => root.querySelector('h1 button');
  const message = () => root.querySelector('app-tv-view-only .message .why')?.textContent?.trim();
  const buttonLabels = () =>
    [...root.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('control only: the whole control and the name opens Personalizar; the menu holds only the options and Personalizar, and power is only the sleep', async () => {
    await open('guest', 'module:tv', 'tv:control');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Apagar a tela da TV']);
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(titleButton()?.getAttribute('aria-label')).toBe('TV, personalizar');
    expect(root.querySelector('app-status-indicator')).not.toBeNull();
    // Os atalhos de cima são figuras (sem tv:launch), e o resto do controle segue inteiro.
    expect(root.querySelectorAll('button.shortcut')).toHaveLength(0);
    expect(root.querySelector('button[aria-label="Mudo"]')).not.toBeNull();
  });

  it('control only: the menu has no Apps row and no panel of options, and the cleaning opens its own confirmation', async () => {
    await open('guest', 'module:tv', 'tv:control');
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!.click();
    await render();
    expect(
      [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Mais botões', 'Personalizar', 'Limpar', 'Conectar nova TV', 'Ajuda']);
    [...root.querySelectorAll<HTMLButtonElement>('app-tv-menu button.tile')]
      .find((row) => row.textContent?.includes('Limpar'))!
      .click();
    await render();
    await render();
    expect(root.querySelector('app-tv-menu')).toBeNull();
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(root.querySelector('app-tv-cleanup-sheet h2')?.textContent).toBe('Limpar a TV?');
  });

  it('launch and edit, no control: the message and the shortcuts, the menu, no power, the name is only text', async () => {
    await open('guest', 'module:tv', 'tv:launch', 'tv:edit-shortcuts');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(root.querySelectorAll('button.shortcut:not(.add)')).toHaveLength(3);
    // O nome é só o nome: sem botão, sem "personalizar" no nome acessível, e a mesma caixa para a altura não mudar.
    expect(titleButton()).toBeNull();
    const h1 = root.querySelector('h1')!;
    expect(h1.textContent?.trim()).toBe('TV');
    expect(h1.querySelector('.title.plain')).not.toBeNull();
    expect(h1.querySelector('[aria-haspopup]')).toBeNull();
  });

  it('view only: the state, the name and a single sentence; nothing to tap but the state dot and the menu', async () => {
    await open('guest', 'module:tv');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(root.querySelectorAll('.shortcut.still')).toHaveLength(3);
    expect(buttonLabels()).toEqual(['Mais opções', 'Estado do controle: Conectada']);
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
  });

  it('everything, as the owner: the same page as always', async () => {
    await open('owner', ...ALL);
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(titleButton()?.getAttribute('aria-label')).toBe('TV, personalizar');
    expect(root.querySelectorAll('button.shortcut:not(.add)')).toHaveLength(3);
  });

  it('the owner whose response carries no list is not locked out of anything', async () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Dono',
      role: 'owner',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement as HTMLElement;
    await render();
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
  });

  it('power alone shows the power button, and the header keeps its three groups', async () => {
    await open('guest', 'module:tv', 'tv:power');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);
    expect(root.querySelector('.head')!.children).toHaveLength(3);
  });

  it('no module:tv: a short sentence instead of the control, no state dot, no Apps, no power', async () => {
    await open('guest', 'module:training');
    expect(root.querySelector('.blocked')?.textContent?.trim()).toBe(
      'Esta conta não tem acesso à TV.',
    );
    expect(root.querySelector('app-tv-control, app-tv-view-only')).toBeNull();
    expect(root.querySelector('app-status-indicator')).toBeNull();
    expect(labels()).toEqual(['Voltar ao Início']);
  });

  it('keeps the header in three groups whatever the buttons, so the name never leaves the middle', async () => {
    for (const permissions of [['module:tv'], ['module:tv', 'tv:control', 'tv:power'], ALL]) {
      TestBed.resetTestingModule();
      await open('guest', ...permissions);
      const header = root.querySelector('.head')!;
      expect([...header.children].map((el) => el.className.split(' ')[0])).toEqual([
        'lead',
        'name',
        'actions',
      ]);
    }
  });

  it('follows the session: the control, power and the menu appear and go away with the permissions', async () => {
    await open('guest', 'module:tv');
    expect(root.querySelector('app-tv-control')).toBeNull();

    grant('guest', 'module:tv', 'tv:control', 'tv:power', 'tv:launch');
    await render();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('app-tv-view-only')).toBeNull();
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE, 'Desligar a TV']);

    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(message()).toBe('Você pode ver a TV, mas não controlá-la.');
    expect(labels()).toEqual(['Voltar ao Início', 'Mais opções', STATE]);
  });

  it('closes a sheet or panel that was open when the permission to use it goes away', async () => {
    await open('guest', ...ALL);
    root.querySelector<HTMLButtonElement>('button[aria-label="Desligar a TV"]')!.click();
    await render();
    expect(root.querySelector('app-power-sheet')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('h1 button')!.click();
    await render();

    grant('guest', 'module:tv', 'tv:launch');
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    expect(root.querySelector('app-tv-customize-sheet')).toBeNull();

    // E não volta sozinho se a permissão voltar.
    grant('guest', ...ALL);
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    expect(root.querySelector('app-tv-customize-sheet')).toBeNull();
  });

  it('closes the keyboard panel when the control goes away', async () => {
    await open('guest', 'module:tv', 'tv:control');
    expect(root.querySelector('button[aria-label="Apps da TV"]')).toBeNull();
    expect(root.querySelector('button[aria-label="Mais opções"]')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('button[aria-label="Teclado"]')!.click();
    await render();
    expect(root.querySelector('app-tv-keyboard')).not.toBeNull();
    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('app-tv-keyboard')).toBeNull();
  });

  it('the reason goes to whoever still has a button that goes dim, and not to a viewer, who has none', async () => {
    await open('guest', 'module:tv', 'tv:control');
    store.canSend.set(false);
    store.disabledReason.set(
      'O computador que controla a TV está desligado, então os botões não funcionam agora.',
    );
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // O desligar apaga sem o controle: o motivo continua à vista.
    grant('guest', 'module:tv', 'tv:power');
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // Os atalhos que abrem apps apagam sem o controle: idem.
    grant('guest', 'module:tv', 'tv:launch');
    await render();
    expect(root.querySelector('.tv-notice.shown')).not.toBeNull();

    // Só ver: nenhum botão para explicar.
    grant('guest', 'module:tv');
    await render();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
    grant('guest', 'module:tv', 'tv:edit-shortcuts');
    await render();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
  });
});
