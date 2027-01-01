import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { setupHomePage } from './home-page.setup';

describe('HomePage', () => {
  const { climate, KEY, render, titles, PLANNED, WORKING, showSoon, storeAll } = setupHomePage();

  it('shows only the working modules by default: the "em breve" ones stay hidden until the admin releases them', async () => {
    const { el } = await render();
    // Sem PC conectado, o cartão "Conectar o PC" aparece no topo para o dono.
    expect(titles(el)).toEqual(['Conectar o PC', ...WORKING]);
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

  it('does not show TV Livre in the cards or editor, even with an old saved preference', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: 'tv-livre', size: 'small', enabled: true }]));
    const { fixture, el } = await render();
    expect(el.querySelector('article[data-module="tv-livre"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.edit')!.click();
    await fixture.whenStable();
    expect(el.querySelector('app-home-edit-sheet [data-id="tv-livre"]')).toBeNull();
    // O cartão "Conectar o PC" não está na folha de edição.
    expect(el.querySelectorAll('app-home-edit-sheet [data-id]')).toHaveLength(4);
  });

  it('draws the air conditioners only while the module is on, in the cards and in the edit sheet', async () => {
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
    // O que se vê no botão é o nome que o leitor de tela diz.
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      'Abrir Guia',
      'Abrir TV',
      'Abrir Treino',
      'Abrir Compras',
      'Abrir Vídeos',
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
  });

  it('puts no state on the TV card while nobody knows it', async () => {
    const { el } = await render();
    expect(el.querySelector('article[data-module="tv"] .state')).toBeNull();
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

  it('names the cards for a screen reader, with the order action below them', async () => {
    const { el } = await render();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Módulos');
    expect(el.querySelector('.track')?.getAttribute('aria-labelledby')).toBe(
      el.querySelector('h2')?.id,
    );
    expect(el.querySelector('.hint')?.textContent).toContain('Segure um ícone para mover');
    expect(el.querySelector('.hint button.edit')?.textContent?.trim()).toBe('Ordenar');
  });
});
