import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ModulePrefs, modulePrefsStorageKey } from '../../core/modules/module-prefs';
import { ModuleDefinition, ModuleRegistry } from '../../core/modules/module-registry';
import { PcAvailability, PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { ClockService } from '../../core/time/clock.service';
import { HomePage, dayPartFor, firstNameOf, greetingFor } from './home-page';

describe('firstNameOf', () => {
  it.each([
    ['Neemias Cormino Manso', 'Neemias'],
    ['  Ana   Paula ', 'Ana'],
    ['Raphael', 'Raphael'],
    ['', null],
    ['   ', null],
    [null, null],
  ])('%j gives %j', (name, expected) => expect(firstNameOf(name)).toBe(expected));
});

describe('greetingFor', () => {
  it.each([
    [5, 'Bom dia'],
    [11, 'Bom dia'],
    [12, 'Boa tarde'],
    [17, 'Boa tarde'],
    [18, 'Boa noite'],
    [3, 'Boa noite'],
  ])('at %i o clock says %s', (hour, expected) => expect(greetingFor(hour)).toBe(expected));
});

describe('dayPartFor', () => {
  it.each([
    [4, 'evening'],
    [5, 'morning'],
    [11, 'morning'],
    [12, 'afternoon'],
    [17, 'afternoon'],
    [18, 'evening'],
  ])('at %i o clock is %s', (hour, expected) => expect(dayPartFor(hour)).toBe(expected));
});

describe('HomePage', () => {
  const status = signal<HomeStatus>({
    userName: null,
    agent: 'unknown',
    watcher: 'unknown',
    serviceDown: false,
    agentLinked: null,
  });
  const loading = signal(false);
  /**
   * O estado do PC é o da API: aqui um dublê, para o cartão do Controle do PC ser provado em todos os estados. `null` é "a API
   * ainda não respondeu".
   */
  const pcStatus = signal<PcStatus | null>(null);
  const setPc = (available: boolean | null) =>
    pcStatus.set(
      available === null
        ? null
        : { available, online: available, apps: [], capabilities: [], volume: null },
    );
  const pcRefresh = vi.fn(() => Promise.resolve(true));
  const release = vi.fn();
  /** The air conditioners: off, as in a house whose API answers 404. */
  const climate = { available: signal(false), ask: vi.fn(() => Promise.resolve()) };
  const watch = vi.fn(() => release);
  /** A escolha da Início é guardada por conta: a do dono que usa a tela nestes testes. */
  const ACCOUNT = 'conta-dono';
  const KEY = modulePrefsStorageKey(ACCOUNT);

  afterEach(() => {
    // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
    localStorage.clear();
  });

  beforeEach(() => {
    localStorage.clear();
    status.set({
      userName: null,
      agent: 'unknown',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: null,
    });
    loading.set(false);
    // Por padrão a casa já respondeu que não tem computador com o controle ligado.
    setPc(false);
    pcRefresh.mockClear();
    climate.available.set(false);
    climate.ask.mockClear();
    release.mockClear();
    watch.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HomeStatusPort, useValue: { status, loading, watch } },
        { provide: PcAvailability, useValue: { status: pcStatus, refresh: pcRefresh } },
        { provide: ClimateAvailability, useValue: climate },
      ],
    });
    TestBed.inject(ClockService).now.set(new Date('2026-10-18T09:30:00'));
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const titles = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
  const PLANNED = [
    'Saúde e Eventos',
    'Monitor dos Serviços',
    'Rede da Casa',
    'Backup de Fotos',
    'Avisos',
    'PC',
  ];
  const WORKING = ['TV', 'Treino', 'Compras', 'Vídeos'];
  /** O administrador libera estes "em breve" para a Início (por padrão nenhum aparece). */
  const showSoon = (
    ids: readonly string[] = ['health', 'monitor', 'network', 'backup', 'notifications', 'pc'],
  ) => TestBed.inject(ModulePrefs).soonVisible.set(ids);
  /** Preferência guardada com todos os módulos do catálogo, ligados ou desligados, na ordem do catálogo. */
  const storeAll = (enabled: (id: string) => boolean) =>
    localStorage.setItem(
      KEY,
      JSON.stringify(
        TestBed.inject(ModuleRegistry).modules.map((m) => ({
          id: m.id,
          size: m.defaultSize,
          enabled: enabled(m.id),
        })),
      ),
    );

  it('greets by the time of day without the clock', async () => {
    const { el } = await render();
    expect(el.querySelector('h1')?.textContent).toBe('Bom dia');
    expect(el.querySelector('.time')).toBeNull();
    status.set({ ...status(), userName: 'Neemias Cormino Manso' });
    TestBed.inject(ClockService).now.set(new Date('2026-10-18T20:00:00'));
    expect((await render()).el.querySelector('h1')?.textContent).toBe('Boa noite, Neemias');
  });

  it('keeps the mark in the corner while the state is not known, with the look of connecting', async () => {
    const { el } = await render();
    expect(el.querySelector('.chips')).toBeNull();
    const mark = el.querySelector<HTMLElement>('.agent-status.connecting')!;
    expect(mark.getAttribute('aria-label')).toBe('Conectando ao computador');
    expect(mark.getAttribute('data-state')).toBe('unknown');
  });

  it('shows the current agent state in the accessible indicator', async () => {
    status.set({ ...status(), agent: 'online' });
    const online = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(online.classList.contains('ok')).toBe(true);
    expect(online.getAttribute('aria-label')).toBe('Computador ligado');

    status.set({ ...status(), agent: 'offline' });
    const offline = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(offline.classList.contains('warn')).toBe(true);
    expect(offline.getAttribute('aria-label')).toBe('Computador desligado');
    expect(offline.getAttribute('data-state')).toBe('error');

    status.set({ ...status(), agent: 'unknown', serviceDown: true });
    const unavailable = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(unavailable.getAttribute('data-state')).toBe('reconnecting');
    expect(unavailable.classList.contains('warn')).toBe(true);
    expect(unavailable.getAttribute('aria-label')).toBe('Computador sem resposta');
  });

  it('asks the status to follow the house while on screen and lets go when it leaves', async () => {
    const { fixture } = await render();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    fixture.destroy();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('shows only the working modules by default: the "em breve" ones stay hidden until the admin releases them', async () => {
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo para o dono.
    expect(titles(el)).toEqual(['Conectar o PC', ...WORKING]);
    expect(el.querySelectorAll('li.widget.wide')).toHaveLength(0);
    expect(el.querySelectorAll('app-home-soon-badge')).toHaveLength(0);
  });

  it('shows the released "em breve" modules after the working ones, in order', async () => {
    showSoon();
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo.
    expect(titles(el)).toEqual(['Conectar o PC', ...WORKING, ...PLANNED]);
  });

  it('shows only the "em breve" modules the admin released', async () => {
    showSoon(['backup', 'health']);
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo.
    expect(titles(el)).toEqual(['Conectar o PC', ...WORKING, 'Saúde e Eventos', 'Backup de Fotos']);
  });

  it('puts the working modules first even when a saved order put a planned one on top', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { id: 'health', size: 'small', enabled: true },
        { id: 'training', size: 'small', enabled: true },
        { id: 'tv', size: 'small', enabled: true },
      ]),
    );
    showSoon(['health']);
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo.
    expect(titles(el)).toEqual([
      'Conectar o PC',
      'Treino',
      'TV',
      'Compras',
      'Vídeos',
      'Saúde e Eventos',
    ]);
  });

  it('never lets the edit sheet show or switch on a "em breve" module the admin did not release', async () => {
    const { fixture, el } = await render();
    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    // O cartão "Conectar o PC" não aparece na folha de edição (não é configurável pelo usuário).
    expect(
      Array.from(el.querySelectorAll('app-home-edit-sheet [data-id]')).map((row) =>
        row.getAttribute('data-id'),
      ),
    ).toEqual(['tv', 'training', 'shopping', 'videos']);
  });

  it('does not show TV Livre in the grid or editor, even with an old saved preference', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: 'tv-livre', size: 'small', enabled: true }]));
    const { fixture, el } = await render();
    expect(el.querySelector('article[data-module="tv-livre"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    expect(el.querySelector('app-home-edit-sheet [data-id="tv-livre"]')).toBeNull();
    // O cartão "Conectar o PC" não está na folha de edição.
    expect(el.querySelectorAll('app-home-edit-sheet [data-id]')).toHaveLength(4);
  });

  it('draws the air conditioners only while the module is on, in the grid and in the edit sheet', async () => {
    showSoon(['climate']);
    const { fixture, el } = await render();
    expect(el.querySelector('[data-module="climate"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    expect(el.querySelector('app-home-edit-sheet [data-id="climate"]')).toBeNull();

    climate.available.set(true);
    await fixture.whenStable();
    expect(el.querySelector('[data-module="climate"] h3')?.textContent).toBe('Ar');
    expect(el.querySelector('[data-module="climate"] a')?.getAttribute('href')).toBe('/ar');
    expect(el.querySelector('app-home-edit-sheet [data-id="climate"]')).not.toBeNull();
  });

  it('asks about the air conditioners only with a session, and only for who may use them', async () => {
    const session = TestBed.inject(SessionState);
    const { fixture } = await render();
    expect(climate.ask).not.toHaveBeenCalled();
    session.setToken('token', 900);
    await fixture.whenStable();
    expect(climate.ask).toHaveBeenCalled();

    fixture.destroy();
    climate.ask.mockClear();
    session.setUser({
      id: 'convidado',
      email: 'convidado@example.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:tv'],
    });
    await render();
    expect(climate.ask).not.toHaveBeenCalled();
  });

  it('links only the modules that have a screen', async () => {
    const { el } = await render();
    const links = Array.from(el.querySelectorAll<HTMLAnchorElement>('article a'));
    // Inclui "Conectar o PC" (vai para /conectar, a mesma página da aba PC) e "Vídeos" (vai para /videos).
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/conectar',
      '/tv',
      '/treino',
      '/compras',
      '/videos',
    ]);
    // O nome acessível leva a ação junto do nome que se vê.
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual([
      'Conectar o PC: Abrir guia',
      'TV: Abrir controle',
      'Treino: Ver treino',
      'Compras: Abrir compras',
      'Vídeos: Abrir caixa',
    ]);
    expect(el.querySelectorAll('article .card-action')).toHaveLength(0);
    expect(el.querySelector('article[data-module="tv"] app-home-soon-badge')).toBeNull();
  });

  it('shows a planned module as a dashed card: the label under the name says Em Breve, nothing to tap or focus', async () => {
    showSoon();
    const { el } = await render();
    const planned = Array.from(el.querySelectorAll<HTMLElement>('article.card.planned'));
    expect(planned.map((card) => card.querySelector('h3')?.textContent?.trim())).toEqual(PLANNED);
    for (const card of planned) {
      const id = card.dataset['module'];
      expect(card.querySelector('app-home-soon-badge')?.textContent?.trim(), id).toBe('Em Breve');
      // O rótulo vem logo depois do nome, dentro do cartão; não há mais selo no canto.
      expect(card.querySelector('h3 + app-home-soon-badge'), id).not.toBeNull();
      expect(card.querySelector('.badges'), id).toBeNull();
      // O cartão não é ação: nada que receba foco, nada que seja link ou botão, nada que aperte ao toque.
      expect(
        card.querySelector('a, button, [tabindex], [role="link"], [role="button"]'),
        id,
      ).toBeNull();
      expect(card.classList.contains('ui-press'), id).toBe(false);
    }
    // Treino já abre: sem o rótulo "Em Breve" e com a ação do cartão levando à tela.
    const training = el.querySelector('article[data-module="training"]')!;
    expect(training.classList.contains('planned')).toBe(false);
    expect(training.querySelector('app-home-soon-badge')).toBeNull();
    expect(training.querySelector('a.card-link')?.getAttribute('href')).toBe('/treino');
  });

  it('removes descriptions and keeps the Em Breve label inside its card without adding a second control', async () => {
    showSoon();
    const { el } = await render();
    expect(el.querySelectorAll('article app-home-soon-badge')).toHaveLength(PLANNED.length);
    expect(el.querySelectorAll('article .desc')).toHaveLength(0);
    for (const label of Array.from(el.querySelectorAll('app-home-soon-badge'))) {
      expect(label.parentElement?.matches('article.card.planned')).toBe(true);
    }
    expect(el.querySelectorAll('article .card-action')).toHaveLength(0);
    // 5 cartões clicáveis: Conectar o PC, TV, Treino, Compras, Vídeos.
    expect(el.querySelectorAll('article a.card-link')).toHaveLength(5);
  });

  it('hides a module that was turned off', async () => {
    storeAll((id) => id !== 'tv');
    showSoon();
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo.
    expect(titles(el)).toEqual(['Conectar o PC', 'Treino', 'Compras', 'Vídeos', ...PLANNED]);
  });

  it('hides a planned module that was turned off', async () => {
    storeAll((id) => id !== 'network');
    showSoon();
    expect(titles((await render()).el)).not.toContain('Rede da Casa');
  });

  it('still reads a preference saved before the planned modules existed', async () => {
    // Só TV e Treino, como um aparelho antigo guardou: os planejados entram no fim, ligados.
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { id: 'training', size: 'wide', enabled: true },
        { id: 'tv', size: 'small', enabled: true },
      ]),
    );
    showSoon();
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo.
    expect(titles(el)).toEqual(['Conectar o PC', 'Treino', 'TV', 'Compras', 'Vídeos', ...PLANNED]);
    expect(
      el
        .querySelector('article[data-module="training"]')
        ?.parentElement?.classList.contains('wide'),
    ).toBe(false);
    expect(
      el.querySelector('article[data-module="tv"]')?.parentElement?.classList.contains('wide'),
    ).toBe(false);
  });

  it('shows only the state dot of the agent, never a badge about another computer', async () => {
    status.set({
      userName: null,
      agent: 'offline',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
    });
    const { el } = await render();
    expect(el.querySelector('.agent-alert')).toBeNull();
    expect(el.querySelector<HTMLElement>('.agent-status')?.getAttribute('aria-label')).toBe(
      'Computador desligado',
    );
  });

  it('shows no dot at all when the account has no agent linked', async () => {
    status.set({
      userName: null,
      agent: 'unknown',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: false,
    });
    const { el } = await render();
    expect(el.querySelector('.agent-status')).toBeNull();
  });

  it('pulses the dot while the state is still being read, and stops once it is known', async () => {
    status.set({
      userName: null,
      agent: 'unknown',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: null,
    });
    loading.set(true);
    const { el, fixture } = await render();
    expect(el.querySelector('.agent-status.connecting')).not.toBeNull();
    loading.set(false);
    status.set({
      userName: null,
      agent: 'online',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
    });
    fixture.detectChanges();
    expect(el.querySelector('.agent-status.connecting')).toBeNull();
    expect(el.querySelector('.agent-status.ok')).not.toBeNull();
  });

  it('centers the brand in its own top bar and puts Configurações beside it', async () => {
    const { el } = await render();
    const topbar = el.querySelector<HTMLElement>('.home-topbar')!;
    const brand = topbar.querySelector<HTMLElement>('.brand')!;
    expect(brand.textContent?.trim()).toBe('UniOver');
    expect(brand.parentElement).toBe(topbar);
    expect(topbar.querySelector('.agent-slot')).not.toBeNull();
    expect(el.querySelector<HTMLAnchorElement>('.hero-settings')?.getAttribute('href')).toBe(
      '/ajustes',
    );
    expect(el.querySelector('.hero-settings')?.getAttribute('aria-label')).toBe('Configurações');
    expect(el.querySelector('.shortcuts')).toBeNull();
  });

  it('draws a different scene for each part of the day behind the greeting', async () => {
    const scene = async (hour: number) => {
      TestBed.inject(ClockService).now.set(
        new Date(`2026-10-18T${String(hour).padStart(2, '0')}:00:00`),
      );
      const { el } = await render();
      return Array.from(el.querySelectorAll('.hero app-home-glyph.scene path'))
        .map((path) => path.getAttribute('d'))
        .join('|');
    };
    const drawings = [await scene(9), await scene(14), await scene(21)];
    expect(drawings.every((drawing) => drawing.length > 0)).toBe(true);
    expect(new Set(drawings).size).toBe(3);
  });

  it('does not put a live state on the TV card', async () => {
    const { el } = await render();
    expect(el.querySelector('article[data-module="tv"]')?.textContent?.trim()).toBe('TV');
  });

  it('keeps Configurações no cartão também para convidado', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await render();
    expect(el.querySelector<HTMLAnchorElement>('.hero-settings')?.getAttribute('href')).toBe(
      '/ajustes',
    );
    expect(el.querySelector('.shortcuts')).toBeNull();
  });

  it('mostra ao convidado com a TV a bolinha do agente dele, e nada sobre computadores de outras pessoas', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:tv'],
    });
    status.set({
      userName: null,
      agent: 'offline',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
    });
    const { el } = await render();
    const dot = el.querySelector('.agent-status');
    expect(dot?.getAttribute('aria-label')).toBe('Computador desligado');
    expect(el.querySelector('.agent-alert')).toBeNull();
    expect(el.querySelector('.hero-settings')).not.toBeNull();
  });

  it('não mostra a bolinha do agente ao convidado sem a TV', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:training'],
    });
    status.set({
      userName: null,
      agent: 'online',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
    });
    const { el } = await render();
    expect(el.querySelector('.agent-status')).toBeNull();
    expect(el.querySelector('.agent-alert')).toBeNull();
  });

  it('shows a guest only the released modules by default, and the "em breve" ones the admin chose after them', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:training'],
    });
    const { fixture, el } = await render();
    expect(titles(el)).toEqual(['Treino']);
    expect(el.querySelector('.shortcuts')).toBeNull();
    expect(el.querySelector('.agent-status')).toBeNull();
    expect(el.querySelector('.grid')?.classList.contains('guest-grid')).toBe(true);
    showSoon(['pc', 'network', 'backup']);
    await fixture.whenStable();
    expect(titles(el)).toEqual(['Treino', 'Rede da Casa', 'Backup de Fotos', 'PC']);
    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    expect(el.querySelectorAll('app-home-edit-sheet [data-id]')).toHaveLength(4);
  });

  it.each([
    ['known', ['module:tv', 'module:training', 'module:videos'], ['Treino', 'TV']],
    ['not known', undefined, []],
  ])(
    'leaves no trace of Vídeos in the arrangement a guest saved, with the permissions %s',
    async (_case, permissions, expected) => {
      setPc(true);
      const saved = ['videos', 'training', 'tv'].map((id) => ({
        id,
        size: 'small',
        enabled: true,
      }));
      localStorage.setItem(KEY, JSON.stringify(saved));
      TestBed.inject(SessionState).setUser({
        id: ACCOUNT,
        email: 'convidado@exemplo.com',
        displayName: 'Convidado',
        role: 'guest',
        permissions,
      });
      const { fixture, el } = await render();
      expect(titles(el)).toEqual(expected);
      expect(el.querySelectorAll('.grid > .widget')).toHaveLength(expected.length);
      const edit = el.querySelector<HTMLButtonElement>('button.edit, .empty-action');
      edit?.click();
      await fixture.whenStable();
      expect(el.querySelector('app-home-edit-sheet [data-id="videos"]')).toBeNull();
    },
  );

  it('shows the Compras card only to a guest who has its permission', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:shopping'],
    });
    const { el } = await render();
    expect(titles(el)).toContain('Compras');
    expect(titles(el)).not.toContain('Treino');
    expect(
      el.querySelector('article[data-module="shopping"] a.card-link')?.getAttribute('href'),
    ).toBe('/compras');
  });

  it('marca o último cartão ímpar, em uso ou Em breve, para centralizar', async () => {
    // Com PC conectado, o cartão "Conectar o PC" some e só TV fica (ímpar -> centralizado).
    setPc(true);
    storeAll((id) => id === 'tv');
    const owner = await render();
    const ownerLast = owner.el.querySelector<HTMLElement>('article[data-module="tv"]')!;
    expect(ownerLast.parentElement?.classList.contains('centered-last')).toBe(true);
    expect(ownerLast.classList.contains('planned')).toBe(false);

    TestBed.inject(SessionState).setUser({
      id: 'conta-convidado',
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: [],
    });
    showSoon(['pc', 'network', 'backup']);
    const guest = await render();
    const guestLast = guest.el.querySelector<HTMLElement>('article[data-module="pc"]')!;
    expect(guestLast.parentElement?.classList.contains('centered-last')).toBe(true);
    expect(guestLast.classList.contains('planned')).toBe(true);
  });

  it('troca os espaços reservados pelo conteúdo sem apagar a grade já disponível', async () => {
    loading.set(true);
    const { el } = await render();
    expect(el.querySelectorAll('.hero .ui-skeleton')).toHaveLength(2);
    // Conectar o PC, TV, Treino, Compras, Vídeos = 5 cartões.
    expect(el.querySelectorAll('article.card')).toHaveLength(5);
    loading.set(false);
    expect((await render()).el.querySelectorAll('.hero .ui-skeleton')).toHaveLength(0);
  });

  it('hides every module icon from screen readers without rendering descriptions', async () => {
    const { el } = await render();
    for (const svg of Array.from(el.querySelectorAll('article svg'))) {
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }
    expect(el.querySelectorAll('article .desc')).toHaveLength(0);
  });

  it('draws an app icon of its own for every module, planned ones included', async () => {
    showSoon();
    const { el } = await render();
    const icons = Array.from(el.querySelectorAll('article app-module-app-icon.ico'));
    // 5 ativos (Conectar o PC, TV, Treino, Compras, Vídeos) + 6 planejados = 11 cartões.
    // Mas "Conectar o PC" e "Controle do PC" usam o mesmo ícone 'desktop', então 10 desenhos únicos.
    expect(icons).toHaveLength(11);
    const drawings = icons.map((icon) =>
      Array.from(icon.querySelectorAll('svg path'))
        .map((path) => path.getAttribute('d'))
        .join('|'),
    );
    expect(drawings.every((drawing) => drawing.length > 0)).toBe(true);
    expect(new Set(drawings).size).toBe(10);
  });

  it('shows a friendly empty state when every module is hidden, and it opens the editor', async () => {
    // Com PC conectado, o cartão "Conectar o PC" some e a grade fica vazia.
    setPc(true);
    storeAll(() => false);
    const { fixture, el } = await render();
    expect(el.querySelectorAll('article.card')).toHaveLength(0);
    expect(el.querySelector('.empty')?.textContent).toContain('Nenhum Módulo na Início');
    // The button is the way: no sentence sends the person to another one.
    expect(el.querySelector('.empty')?.textContent).not.toContain('Use Editar');
    el.querySelector<HTMLButtonElement>('.empty-action')!.click();
    await fixture.whenStable();
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });

  it('opens the edit sheet, where each change is valid at once, with Concluir and with Esc', async () => {
    // Com PC conectado, o cartão "Conectar o PC" some, mas "Controle do PC" aparece.
    setPc(true);
    const { fixture, el } = await render();
    const press = async (selector: string, index = 0) => {
      el.querySelectorAll<HTMLButtonElement>(selector)[index].click();
      await fixture.whenStable();
    };

    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    await press('button.edit');
    const sheet = el.querySelector<HTMLDialogElement>('dialog')!;
    expect(sheet.hasAttribute('open')).toBe(true);
    expect(sheet.querySelector('.done')?.textContent?.trim()).toBe('Concluir');

    await press('.moves .down'); // desce a TV
    // A Início já mudou, atrás da folha aberta. Com PC conectado, "Controle do PC" aparece na grade.
    expect(titles(el)).toEqual(['Treino', 'TV', 'Compras', 'Vídeos', 'PC']);
    expect(JSON.parse(localStorage.getItem(KEY)!)[0].id).toBe('training');
    expect(el.querySelector('app-home-edit-sheet')).not.toBeNull();
    sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    expect(titles(el)).toEqual(['Treino', 'TV', 'Compras', 'Vídeos', 'PC']);

    await press('button.edit');
    await press('.restore');
    await press('.done'); // Concluir
    expect(el.querySelector('app-home-edit-sheet')).toBeNull();
    expect(titles(el)).toEqual([...WORKING, 'PC']);
  });

  it('saving the sheet keeps the choice of a module it does not show', async () => {
    // Sem a resposta do PC o módulo fica fora da folha.
    setPc(null);
    const [tv, ...rest] = TestBed.inject(ModuleRegistry).modules.map((m) => m.id);
    const order = [tv, 'pc', ...rest.filter((id) => id !== 'pc')];
    localStorage.setItem(
      KEY,
      JSON.stringify(order.map((id) => ({ id, size: 'small', enabled: id !== 'pc' }))),
    );
    const { fixture, el } = await render();

    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    el.querySelector<HTMLInputElement>('.show input')!.click();
    await fixture.whenStable();

    const saved = JSON.parse(localStorage.getItem(KEY)!) as { id: string; enabled: boolean }[];
    expect(saved).toHaveLength(order.length);
    expect(saved[0]).toMatchObject({ id: tv, enabled: false });
    expect(saved[1]).toMatchObject({ id: 'pc', enabled: false });
  });

  it('titles the modules like the other sections of the app, with the edit beside it', async () => {
    const { el } = await render();
    const head = el.querySelector('.section-head')!;
    expect(head.querySelector('h2.ui-section-label')?.textContent?.trim()).toBe('Módulos');
    expect(head.querySelector('button.edit')?.textContent?.trim()).toBe('Editar');
  });

  describe('a catalog with incomplete modules', () => {
    const module = (id: string, extra: Partial<ModuleDefinition> = {}): ModuleDefinition => ({
      id,
      title: `Module ${id}`,
      description: '',
      icon: 'bag',
      status: 'available',
      defaultSize: 'small',
      ...extra,
    });

    async function renderCatalog(...modules: ModuleDefinition[]) {
      setPc(true);
      Object.assign(TestBed.inject(ModuleRegistry), { modules });
      return (await render()).el;
    }

    it('names the link after the module alone when it has no action', async () => {
      const el = await renderCatalog(module('plain', { route: '/plain' }));
      const link = el.querySelector('article[data-module="plain"] a.card-link')!;
      expect(link.getAttribute('href')).toBe('/plain');
      expect(link.getAttribute('aria-label')).toBe('Module plain');
    });

    it('draws a working module without a path as a card that opens nothing, and not as "Em Breve"', async () => {
      const el = await renderCatalog(module('screenless', { actionLabel: 'Open' }));
      const card = el.querySelector('article[data-module="screenless"]')!;
      expect(card.querySelector('h3')?.textContent?.trim()).toBe('Module screenless');
      expect(card.querySelector('a, button')).toBeNull();
      expect(card.classList.contains('ui-press')).toBe(false);
      expect(card.querySelector('app-home-soon-badge')).toBeNull();
    });

    it('hides the agent mark when the catalog has no TV', async () => {
      status.set({ ...status(), agent: 'online', agentLinked: true });
      const el = await renderCatalog(module('plain', { route: '/plain' }));
      expect(el.querySelector('.agent-status')).toBeNull();
    });
  });

  describe('the PC control card', () => {
    const card = (el: HTMLElement) => el.querySelector<HTMLElement>('article[data-module="pc"]')!;
    const refresh = pcRefresh;
    const memory = (account: string) => `uniover.home.pc.v1.${account}`;

    it('asks the API whether the house has a PC with the control on when the owner opens the Início', async () => {
      await render();
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('stays out of the grid when the house has no PC, and is a planned card only if the admin released it', async () => {
      const { el } = await render();
      expect(card(el)).toBeNull();
      showSoon(['pc']);
      const released = await render();
      expect(card(released.el).classList.contains('planned')).toBe(true);
      expect(card(released.el).querySelector('app-home-soon-badge')?.textContent?.trim()).toBe(
        'Em Breve',
      );
      expect(card(released.el).querySelector('a')).toBeNull();
    });

    it('does not draw the card at all (neither active nor planned) while nothing is known, even if released', async () => {
      setPc(null);
      showSoon(['pc']);
      // A leitura segue em andamento (servidor acordando): nem resposta, nem falha.
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { el } = await render();
      expect(card(el)).toBeNull();
      // Sem PC conhecido, o cartão "Conectar o PC" NÃO aparece (só aparece quando available === false).
      expect(titles(el)).toEqual(WORKING);
    });

    it('draws the card as it is from the first render when this account remembers the last answer', async () => {
      setPc(null);
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      localStorage.setItem(memory(ACCOUNT), 'yes');
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(false);
      expect(card(el).querySelector('app-home-soon-badge')).toBeNull();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      // O cartão ativo entra junto dos que funcionam, antes de qualquer "em breve".
      // WORKING agora inclui 'Vídeos'.
      expect(titles(el)).toEqual([...WORKING, 'PC']);
    });

    it('never shows the card as planned between the remembered "yes" and the API answer', async () => {
      setPc(null);
      showSoon(['pc']);
      localStorage.setItem(memory(ACCOUNT), 'yes');
      pcRefresh.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
      const { fixture, el } = await render();
      const looks = [card(el).className];
      setPc(true);
      await fixture.whenStable();
      looks.push(card(el).className);
      for (const look of looks) expect(look).not.toContain('planned');
    });

    it('lets the API answer win over what was remembered', async () => {
      localStorage.setItem(memory(ACCOUNT), 'yes');
      setPc(false);
      showSoon(['pc']);
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(true);
    });

    it('remembers the answer once the API gives it, per account', async () => {
      setPc(null);
      pcRefresh.mockImplementationOnce(() => {
        setPc(true);
        return Promise.resolve(true);
      });
      await render();
      expect(localStorage.getItem(memory(ACCOUNT))).toBe('yes');
      expect(localStorage.getItem(memory('outra-conta'))).toBeNull();
    });

    it('falls back to "em breve" when the first read ends without an answer and nothing was remembered (no computer is invented)', async () => {
      setPc(null);
      showSoon(['pc']);
      pcRefresh.mockImplementationOnce(() => Promise.resolve(false));
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(true);
      expect(card(el).querySelector('a')).toBeNull();
      expect(localStorage.getItem(memory(ACCOUNT))).toBeNull();
    });

    it('keeps the remembered "yes" when the read ends without an answer', async () => {
      setPc(null);
      localStorage.setItem(memory(ACCOUNT), 'yes');
      pcRefresh.mockImplementationOnce(() => Promise.resolve(false));
      const { el } = await render();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      expect(localStorage.getItem(memory(ACCOUNT))).toBe('yes');
    });

    it('stops being "Em Breve" and opens the module once a PC with the control is known', async () => {
      setPc(true);
      const { el } = await render();
      expect(card(el).classList.contains('planned')).toBe(false);
      expect(card(el).querySelector('app-home-soon-badge')).toBeNull();
      const link = card(el).querySelector('a.card-link')!;
      expect(link.getAttribute('href')).toBe('/pc');
      expect(link.getAttribute('aria-label')).toBe('PC: Abrir controle');
    });

    it('follows the PC as it appears while the screen is open', async () => {
      const { fixture, el } = await render();
      expect(card(el)).toBeNull();
      setPc(true);
      await fixture.whenStable();
      expect(card(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
    });

    it('does not ask a guest who cannot use the module, forgets what it remembered, and keeps the planned card for them', async () => {
      localStorage.setItem(memory('guest'), 'yes');
      showSoon(['pc']);
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:training'],
      });
      const { el } = await render();
      expect(refresh).not.toHaveBeenCalled();
      expect(card(el).classList.contains('planned')).toBe(true);
      expect(localStorage.getItem(memory('guest'))).toBeNull();
    });

    it('lets a guest who was granted the module use it, and hides the open module from one who was not', async () => {
      setPc(true);
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:pc'],
      });
      const granted = await render();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(card(granted.el).querySelector('a.card-link')?.getAttribute('href')).toBe('/pc');
      granted.fixture.destroy();

      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:training'],
      });
      const refused = await render();
      // Mesmo que o estado diga "disponível", o módulo aberto só aparece a quem tem a permissão.
      expect(card(refused.el)).toBeNull();
    });
  });

  describe('the Connect PC card', () => {
    const connectCard = (el: HTMLElement) =>
      el.querySelector<HTMLElement>('article[data-module="connect-pc"]')!;

    it('appears at the top when the owner has no PC connected', async () => {
      // Dono sem PC: o cartão "Conectar o PC" aparece no topo.
      const { el } = await render();
      expect(connectCard(el)).not.toBeNull();
      expect(connectCard(el).querySelector('h3')?.textContent?.trim()).toBe('Conectar o PC');
      expect(connectCard(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/conectar');
      // É o primeiro cartão da grade.
      const firstCard = el.querySelector<HTMLElement>('article.card');
      expect(firstCard?.dataset['module']).toBe('connect-pc');
    });

    it('disappears when a PC is connected', async () => {
      setPc(true);
      const { el } = await render();
      // Com PC conectado, o cartão "Conectar o PC" some.
      expect(connectCard(el)).toBeNull();
      // O módulo "Controle do PC" aparece no lugar dele (como módulo ativo).
      const pcCard = el.querySelector<HTMLElement>('article[data-module="pc"]')!;
      expect(pcCard).not.toBeNull();
      expect(pcCard.classList.contains('planned')).toBe(false);
    });

    it('does not appear for a guest without PC permission', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:training'],
      });
      const { el } = await render();
      // Convidado sem permissão de PC não vê o cartão "Conectar o PC".
      expect(connectCard(el)).toBeNull();
    });

    it('appears for a guest with PC permission when no PC is connected', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:pc'],
      });
      const { el } = await render();
      // Convidado com permissão de PC vê o cartão "Conectar o PC" quando não há PC.
      expect(connectCard(el)).not.toBeNull();
      expect(connectCard(el).querySelector('a.card-link')?.getAttribute('href')).toBe('/conectar');
    });

    it('names the home PC on the same network, so the second person is not left with only the install guide', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'alice',
        email: 'a@exemplo.com',
        displayName: 'Alice',
        role: 'guest',
        permissions: ['module:pc'],
      });
      pcStatus.set({
        available: false,
        online: false,
        apps: [],
        capabilities: [],
        volume: null,
        nearby: ['PC da sala'],
      });
      const { el } = await render();
      const text = connectCard(el).textContent ?? '';
      expect(text).toContain('PC da sala');
      expect(text).toContain('outra conta');
    });
  });

  describe('the Videos module in the catalog', () => {
    it('appears in the working modules list by default', async () => {
      const { el } = await render();
      const videosCard = el.querySelector<HTMLElement>('article[data-module="videos"]')!;
      expect(videosCard).not.toBeNull();
      expect(videosCard.querySelector('h3')?.textContent?.trim()).toBe('Vídeos');
      expect(videosCard.querySelector('a.card-link')?.getAttribute('href')).toBe('/videos');
      expect(videosCard.querySelector('app-home-soon-badge')).toBeNull();
      expect(videosCard.classList.contains('planned')).toBe(false);
    });

    it('has its own app icon', async () => {
      const { el } = await render();
      const videosIcon = el.querySelector('article[data-module="videos"] app-module-app-icon.ico')!;
      expect(videosIcon).not.toBeNull();
      // O ícone de vídeo tem seu próprio desenho (não cai no glifo genérico).
      const paths = videosIcon.querySelectorAll('svg path');
      expect(paths.length).toBeGreaterThan(0);
    });

    it('appears in the edit sheet and can be toggled', async () => {
      const { fixture, el } = await render();
      el.querySelector<HTMLButtonElement>('button.edit')!.click();
      await fixture.whenStable();
      // O módulo Vídeos está na folha de edição.
      const videosRow = el.querySelector('app-home-edit-sheet [data-id="videos"]')!;
      expect(videosRow).not.toBeNull();
      // Pode ser desligado.
      const checkbox = videosRow.querySelector<HTMLInputElement>('.show input')!;
      expect(checkbox.checked).toBe(true);
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change'));
      await fixture.whenStable();
      el.querySelector<HTMLButtonElement>('.done')!.click();
      await fixture.whenStable();
      // Após desligar, o cartão some da grade.
      expect(el.querySelector('article[data-module="videos"]')).toBeNull();
    });

    it('does not appear for a guest who only has the TV', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'guest',
        email: 'g@exemplo.com',
        displayName: 'Raphael',
        role: 'guest',
        permissions: ['module:tv'],
      });
      const { el } = await render();
      expect(el.querySelector('article[data-module="tv"]')).not.toBeNull();
      expect(el.querySelector('article[data-module="videos"]')).toBeNull();
    });
  });
});
