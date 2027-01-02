import { TestBed } from '@angular/core/testing';
import { ClockService } from '../../core/time/clock.service';
import { TvIcon } from '../../shared/ui/tv-icon';
import { setupHomePage } from './home-page.setup';

describe('HomePage', () => {
  const { status, loading, release, watch, render } = setupHomePage();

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
    expect(mark.getAttribute('aria-label')).toBe(
      'Estado dos computadores e TVs ainda não conhecido',
    );
    expect(mark.getAttribute('data-state')).toBe('unknown');
  });

  it('shows the current agent state in the accessible indicator', async () => {
    status.set({
      ...status(),
      agent: 'online',
      pcs: { online: 1, total: 2 },
      tvs: { online: 2, total: 2 },
    });
    const online = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(online.classList.contains('ok')).toBe(true);
    expect(online.getAttribute('aria-label')).toBe('1 computador e 2 TVs conectados');

    status.set({
      ...status(),
      agent: 'offline',
      pcs: { online: 0, total: 2 },
      tvs: { online: 0, total: 2 },
    });
    const offline = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(offline.classList.contains('warn')).toBe(true);
    expect(offline.getAttribute('aria-label')).toBe('Nenhum computador ou TV conectado');
    expect(offline.getAttribute('data-state')).toBe('error');

    status.set({ ...status(), agent: 'unknown', serviceDown: true });
    const unavailable = (await render()).el.querySelector<HTMLElement>('.agent-status')!;
    expect(unavailable.getAttribute('data-state')).toBe('reconnecting');
    expect(unavailable.classList.contains('warn')).toBe(true);
    expect(unavailable.getAttribute('aria-label')).toBe('Serviço sem resposta');
  });

  it('asks the status to follow the house while on screen and lets go when it leaves', async () => {
    const { fixture } = await render();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    fixture.destroy();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('shows only the state dot of the agent, never a badge about another computer', async () => {
    status.set({
      userName: null,
      agent: 'offline',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
      pcs: { online: 0, total: 1 },
      tvs: { online: 0, total: 0 },
    });
    const { el } = await render();
    expect(el.querySelector('.agent-alert')).toBeNull();
    expect(el.querySelector<HTMLElement>('.agent-status')?.getAttribute('aria-label')).toBe(
      'Nenhum computador conectado',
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

  it('draws the settings icon of the TV remote', async () => {
    const { el } = await render();
    const remote = TestBed.createComponent(TvIcon);
    remote.componentRef.setInput('name', 'gear');
    await remote.whenStable();
    const paths = (root: Element) =>
      Array.from(root.querySelectorAll('path'), (path) => path.getAttribute('d'));

    expect(paths(el.querySelector('.hero-settings')!)).toEqual(paths(remote.nativeElement));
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
});
