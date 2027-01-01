import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { setupHomePage } from './home-page.setup';

describe('HomePage', () => {
  const { status, setPc, ACCOUNT, KEY, render, titles, showSoon } = setupHomePage();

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
      pcs: { online: 0, total: 0 },
      tvs: { online: 0, total: 1 },
    });
    const { el } = await render();
    const dot = el.querySelector('.agent-status');
    expect(dot?.getAttribute('aria-label')).toBe('Nenhuma TV conectada');
    expect(el.querySelector('.agent-alert')).toBeNull();
    expect(el.querySelector('.hero-settings')).not.toBeNull();
  });

  it('shows the icon to a guest who has only a PC', async () => {
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'convidado@exemplo.com',
      displayName: 'Convidado',
      role: 'guest',
      permissions: ['module:pc'],
    });
    setPc(true);
    status.set({ ...status(), agent: 'online', agentLinked: true, pcs: { online: 1, total: 1 } });
    const { el } = await render();
    expect(el.querySelector('.agent-status')?.getAttribute('aria-label')).toBe(
      '1 computador conectado',
    );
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
      expect(el.querySelectorAll('.track > .slot')).toHaveLength(expected.length);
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
});
