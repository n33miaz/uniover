import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { DeviceAgent, DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';

const PC: DeviceAgent = {
  id: 'a1',
  slug: 'agent:pc-de-casa',
  name: 'PC de casa',
  platform: 'windows',
  createdAt: '2026-10-18T12:00:00Z',
  revoked: false,
  lastSeenAt: '2026-10-19T09:00:00Z',
  connected: true,
  agentVersion: '0.1.0',
  agentBuild: '3f2a9c1d4e5b',
  os: 'Windows 11 (10.0.26200)',
  tvKind: 'android',
  tvHost: '192.168.0.20',
  canReadLogs: true,
  canMaintain: true,
  canRollback: false,
};

describe('DevicesPage', () => {
  const api = {
    list: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    revoke: vi.fn(),
    renameOwn: vi.fn(),
    logs: vi.fn(),
    maintain: vi.fn(),
    alerts: vi.fn(),
    markAlertSeen: vi.fn(),
    tvs: vi.fn(),
    beacons: vi.fn(),
  };

  beforeEach(() => {
    api.logs
      .mockReset()
      .mockResolvedValue({ text: 'linha 1\nlinha 2', lines: 2, truncated: false, at: 'x' });
    api.maintain.mockReset().mockResolvedValue(undefined);
    api.alerts.mockReset().mockResolvedValue([]);
    api.markAlertSeen.mockReset().mockResolvedValue(undefined);
    api.tvs.mockReset().mockResolvedValue([]);
    api.beacons.mockReset().mockResolvedValue([]);
    api.list.mockReset().mockResolvedValue([PC]);
    api.approve.mockReset().mockResolvedValue(undefined);
    api.deny.mockReset().mockResolvedValue(undefined);
    api.revoke.mockReset().mockResolvedValue(undefined);
    api.renameOwn.mockReset().mockResolvedValue('Sala');
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: DevicesApi, useValue: api },
        // A folha de aprovação lista as pessoas para "Para Quem é a TV".
        { provide: AuthApi, useValue: { guests: vi.fn().mockResolvedValue([]) } },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('token') },
        },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(DevicesPage);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = (text: string | RegExp) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? ''),
      )!;
    return { fixture, el, button };
  }

  describe('alerts and organization', () => {
    it('shows an unseen outage and dismisses only that alert', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'o1',
          agentId: 'a1',
          agentName: 'PC de casa',
          detectedAt: '2026-10-27T12:00:00Z',
          lastSeenAt: '2026-10-27T11:50:00Z',
          recoveredAt: null,
        },
      ]);
      const { fixture, el, button } = await render();
      expect(el.querySelector('.alert')?.textContent).toContain('PC de casa está sem sinal');
      expect(el.querySelector('.alert')?.classList.contains('warn')).toBe(true);
      button('Dispensar').click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(api.markAlertSeen).toHaveBeenCalledWith('o1');
      expect(el.querySelector('.alert')).toBeNull();
    });

    it('keeps the alert, ready to try again, when it cannot be dismissed', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'o1',
          agentId: 'a1',
          agentName: 'PC de casa',
          detectedAt: '2026-10-27T12:00:00Z',
          recoveredAt: null,
        },
      ]);
      api.markAlertSeen.mockRejectedValue(new HttpErrorResponse({ status: 500 }));
      const { fixture, el, button } = await render();
      button('Dispensar').click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('.message.bad')?.textContent).toContain(
        'Não foi possível dispensar o aviso agora.',
      );
      expect(el.querySelectorAll('.alert')).toHaveLength(1);
      expect(button('Dispensar').disabled).toBe(false);
    });

    it('keeps the other alert visible when one is dismissed', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'o1',
          agentId: 'a1',
          agentName: 'PC da sala',
          detectedAt: '2026-10-27T12:00:00Z',
          lastSeenAt: null,
          recoveredAt: null,
        },
        {
          id: 'o2',
          agentId: 'a2',
          agentName: 'Notebook',
          detectedAt: '2026-10-27T12:05:00Z',
          lastSeenAt: null,
          recoveredAt: null,
        },
      ]);
      const { fixture, el } = await render();
      el.querySelector<HTMLButtonElement>('.alert button')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelectorAll('.alert')).toHaveLength(1);
      expect(el.querySelector('.alert')?.textContent).toContain('Notebook');
    });

    it('says when the computer is back', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'o1',
          agentId: 'a1',
          agentName: 'PC de casa',
          detectedAt: '2026-10-27T12:00:00Z',
          lastSeenAt: null,
          recoveredAt: '2026-10-27T12:20:00Z',
        },
      ]);
      const { el } = await render();
      expect(el.querySelector('.alert')?.textContent).toContain('PC de casa voltou');
      expect(el.querySelector('.alert')?.classList.contains('ok')).toBe(true);
    });

    it('shows an update failure as a warning that names the computer and dismisses it', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'u1',
          agentId: 'a1',
          agentName: 'PC da sala',
          detectedAt: '2026-10-27T12:00:00Z',
          lastSeenAt: null,
          recoveredAt: null,
          kind: 'update_failed',
          detail: 'não atualizei agora: sem rede',
        },
      ]);
      const { fixture, el, button } = await render();
      const alert = el.querySelector('.alert');
      expect(alert?.querySelector('strong')?.textContent).toBe('Falha de Atualização');
      expect(alert?.textContent).toContain('PC da sala, em ');
      expect(alert?.textContent).not.toContain('sem sinal');
      expect(alert?.classList.contains('warn')).toBe(true);
      button('Dispensar').click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(api.markAlertSeen).toHaveBeenCalledWith('u1');
      expect(el.querySelector('.alert')).toBeNull();
    });

    it('treats an alert without a kind as an outage (older API)', async () => {
      api.alerts.mockResolvedValue([
        {
          id: 'o1',
          agentId: 'a1',
          agentName: 'PC de casa',
          detectedAt: '2026-10-27T12:00:00Z',
          lastSeenAt: null,
          recoveredAt: null,
        },
      ]);
      const { el } = await render();
      expect(el.querySelector('.alert')?.textContent).toContain('PC de casa está sem sinal');
    });

    it('keeps the list when the alerts or the TVs cannot be read', async () => {
      api.alerts.mockRejectedValue(new Error('x'));
      api.tvs.mockRejectedValue(new Error('x'));
      const { el } = await render();
      expect(el.querySelector('.alert')).toBeNull();
      expect(el.querySelector('.tv-list')).toBeNull();
      expect(el.querySelectorAll('.item')).toHaveLength(1);
    });

    it('lists the TVs with their computer and state, apart from the computers', async () => {
      api.tvs.mockResolvedValue([
        { id: 't1', name: 'TV da sala', agentSlug: PC.slug, online: true },
        { id: 't2', name: 'TV do quarto', agentSlug: null, online: false },
      ]);
      const { el } = await render();
      const rows = Array.from(el.querySelectorAll('.tv-item')).map((row) => row.textContent);
      expect(rows[0]).toContain('TV da sala');
      expect(rows[0]).toContain('Computador: PC de casa');
      expect(rows[0]).toContain('Online');
      expect(rows[1]).toContain('Sem computador');
      expect(rows[1]).toContain('Sem Conexão');
    });

    it('never says a TV has no computer before the computers are read', async () => {
      const tv = { id: 't1', name: 'TV da sala', agentSlug: PC.slug, online: true };
      api.tvs.mockResolvedValue([tv]);
      api.list.mockReturnValue(new Promise(() => undefined));
      const waiting = await render();
      expect(waiting.el.querySelector('.tv-list')).toBeNull();

      api.list.mockRejectedValue(new Error('x'));
      const failed = await render();
      expect(failed.el.querySelector('.tv-item')?.textContent).toContain('TV da sala');
      expect(failed.el.textContent).not.toContain('Sem computador');
    });

    it('keeps the main actions apart from the dangerous ones', async () => {
      const { el } = await render();
      const main = Array.from(el.querySelectorAll('.actions.main button')).map((b) =>
        b.textContent?.trim(),
      );
      const danger = Array.from(el.querySelectorAll('.danger-zone button')).map((b) =>
        b.textContent?.trim(),
      );
      expect(main).toEqual(['Ver Registro', 'Atualizar Agora']);
      expect(danger).toEqual(['Reiniciar o Programa', 'Tirar o Acesso']);
    });

    it('has no back link of its own: the header arrow is the only one', async () => {
      const { el } = await render();
      expect(el.querySelector('.back')).toBeNull();
    });
  });
});
