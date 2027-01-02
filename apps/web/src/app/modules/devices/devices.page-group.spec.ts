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

  describe('silent refresh', () => {
    const OFF: DeviceAgent = { ...PC, connected: false, bootedAt: null };
    const BACK: DeviceAgent = { ...PC, bootedAt: '2026-12-04T09:29:00Z' };
    let visibility: DocumentVisibilityState;

    beforeEach(() => {
      visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', {
        get: () => visibility,
        configurable: true,
      });
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      api.list.mockResolvedValueOnce([OFF]).mockResolvedValue([BACK]);
    });

    afterEach(() => {
      Reflect.deleteProperty(document, 'visibilityState');
      vi.useRealTimers();
    });

    async function pass(fixture: { whenStable(): Promise<unknown> }, ms = 30_000) {
      await vi.advanceTimersByTimeAsync(ms);
      await fixture.whenStable();
    }

    function turn(state: DocumentVisibilityState) {
      visibility = state;
      document.dispatchEvent(new Event('visibilitychange'));
    }

    it('shows the computer that came back, and its notice, by itself', async () => {
      api.alerts.mockResolvedValueOnce([]).mockResolvedValue([
        {
          id: 'w1',
          agentId: 'a1',
          agentName: 'PC de casa',
          kind: 'no_contact',
          detectedAt: '2026-12-04T09:00:00Z',
          recoveredAt: '2026-12-04T09:29:00Z',
        },
      ]);
      const { fixture, el } = await render();
      expect(el.querySelector('.uptime')).toBeNull();

      await pass(fixture);

      expect(el.textContent).toContain('Conectado');
      expect(el.querySelector('.uptime')?.textContent).toContain('Ligado há');
      expect(el.textContent).toContain('PC de casa voltou');
    });

    it('keeps the list and says nothing when a refresh fails', async () => {
      api.list.mockReset().mockResolvedValueOnce([PC]).mockRejectedValue(new Error('offline'));
      api.alerts.mockResolvedValueOnce([]).mockRejectedValue(new Error('offline'));
      const { fixture, el } = await render();
      const before = el.textContent;

      await pass(fixture);

      expect(api.list).toHaveBeenCalledTimes(2);
      expect(el.textContent).toBe(before);
    });

    it('asks nothing while hidden and once when the page is visible again', async () => {
      const { fixture, el } = await render();
      turn('hidden');
      await pass(fixture, 90_000);
      expect(api.list).toHaveBeenCalledTimes(1);

      turn('visible');
      await pass(fixture, 0);

      expect(api.list).toHaveBeenCalledTimes(2);
      expect(el.querySelector('.uptime')).not.toBeNull();
    });

    it('does not overlap a refresh that is still waiting', async () => {
      api.list
        .mockReset()
        .mockResolvedValueOnce([OFF])
        .mockReturnValue(new Promise(() => undefined));
      await render();
      await vi.advanceTimersByTimeAsync(90_000);
      turn('visible');

      expect(api.list).toHaveBeenCalledTimes(2);
    });

    it('drops an answer older than a change made on the page', async () => {
      let answer!: (list: DeviceAgent[]) => void;
      api.list
        .mockReset()
        .mockResolvedValueOnce([{ ...PC, own: true }])
        .mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { fixture, el } = await render();
      await vi.advanceTimersByTimeAsync(30_000);
      const page = fixture.componentInstance as unknown as {
        onRenamed(agent: DeviceAgent, name: string): void;
      };
      page.onRenamed(PC, 'Sala');

      answer([{ ...PC, own: true }]);
      await pass(fixture, 0);

      expect(el.querySelector('.name')?.textContent).toBe('Sala');
    });

    it('stops when the page is left', async () => {
      const { fixture } = await render();
      fixture.destroy();
      turn('visible');
      await vi.advanceTimersByTimeAsync(90_000);

      expect(api.list).toHaveBeenCalledTimes(1);
    });
  });
});
