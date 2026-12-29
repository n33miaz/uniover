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
    return { fixture, el };
  }

  describe('presence service', () => {
    afterEach(() => vi.useRealTimers());

    const presence = (session: string, agent: string): NonNullable<DeviceAgent['presence']> => ({
      session,
      agent,
      serviceVersion: '0.80.0',
      reportedAt: '2026-12-04T09:29:50Z',
    });

    it('says the computer is on without a session while the program is off', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      api.list.mockResolvedValue([
        {
          ...PC,
          connected: false,
          bootedAt: '2026-12-04T07:30:00Z',
          presence: presence('none', 'stopped'),
        },
      ]);
      const { el } = await render();
      const connection = el.querySelector('.connection');
      expect(connection?.textContent?.trim()).toBe('Ligado, sem sessão');
      expect(connection?.classList.contains('warn')).toBe(true);
      expect(connection?.classList.contains('bad')).toBe(false);
      expect(el.querySelector('.uptime')?.textContent).toContain('Ligado há 2 h');
    });

    it('tells a locked screen from an open session with the program closed or offline', async () => {
      api.list.mockResolvedValue([
        { ...PC, id: 'a1', connected: false, presence: presence('locked', 'running') },
        {
          ...PC,
          id: 'a2',
          slug: 'agent:outro',
          connected: false,
          presence: presence('open', 'stopped'),
        },
        {
          ...PC,
          id: 'a3',
          slug: 'agent:terceiro',
          connected: false,
          presence: presence('open', 'running'),
        },
      ]);
      const { el } = await render();
      const lines = Array.from(el.querySelectorAll('.connection')).map((line) =>
        line.textContent?.trim(),
      );
      expect(lines).toEqual([
        'Ligado, tela bloqueada',
        'Ligado, programa fechado',
        'Ligado, programa sem conexão',
      ]);
    });

    it('does not call an unknown program state closed', async () => {
      api.list.mockResolvedValue([
        { ...PC, connected: false, presence: presence('open', 'unknown') },
      ]);
      const { el } = await render();
      expect(el.querySelector('.connection')?.textContent?.trim()).toBe(
        'Ligado, estado do programa desconhecido',
      );
    });

    it('keeps "connected" when the program itself is online', async () => {
      api.list.mockResolvedValue([{ ...PC, presence: presence('open', 'running') }]);
      const { el } = await render();
      const connection = el.querySelector('.connection');
      expect(connection?.textContent?.trim()).toBe('Conectado agora');
      expect(connection?.classList.contains('ok')).toBe(true);
    });

    it('says the last contact once: in the summary, or on a line when the summary cannot', async () => {
      api.list.mockResolvedValue([
        PC,
        { ...PC, id: 'a2', connected: false },
        { ...PC, id: 'a3', connected: false, presence: presence('locked', 'running') },
        { ...PC, id: 'a4', revoked: true, connected: false },
      ]);
      const { el } = await render();
      const lines = [...el.querySelectorAll('.item')].map(
        (item) => !!item.querySelector('.last-seen'),
      );
      expect(lines).toEqual([false, false, true, true]);
      // O estado normal não ganha selo: só o que foge dele.
      expect([...el.querySelectorAll('.head .chip')].map((chip) => chip.textContent)).toEqual([
        'Sem acesso',
      ]);
    });

    it('falls back to the last contact without the presence service', async () => {
      api.list.mockResolvedValue([{ ...PC, connected: false, presence: null, bootedAt: null }]);
      const { el } = await render();
      const connection = el.querySelector('.connection');
      expect(connection?.textContent).toContain('Sem contato desde');
      expect(connection?.classList.contains('bad')).toBe(true);
    });
  });
});
