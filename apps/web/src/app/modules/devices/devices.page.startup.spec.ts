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

  describe('startup line', () => {
    const OFF: DeviceAgent = { ...PC, connected: false, lastSeenAt: '2026-10-19T09:00:00Z' };
    const NO_REJECTION = { rejectReason: null, rejectedAt: null };

    it('says why a disconnected computer could not start', async () => {
      api.list.mockResolvedValue([OFF]);
      api.beacons.mockResolvedValue([
        {
          agentId: 'a1',
          stage: 'child_spawn',
          code: 'blocked_av',
          at: '2026-10-20T09:00:00Z',
          ...NO_REJECTION,
        },
      ]);
      const { el } = await render();
      const line = el.querySelector('.startup')!;
      expect(line.textContent).toContain('Não conseguiu iniciar: o antivírus bloqueou');
      expect(line.textContent).toContain('não verificado');
      expect(line.classList.contains('bad')).toBe(true);
      expect(line.querySelector('.startup-mark')?.textContent).toBe('!');
    });

    it('says "Credencial recusada" when the server refused the connection', async () => {
      api.list.mockResolvedValue([OFF]);
      api.beacons.mockResolvedValue([
        {
          agentId: 'a1',
          stage: null,
          code: null,
          at: null,
          rejectReason: 'invalid_token',
          rejectedAt: '2026-10-20T09:00:00Z',
        },
      ]);
      const { el } = await render();
      expect(el.querySelector('.startup')?.textContent).toContain('Credencial recusada');
      expect(el.querySelector('.connection')?.textContent).toContain('Sem contato desde');
    });

    it('stays quiet for a connected computer and for one without clues', async () => {
      api.beacons.mockResolvedValue([
        {
          agentId: 'a1',
          stage: 'child_spawn',
          code: 'crash_loop',
          at: '2026-10-20T09:00:00Z',
          ...NO_REJECTION,
        },
      ]);
      const connected = await render();
      expect(connected.el.querySelector('.startup')).toBeNull();
      connected.fixture.destroy();

      api.list.mockResolvedValue([OFF]);
      api.beacons.mockResolvedValue([]);
      const quiet = await render();
      expect(quiet.el.querySelector('.startup')).toBeNull();
    });

    it('says "connected, but refused" for a connected computer whose hello was refused', async () => {
      // O hello recusado nasce depois da conexão e antes da última mensagem: a hora da recusa é anterior ao último contato.
      api.list.mockResolvedValue([{ ...PC, lastSeenAt: '2026-10-20T10:00:00Z' }]);
      api.beacons.mockResolvedValue([
        {
          agentId: 'a1',
          stage: null,
          code: null,
          at: null,
          rejectReason: 'protocol',
          rejectedAt: '2026-10-20T09:00:00Z',
        },
      ]);
      const { el } = await render();
      expect(el.querySelector('.connection')?.textContent).toContain('Conectado agora');
      const line = el.querySelector('.startup')!;
      expect(line.textContent).toContain('Conectado, mas a versão do programa foi recusada');
      expect(line.getAttribute('role')).toBeNull();
      // Vem do hub, com o agente autenticado: não leva o selo de não verificado.
      expect(line.textContent).not.toContain('não verificado');
    });

    it('keeps the list when the clues cannot be read', async () => {
      api.list.mockResolvedValue([OFF]);
      api.beacons.mockRejectedValue(new Error('403'));
      const { el } = await render();
      expect(el.querySelector('.name')?.textContent).toBe('PC de casa');
      expect(el.querySelector('.startup')).toBeNull();
    });

    it('ignores a clue older than the last contact', async () => {
      api.list.mockResolvedValue([OFF]);
      api.beacons.mockResolvedValue([
        {
          agentId: 'a1',
          stage: 'child_spawn',
          code: 'crash_loop',
          at: '2026-10-10T09:00:00Z',
          ...NO_REJECTION,
        },
      ]);
      const { el } = await render();
      expect(el.querySelector('.startup')).toBeNull();
    });
  });
});
