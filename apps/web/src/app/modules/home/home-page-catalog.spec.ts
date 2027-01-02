import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { setupHomePage } from './home-page.setup';

describe('HomePage', () => {
  const { pcStatus, setPc, render } = setupHomePage();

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
