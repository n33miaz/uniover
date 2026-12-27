import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { SessionState } from '../../core/session/session-state';
import { DeviceAgent, DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';
import { GuestPairSheet } from './guest-pair-sheet';
import { InstallerOffers, readInstallerOffer } from './installer-offer';
import { PairSheet } from './pair-sheet';
import published from '../../../../public/conectar/instalador.json';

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

const INSTALLED = '3f2a9c1d4e5b6a7988776655443322110fedcba9';
const NEWER = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PREVIOUS = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';

function withUpdate(update: Partial<NonNullable<DeviceAgent['update']>>): DeviceAgent {
  return {
    ...PC,
    update: {
      state: 'current',
      installedSha: INSTALLED,
      installedAt: '2026-10-20T09:15:00Z',
      latestSha: INSTALLED,
      checkedAt: '2026-10-24T13:40:00Z',
      nextCheckAt: '2026-10-24T19:55:00Z',
      reason: null,
      blockedSha: null,
      previousSha: null,
      rolledBack: false,
      ...update,
    },
  };
}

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

  it('offers the rename only for the computers the administrator paired', async () => {
    api.list.mockResolvedValue([
      { ...PC, own: true },
      { ...PC, id: 'a2', name: 'PC do convidado', own: false },
      { ...PC, id: 'a3', name: 'PC antigo', own: true, revoked: true },
    ]);
    const { fixture, el } = await render();
    const offered = Array.from(el.querySelectorAll('.rename'));
    expect(offered.map((b) => b.getAttribute('aria-label'))).toEqual(['Renomear PC de casa']);

    (offered[0] as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    const field = el.querySelector<HTMLInputElement>('.rename-form input')!;
    field.value = 'Sala';
    field.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.rename-save')!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.renameOwn).toHaveBeenCalledWith('a1', 'Sala');
    expect(el.querySelector('.name')?.textContent).toBe('Sala');
    expect(el.textContent).toContain('Nome do computador alterado.');
  });

  describe('screen lock card', () => {
    const unlock = { unlockEnabled: vi.fn(), unlockTrustCode: vi.fn() };
    const passkeys = vi.fn();

    beforeEach(() => {
      unlock.unlockEnabled.mockReset().mockResolvedValue(true);
      unlock.unlockTrustCode.mockReset().mockResolvedValue('7KQ2-M4TD-0XPA-9BCE');
      passkeys.mockReset().mockResolvedValue([]);
      TestBed.overrideProvider(DevicesApi, { useValue: { ...api, ...unlock } });
      TestBed.overrideProvider(AuthApi, { useValue: { passkeys } });
    });

    it('asks for a passkey, and for no code, when the account has none', async () => {
      const { el } = await render();
      const link = el.querySelector('.unlock-passkey a');
      expect(link?.getAttribute('href')).toBe('/ajustes/seguranca');
      expect(el.querySelector('app-unlock-trust-card')).toBeNull();
      expect(unlock.unlockTrustCode).not.toHaveBeenCalled();
    });

    describe('for a guest', () => {
      const own = ['g1', 'g2'].map((id) => ({
        ...PC,
        id,
        name: `PC ${id}`,
        updatePending: false,
        canUnlock: id === 'g2',
      }));
      const listOwn = vi.fn();
      const currentPc = vi.fn();

      function asGuest(permissions: readonly string[] | null) {
        TestBed.overrideProvider(DevicesApi, {
          useValue: { ...api, ...unlock, listOwn, currentPc },
        });
        TestBed.overrideProvider(SessionState, {
          useValue: { isGuest: () => true, knownPermissions: () => permissions },
        });
      }

      beforeEach(() => {
        listOwn.mockReset().mockResolvedValue(own);
        currentPc.mockReset().mockResolvedValue({ id: 'g1', name: 'PC g1', unlock: true });
        passkeys.mockResolvedValue([{ id: 'p1' }]);
      });

      it('offers one card for each own computer and approves where the list says so', async () => {
        asGuest(['module:pc']);
        const { fixture, el } = await render();
        await fixture.whenStable();
        const cards = Array.from(el.querySelectorAll('app-unlock-trust-card'));
        expect(cards.map((card) => card.querySelector('.ui-section-label')?.textContent)).toEqual([
          'Trava de tela de PC g1',
          'Trava de tela de PC g2',
        ]);
        const items = Array.from(el.querySelectorAll('.item'));
        expect(items.map((item) => item.querySelectorAll('.approve').length)).toEqual([0, 1]);
        expect(api.list).not.toHaveBeenCalled();
      });

      it('shows a single button on the computer in use, without asking which one it is', async () => {
        asGuest(['module:pc']);
        listOwn.mockResolvedValue([{ ...own[0], canUnlock: true }]);
        const { fixture, el } = await render();
        await fixture.whenStable();
        expect(el.querySelectorAll('.approve')).toHaveLength(1);
        expect(currentPc).not.toHaveBeenCalled();
      });

      it.each([
        ['with a computer', own, 1],
        ['without computers', [], 0],
      ])('asks for a passkey only %s', async (_case, list, notices) => {
        asGuest(['module:pc']);
        listOwn.mockResolvedValue(list);
        passkeys.mockResolvedValue([]);
        const { el } = await render();
        expect(el.querySelectorAll('.unlock-passkey')).toHaveLength(notices);
      });

      it('keeps the plain screen, without an error, when the API answers 403', async () => {
        asGuest(null);
        listOwn.mockRejectedValue(new HttpErrorResponse({ status: 403 }));
        const { el, button } = await render();
        expect(listOwn).toHaveBeenCalled();
        expect(el.querySelector('[role=alert], .section, .unlock-passkey')).toBeNull();
        expect(button('Aprovar Este Computador')).toBeDefined();
      });

      it('lists and removes own computers without the PC module, and asks nothing about unlocking', async () => {
        asGuest(['module:tv']);
        const revokeOwn = vi.fn().mockResolvedValue(undefined);
        TestBed.overrideProvider(DevicesApi, {
          useValue: { ...api, ...unlock, listOwn, currentPc, revokeOwn },
        });
        const { fixture, el } = await render();
        await fixture.whenStable();
        expect(el.querySelectorAll('.item')).toHaveLength(2);
        expect(
          el.querySelector('app-unlock-trust-card, app-unlock-approve, .unlock-passkey'),
        ).toBeNull();
        expect(unlock.unlockEnabled).not.toHaveBeenCalled();
        expect(passkeys).not.toHaveBeenCalled();
        el.querySelector<HTMLButtonElement>('.revoke')!.click();
        await fixture.whenStable();
        el.querySelector<HTMLButtonElement>('.confirm .danger')!.click();
        await fixture.whenStable();
        expect(revokeOwn).toHaveBeenCalledWith('g1');
      });

      it('shows the new computer after an approval, without reloading the page', async () => {
        asGuest(['module:pc']);
        listOwn.mockResolvedValueOnce([own[0]]);
        const { fixture, el, button } = await render();
        expect(el.querySelectorAll('.item')).toHaveLength(1);
        button('Aprovar Este Computador').click();
        await fixture.whenStable();
        const sheet = fixture.debugElement.query(By.directive(GuestPairSheet));
        (sheet.componentInstance as GuestPairSheet).done.emit({
          kind: 'approved',
          name: null,
          pc: { id: 'g2', name: 'PC g2' },
          tv: false,
        });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(Array.from(el.querySelectorAll('.item .name')).map((n) => n.textContent)).toEqual([
          'PC g1',
          'PC g2',
        ]);
        expect(el.textContent).toContain('Computador conectado.');
      });

      it('shows the result of a removal in the page', async () => {
        asGuest(['module:pc']);
        const revokeOwn = vi.fn().mockRejectedValue(new HttpErrorResponse({ status: 500 }));
        TestBed.overrideProvider(DevicesApi, {
          useValue: { ...api, ...unlock, listOwn, currentPc, revokeOwn },
        });
        const { fixture, el } = await render();
        el.querySelector<HTMLButtonElement>('.revoke')!.click();
        await fixture.whenStable();
        el.querySelector<HTMLButtonElement>('.confirm .danger')!.click();
        await fixture.whenStable();
        expect(el.querySelector('.message.bad[role=alert]')?.textContent).toContain(
          'Não foi possível tirar o acesso agora.',
        );
        expect(el.querySelectorAll('.item')).toHaveLength(2);
      });
    });

    it('never asks for the own computers as the administrator', async () => {
      const listOwn = vi.fn();
      TestBed.overrideProvider(DevicesApi, { useValue: { ...api, ...unlock, listOwn } });
      const { el } = await render();
      expect(api.list).toHaveBeenCalled();
      expect(listOwn).not.toHaveBeenCalled();
      expect(el.querySelector('app-own-pcs')).toBeNull();
    });

    it('offers the card on each computer to an account with a passkey', async () => {
      passkeys.mockResolvedValue([{ id: 'p1' }]);
      const { fixture, el } = await render();
      await fixture.whenStable();
      expect(el.querySelector('.item app-unlock-trust-card .toggle')).not.toBeNull();
      expect(el.querySelector('.unlock-passkey')).toBeNull();
    });

    it.each([
      [true, 1],
      [false, 0],
    ])('computer in use accepting approvals: %s', async (accepts, buttons) => {
      passkeys.mockResolvedValue([{ id: 'p1' }]);
      const currentPc = vi.fn().mockResolvedValue({ id: 'a1', name: 'PC', unlock: accepts });
      TestBed.overrideProvider(DevicesApi, { useValue: { ...api, ...unlock, currentPc } });
      const { fixture, el } = await render();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelectorAll('.item app-unlock-approve .approve')).toHaveLength(buttons);
    });

    it('approves only on the computer in use for the administrator, with the same button', async () => {
      passkeys.mockResolvedValue([{ id: 'p1' }]);
      api.list.mockResolvedValue([PC, { ...PC, id: 'a2', name: 'Notebook', canUnlock: true }]);
      const currentPc = vi.fn().mockResolvedValue({ id: 'a1', name: 'PC', unlock: true });
      TestBed.overrideProvider(DevicesApi, { useValue: { ...api, ...unlock, currentPc } });
      const { fixture, el } = await render();
      await fixture.whenStable();
      fixture.detectChanges();
      const items = Array.from(el.querySelectorAll('.item'));
      expect(items.map((item) => item.querySelectorAll('.approve').length)).toEqual([1, 0]);
      expect(el.querySelector('.approve')?.hasAttribute('aria-label')).toBe(false);
    });
  });

  it('lists the paired devices with state and last contact', async () => {
    const { el } = await render();
    const item = el.querySelector('.item')!;
    expect(item.querySelector('.name')?.textContent).toBe('PC de casa');
    expect(item.textContent).toContain('Adicionado em');
    expect(item.querySelector('.connection')?.textContent).toContain('Conectado agora');
  });

  it('keeps the last known contact, version and update state visible for a disconnected computer', async () => {
    api.list.mockResolvedValue([{ ...withUpdate({}), connected: false }]);
    const { el } = await render();
    expect(el.querySelector('.connection')?.textContent).toContain('Sem contato desde');
    expect(el.querySelector('.version')?.textContent).toContain('Versão 0.1.0');
    expect(el.querySelector('.update-state')?.textContent).toContain('Atualizado');
  });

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

  describe('uptime line', () => {
    afterEach(() => vi.useRealTimers());

    it('moves the time on while the page stays open', async () => {
      // `setTimeout` fica real para o agendador de detecção de mudanças rodar sozinho.
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      api.list.mockResolvedValue([{ ...PC, bootedAt: '2026-12-04T09:18:00Z' }]);
      const { fixture, el } = await render();
      expect(el.querySelector('.uptime')?.textContent).toContain('Ligado há 12 min');

      // Sem `detectChanges`: quem precisa redesenhar é a própria página.
      await vi.advanceTimersByTimeAsync(60_000);
      await fixture.whenStable();

      expect(el.querySelector('.uptime')?.textContent).toContain('Ligado há 13 min');
    });

    it('says since when a connected computer is on, from the time the API worked out', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      api.list.mockResolvedValue([{ ...PC, bootedAt: '2026-12-04T06:15:00Z' }]);
      const { el } = await render();
      const since = new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date('2026-12-04T06:15:00Z'));
      expect(el.querySelector('.uptime')?.textContent).toBe(`Ligado há 3 h (desde ${since})`);
    });

    it('counts minutes right after a power outage and days for a long run', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      api.list.mockResolvedValue([
        { ...PC, id: 'a1', bootedAt: '2026-12-04T09:18:00Z' },
        { ...PC, id: 'a2', slug: 'agent:outro', bootedAt: '2026-12-01T09:00:00Z' },
        { ...PC, id: 'a3', slug: 'agent:novo', bootedAt: '2026-12-04T09:29:40Z' },
      ]);
      const { el } = await render();
      const lines = Array.from(el.querySelectorAll('.uptime')).map(
        (line) => line.textContent ?? '',
      );
      expect(lines[0]).toContain('Ligado há 12 min');
      expect(lines[1]).toContain('Ligado há 3 dias');
      expect(lines[2]).toContain('Ligado agora mesmo');
    });

    it('stays out for a disconnected computer and for an agent that does not report it', async () => {
      api.list.mockResolvedValue([
        { ...PC, connected: false, bootedAt: '2026-12-04T06:15:00Z' },
        { ...PC, id: 'a2', slug: 'agent:antigo', bootedAt: null },
      ]);
      const { el } = await render();
      expect(el.querySelector('.uptime')).toBeNull();
    });
  });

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

  it('says so when the device has no recorded use yet', async () => {
    api.list.mockResolvedValue([{ ...PC, connected: false, lastSeenAt: null }]);
    const { el } = await render();
    expect(el.querySelector('.last-seen')?.textContent).toContain('Sem contato registrado');
  });

  it('writes the last contact of a removed computer in the largest unit that fits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-04T09:30:00Z'));
      const seen = [
        '2026-12-04T09:30:40Z',
        '2026-12-04T09:18:00Z',
        '2026-12-04T06:30:00Z',
        '2026-12-03T09:00:00Z',
        '2026-12-01T09:00:00Z',
      ];
      api.list.mockResolvedValue(
        seen.map((lastSeenAt, i) => ({ ...PC, id: `a${i}`, revoked: true, lastSeenAt })),
      );
      const { el } = await render();
      expect([...el.querySelectorAll('.last-seen')].map((line) => line.textContent)).toEqual([
        'Visto agora',
        'Visto há 12 min',
        'Visto há 3 h',
        'Visto há 1 dia',
        'Visto há 3 dias',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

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

  it('shows what the agent told about the computer: version, system, TV and connection', async () => {
    const { el } = await render();
    const item = el.querySelector('.item')!;
    expect(item.querySelector('.version')?.textContent).toBe('Versão 0.1.0');
    expect(item.textContent).toContain('Sistema: Windows 11 (10.0.26200)');
    expect(item.querySelector('.tv')?.textContent).toBe('Android TV · 192.168.0.20');
    expect(item.querySelector('.connection')?.textContent).toContain('Conectado agora');
    expect(item.querySelector('.status-summary')?.textContent).toContain('Programa');
    expect(item.querySelector('.status-summary')?.textContent).toContain('TV');
  });

  it('keeps maintenance actions folded while the computer status stays in view', async () => {
    const { el } = await render();
    const maintenance = el.querySelector<HTMLDetailsElement>('.maintenance')!;
    expect(maintenance.open).toBe(false);
    expect(maintenance.querySelector('summary')?.textContent).toContain('Mais Ações');
    expect(el.querySelector('.status-summary')?.textContent).toContain('Conectado agora');
  });

  it('keeps the maintenance fold open after a confirmation is cancelled', async () => {
    const { fixture, el } = await render();
    const maintenance = el.querySelector<HTMLDetailsElement>('.maintenance')!;
    maintenance.open = true;
    maintenance.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.update-now')!.click();
    fixture.detectChanges();
    expect(el.querySelector('.maintenance')).toBeNull();
    el.querySelector<HTMLButtonElement>('.confirm .secondary')!.click();
    fixture.detectChanges();
    expect(el.querySelector<HTMLDetailsElement>('.maintenance')!.open).toBe(true);
  });

  it('falls back to the pairing platform and leaves out what an old agent never told', async () => {
    api.list.mockResolvedValue([
      {
        ...PC,
        connected: false,
        agentVersion: null,
        agentBuild: null,
        os: null,
        tvKind: null,
        tvHost: null,
        canReadLogs: false,
        canMaintain: false,
      },
    ]);
    const { el } = await render();
    const item = el.querySelector('.item')!;
    expect(item.textContent).toContain('Sistema: windows');
    expect(item.querySelector('.version')).toBeNull();
    expect(item.querySelector('.tv')?.textContent).toBe('Sem TV vinculada');
    expect(item.querySelector('.connection')?.textContent?.trim()).toMatch(
      /^Sem contato desde \d{2}\/\d{2}, \d{2}:\d{2}$/,
    );
  });

  it('says "Desconectado" for a computer that never made contact', async () => {
    api.list.mockResolvedValue([{ ...PC, connected: false, lastSeenAt: null }]);
    const { el } = await render();
    expect(el.querySelector('.connection')?.textContent).toContain('Desconectado');
  });

  it('writes a Samsung TV and a version without a commit in plain words', async () => {
    api.list.mockResolvedValue([{ ...PC, agentBuild: null, tvKind: 'samsung' }]);
    const { el } = await render();
    expect(el.querySelector('.version')?.textContent).toBe('Versão 0.1.0');
    expect(el.querySelector('.tv')?.textContent).toBe('Samsung · 192.168.0.20');
  });

  it.each([
    ['a Roku without an address', 'roku', null, 'Roku'],
    ['an address without a kind', null, '192.168.0.20', 'TV · 192.168.0.20'],
  ])('writes %s in plain words', async (_case, tvKind, tvHost, text) => {
    api.list.mockResolvedValue([{ ...PC, tvKind, tvHost }]);
    const { el } = await render();
    expect(el.querySelector('.tv')?.textContent).toBe(text);
  });

  describe('update state', () => {
    async function updateText(agent: DeviceAgent): Promise<HTMLElement> {
      api.list.mockResolvedValue([agent]);
      const { el } = await render();
      return el.querySelector<HTMLElement>('.update')!;
    }

    it('says "Atualizado" with the installed version, when it was installed and the last check', async () => {
      const update = await updateText(withUpdate({}));
      expect(update.querySelector('.update-state')?.textContent).toContain('Atualizado');
      expect(update.querySelector('.update-state')?.classList).toContain('ok');
      expect(update.querySelector('.update-installed')?.textContent).toContain('Instalada em');
      expect(update.querySelector('.update-installed')?.textContent).toContain('2026');
      // A versão mais nova é a instalada: o estado e a checagem já dizem isso.
      expect(update.querySelector('.update-newest')).toBeNull();
      expect(update.querySelector('.update-check')?.textContent).toContain('sem novidade');
    });

    it('says "Atualizando…" while the check is running', async () => {
      const update = await updateText(withUpdate({ state: 'updating', latestSha: NEWER }));
      expect(update.querySelector('.update-state')?.textContent).toContain('Atualizando…');
      expect(update.querySelector('.update-check')?.textContent).toContain('em andamento');
    });

    it('says the update is pending, with the newer version and the next check', async () => {
      const update = await updateText(withUpdate({ state: 'pending', latestSha: NEWER }));
      const state = update.querySelector('.update-state')!;
      expect(state.textContent).toContain('Atualização pendente');
      expect(state.textContent).toContain('próxima checagem em');
      expect(state.classList).toContain('warn');
      expect(update.querySelector('.update-newest')?.textContent).toContain(
        'Há uma versão nova disponível',
      );
    });

    it('says why and when the update failed', async () => {
      const update = await updateText(
        withUpdate({
          state: 'failed',
          latestSha: NEWER,
          reason: 'não consegui baixar o pacote (ConnectError)',
        }),
      );
      const state = update.querySelector('.update-state')!;
      expect(state.textContent).toContain('Falhou: não consegui baixar o pacote (ConnectError)');
      expect(state.textContent).toMatch(/\(.*2026.*\)/);
      expect(state.classList).toContain('bad');
      expect(update.querySelector('.update-check')?.textContent).toContain('falhou');
    });

    it('tells a blocked version and a return to the previous one', async () => {
      const blocked = await updateText(
        withUpdate({ state: 'blocked', latestSha: NEWER, blockedSha: NEWER, rolledBack: true }),
      );
      expect(blocked.querySelector('.update-state')?.textContent).toContain('bloqueada');
      expect(blocked.querySelector('.update-rollback')?.textContent).toContain(
        'a versão com problema não será instalada de novo',
      );
    });

    it('says the agent is waiting for its first check', async () => {
      const update = await updateText(withUpdate({ state: 'unchecked', latestSha: null }));
      expect(update.querySelector('.update-state')?.textContent).toContain(
        'Aguardando a primeira checagem',
      );
      expect(update.querySelector('.update-newest')).toBeNull();
    });

    it('says "versão desconhecida" and asks to update an old agent that never told its state', async () => {
      const update = await updateText({ ...PC });
      expect(update.querySelector('.update-state')?.textContent).toContain(
        'Versão desconhecida: atualize o programa',
      );
      expect(update.querySelector('.update-state')?.classList).toContain('warn');
      expect(update.querySelector('.update-installed')).toBeNull();
    });

    it('shows nothing about updates for a computer that never connected', async () => {
      api.list.mockResolvedValue([{ ...PC, agentVersion: null, connected: false }]);
      const { el } = await render();
      expect(el.querySelector('.update')).toBeNull();
    });
  });

  describe('rollback', () => {
    it('offers going back only when the agent kept a previous version', async () => {
      const { el } = await render();
      expect(el.querySelector('.rollback')).toBeNull();
      api.list.mockResolvedValue([withUpdate({ previousSha: PREVIOUS })]);
      const second = await render();
      expect(second.el.querySelector('.rollback')).toBeNull();
      api.list.mockResolvedValue([{ ...withUpdate({ previousSha: PREVIOUS }), canRollback: true }]);
      const third = await render();
      expect(third.el.querySelector('.rollback')?.textContent).toContain(
        'Voltar para a Versão Anterior',
      );
    });

    it('confirms inline naming the previous version, then asks the API', async () => {
      api.list.mockResolvedValue([{ ...withUpdate({ previousSha: PREVIOUS }), canRollback: true }]);
      const { fixture, el, button } = await render();
      button('Voltar para a Versão Anterior').click();
      fixture.detectChanges();
      expect(el.textContent).toContain('Voltar o programa de PC de casa para a versão anterior?');
      expect(api.maintain).not.toHaveBeenCalled();
      el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.querySelector('.message')?.textContent).toContain('volta para a versão anterior');
      });
      expect(api.maintain).toHaveBeenCalledWith('a1', 'rollback');
    });

    it('explains a computer that kept no previous version', async () => {
      api.maintain.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 409,
          error: { type: 'https://uniover.app/problems/no-previous-version' },
        }),
      );
      api.list.mockResolvedValue([{ ...withUpdate({ previousSha: PREVIOUS }), canRollback: true }]);
      const { fixture, el, button } = await render();
      button('Voltar para a Versão Anterior').click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.querySelector('.message')?.textContent).toContain(
          'não guardou uma versão anterior',
        );
      });
    });

    it('keeps the button off for a disconnected agent', async () => {
      api.list.mockResolvedValue([
        { ...withUpdate({ previousSha: PREVIOUS }), canRollback: true, connected: false },
      ]);
      const { button } = await render();
      expect(button('Voltar para a Versão Anterior').disabled).toBe(true);
    });
  });

  it('opens the log sheet for a connected agent that can read its log', async () => {
    const { fixture, el, button } = await render();
    button('Ver Registro').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('app-agent-log-sheet pre')?.textContent).toBe('linha 1\nlinha 2');
    });
    expect(api.logs).toHaveBeenCalledExactlyOnceWith('a1');
    expect(el.querySelector('app-agent-log-sheet h2')?.textContent).toBe('Registro de PC de casa');
  });

  it('tells an old agent to update instead of asking the API', async () => {
    api.list.mockResolvedValue([{ ...PC, canReadLogs: false, canMaintain: false }]);
    const { fixture, el, button } = await render();
    button('Ver Registro').click();
    fixture.detectChanges();
    expect(el.querySelector('app-agent-log-sheet')).toBeNull();
    expect(api.logs).not.toHaveBeenCalled();
    expect(el.querySelector('.message')?.textContent).toContain('Atualize o programa');
    button('Atualizar Agora').click();
    fixture.detectChanges();
    expect(api.maintain).not.toHaveBeenCalled();
    expect(el.querySelector('.maintenance-confirm')).toBeNull();
  });

  it('confirms inline before updating, then asks the API and says what happens next', async () => {
    const { fixture, el, button } = await render();
    button('Atualizar Agora').click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Atualizar o programa de PC de casa agora?');
    expect(api.maintain).not.toHaveBeenCalled();
    el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.message')?.textContent).toContain('Pedido de atualização enviado');
    });
    expect(api.maintain).toHaveBeenCalledExactlyOnceWith('a1', 'update');
    expect(el.querySelector('.maintenance-confirm')).toBeNull();
  });

  it('can cancel the restart without asking anything', async () => {
    const { fixture, el, button } = await render();
    button('Reiniciar o Programa').click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Reiniciar o programa de PC de casa?');
    button('Cancelar').click();
    fixture.detectChanges();
    expect(api.maintain).not.toHaveBeenCalled();
    expect(el.querySelector('.maintenance-confirm')).toBeNull();
    expect(button('Reiniciar o Programa')).toBeDefined();
  });

  it('restarts after the confirmation and reports a refusal of the passkey', async () => {
    api.maintain.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 403,
        error: {
          type: 'https://uniover.app/problems/step-up-required',
          code: 'step_up_required',
          action: 'devices.agent-maintenance',
        },
      }),
    );
    const { fixture, el, button } = await render();
    button('Reiniciar o Programa').click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.message')?.textContent).toContain(
        'A ação não foi confirmada com a passkey. Nada foi feito.',
      );
    });
    expect(api.maintain).toHaveBeenCalledWith('a1', 'restart');
  });

  it.each([
    ['agent-offline', 'O computador está desconectado'],
    ['agent-timeout', 'O computador não respondeu a tempo'],
    ['agent-outdated', 'Atualize o programa'],
  ])('explains a %s answer in plain words', async (kind, text) => {
    api.maintain.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 503,
        error: { type: `https://uniover.app/problems/${kind}` },
      }),
    );
    const { fixture, el, button } = await render();
    button('Reiniciar o Programa').click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.message')?.textContent).toContain(text);
    });
  });

  it.each([
    ['a lost connection', 0, 'Sem conexão. Tente de novo.'],
    ['too many requests', 429, 'Muitos pedidos seguidos.'],
    ['any other failure', 500, 'Não foi possível fazer isso agora.'],
  ])('says what to do after %s', async (_case, status, text) => {
    api.maintain.mockRejectedValueOnce(new HttpErrorResponse({ status }));
    const { fixture, el, button } = await render();
    button('Reiniciar o Programa').click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.maintenance-confirm')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.message.bad')?.textContent).toContain(text);
    });
    expect(el.querySelector('.maintenance-confirm')).toBeNull();
  });

  it('keeps the maintenance buttons off for a disconnected agent and without a network', async () => {
    api.list.mockResolvedValue([{ ...PC, connected: false }]);
    const { fixture, el, button } = await render();
    expect(button('Ver Registro').disabled).toBe(true);
    expect(button('Atualizar Agora').disabled).toBe(true);
    expect(button('Reiniciar o Programa').disabled).toBe(true);
    expect(button('Tirar o Acesso').disabled).toBe(false);
    api.list.mockResolvedValue([PC]);
    TestBed.inject(ConnectivityService).online.set(false);
    fixture.detectChanges();
    expect(button('Tirar o Acesso').disabled).toBe(true);
    expect(el.textContent).toContain('Sem conexão');
  });

  it('explains the empty state', async () => {
    api.list.mockResolvedValue([]);
    const { el } = await render();
    expect(el.textContent).toContain('Nenhum computador conectado.');
  });

  it('offers a retry when the list cannot be loaded', async () => {
    api.list.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    const { fixture, el, button } = await render();
    expect(el.textContent).toContain('Não foi possível carregar os computadores');
    // O botão mora no próprio aviso.
    expect(el.querySelector('.ui-notice.bad .retry')).not.toBeNull();
    button('Tentar de Novo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('.name')?.textContent).toBe('PC de casa');
  });

  it('opens the pairing sheet and, after approving, shows the message and reloads the list', async () => {
    const { fixture, el, button } = await render();
    button('Conectar Computador').click();
    await fixture.whenStable();
    fixture.detectChanges();
    const code = el.querySelector<HTMLInputElement>('#pair-code')!;
    code.value = 'bcdf2345';
    code.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    api.list.mockResolvedValue([PC, { ...PC, id: 'a2', name: 'Notebook' }]);
    button('Aprovar').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelectorAll('.item')).toHaveLength(2);
    });
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(el.querySelector('.message')?.textContent).toContain('Computador PC de casa conectado.');
  });

  it('says nothing was connected, and reads no list, after a refused code', async () => {
    const { fixture, el, button } = await render();
    button('Conectar Computador').click();
    await fixture.whenStable();
    const sheet = fixture.debugElement.query(By.directive(PairSheet));
    (sheet.componentInstance as PairSheet).done.emit({ kind: 'denied' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(el.querySelector('.message')?.textContent).toContain(
      'Código recusado. Nenhum computador foi conectado.',
    );
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it('confirms inline before revoking and marks the item as revoked', async () => {
    const { fixture, el, button } = await render();
    button('Tirar o Acesso').click();
    fixture.detectChanges();
    expect(el.textContent).toContain(
      'Tirar o acesso de PC de casa? Ele para de receber comandos na hora.',
    );
    expect(api.revoke).not.toHaveBeenCalled();
    el.querySelector<HTMLButtonElement>('.danger')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.chip.revoked')).not.toBeNull();
    });
    expect(api.revoke).toHaveBeenCalledExactlyOnceWith('a1');
    expect(el.textContent).toContain('Acesso do computador removido.');
    expect(el.querySelector('.item .actions')).toBeNull();
  });

  it.each([
    ['fails', 500, 'Não foi possível tirar o acesso agora.'],
    ['loses the connection', 0, 'Sem conexão. Tente de novo.'],
  ])('keeps the item when revoking %s and says so', async (_case, status, text) => {
    api.revoke.mockRejectedValue(new HttpErrorResponse({ status }));
    const { fixture, el, button } = await render();
    button('Tirar o Acesso').click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.danger')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.message.bad')?.textContent).toContain(text);
    });
    expect(el.querySelector('.chip.revoked')).toBeNull();
  });

  it('disables pairing and revoking without a network, with an explanation', async () => {
    const { fixture, el, button } = await render();
    TestBed.inject(ConnectivityService).online.set(false);
    fixture.detectChanges();
    expect(button('Conectar Computador').disabled).toBe(true);
    expect(button('Tirar o Acesso').disabled).toBe(true);
    expect(el.textContent).toContain('Sem conexão: isto precisa de rede.');
  });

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

describe('DevicesPage deep link and connector', () => {
  const api = {
    list: vi.fn(),
    approve: vi.fn(),
    connectByCode: vi.fn(),
    undoConnect: vi.fn(),
    listOwn: vi.fn(),
    approveOwn: vi.fn(),
    deny: vi.fn(),
    revoke: vi.fn(),
  };
  const WINDOWS =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

  beforeEach(() => {
    localStorage.clear();
    // Um código que a API não sabe de quem é: a folha de sempre pede a confirmação.
    api.connectByCode
      .mockReset()
      .mockRejectedValue(new ApiProblem(409, 'pairing-confirmation-required', 'Confirme'));
    api.list.mockReset().mockResolvedValue([]);
    api.listOwn.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'ajustes/dispositivos', component: DevicesPage }]),
        { provide: DevicesApi, useValue: api },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  async function open(url: string) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, DevicesPage);
    await harness.fixture.whenStable();
    harness.detectChanges();
    return { harness, el: harness.routeNativeElement as HTMLElement };
  }

  it('opens the approval sheet with the code from the link, normalized, and drops it from the address', async () => {
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector<HTMLInputElement>('#pair-code')!.value).toBe('BCDF-2345');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
  });

  it('keeps other parameters when it drops the code', async () => {
    await open('/ajustes/dispositivos?codigo=bcdf2345&x=1');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos?x=1'));
  });

  it('reading the same code again after a failure tries again', async () => {
    api.connectByCode
      .mockReset()
      .mockRejectedValueOnce(new ApiProblem(409, 'guest-agent-limit', 'x'))
      .mockResolvedValue({ id: 'pc-1', name: 'PC da Sala' });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    const says = (text: string) =>
      vi.waitFor(() => {
        harness.detectChanges();
        expect(el.querySelector('app-scan-connect')?.textContent).toContain(text);
      });
    await says('máximo de computadores');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    harness.detectChanges();
    expect(api.connectByCode).toHaveBeenCalledTimes(1);

    await harness.navigateByUrl('/ajustes/dispositivos?codigo=bcdf2345');
    await says('PC da Sala conectado');
    expect(api.connectByCode).toHaveBeenCalledTimes(2);
  });

  it('opens nothing when the link has no code', async () => {
    const { el } = await open('/ajustes/dispositivos');
    expect(el.querySelector('app-pair-sheet')).toBeNull();
  });

  it('does not open an empty sheet for an empty code, but still cleans the address', async () => {
    const { el } = await open('/ajustes/dispositivos?codigo=');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    expect(el.querySelector('app-pair-sheet')).toBeNull();
  });

  it('opens the guest sheet with the code and an empty nickname for a guest with the TV', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Raphael',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(el.querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('BCDF-2345');
    expect(el.querySelector<HTMLInputElement>('#guest-pair-name')!.value).toBe('');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/ajustes/dispositivos'));
    expect(api.list).not.toHaveBeenCalled();
  });

  it('opens the own-PC sheet for a guest without device permissions, never the administrator one', async () => {
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:training'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.textContent).not.toContain('administrador');
    expect(el.querySelector('app-pair-sheet')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('lets a guest with the TV download the connector on Windows and approve only his own PC', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await open('/ajustes/dispositivos');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.textContent?.trim()).toBe('Baixar Programa');
    expect(link.getAttribute('href')).toBe('/conectar/conectar-uniover.cmd');
    // Sem lista de aparelhos nem "Parear aparelho" (isso é do administrador): só a aprovação do próprio PC.
    expect(Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Aprovar Este Computador',
    ]);
    expect(el.textContent).not.toContain('Peça ao administrador para aprovar.');
    expect(api.list).not.toHaveBeenCalled();
  });

  it('offers a guest the same installer as the connect page', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    const offers = { windows: signal(readInstallerOffer(published)), load: vi.fn() };
    TestBed.overrideProvider(InstallerOffers, { useValue: offers });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const { el } = await open('/ajustes/dispositivos');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(offers.load).toHaveBeenCalled();
    expect(link.getAttribute('href')).toBe('/conectar/uniover.exe');
    expect(link.getAttribute('download')).toBe('uniover.exe');
  });

  it('lets a guest with only the PC control download the connector and pair without a TV', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, { useValue: { stepUpWithPassword: vi.fn() } });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:pc'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('app-guest-pair-sheet')).not.toBeNull();
    });
    expect(el.querySelector('#guest-pair-name')).toBeNull();
    expect(el.querySelector<HTMLInputElement>('#guest-pair-code')!.value).toBe('BCDF-2345');
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('gives a guest without device permissions the download and the own-PC approval', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Convidada',
      role: 'guest',
      permissions: ['module:training'],
    });
    const { el } = await open('/ajustes/dispositivos');
    expect(el.querySelector('a.download')).not.toBeNull();
    expect(Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Aprovar Este Computador',
    ]);
    expect(el.textContent).not.toContain('Peça ao administrador para aprovar.');
  });

  it.each([
    [['module:tv'], 'Computador conectado. A sua TV já aparece no controle.'],
    [['module:pc'], 'Computador conectado. Ele já aparece na lista de computadores.'],
  ])('after a guest with %j pairs, says what to do next', async (permissions, message) => {
    const approveOwn = vi.fn().mockResolvedValue({ id: 'a1', name: 'PC' });
    Object.assign(api, { approveOwn });
    TestBed.overrideProvider(AuthService, {
      useValue: { authorized: (call: (token: string) => unknown) => call('token') },
    });
    TestBed.overrideProvider(AuthApi, {
      useValue: { stepUpWithPassword: vi.fn().mockResolvedValue({}) },
    });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions,
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('#guest-pair-password')).not.toBeNull();
    });
    const password = el.querySelector<HTMLInputElement>('#guest-pair-password')!;
    password.value = 'minha-senha-123';
    password.dispatchEvent(new Event('input'));
    harness.detectChanges();
    el.querySelector<HTMLButtonElement>('app-guest-pair-sheet button[type="submit"]')!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.textContent).toContain(message);
    });
    expect(approveOwn).toHaveBeenCalledOnce();
  });

  it('after a guest refuses a code, says nothing was connected', async () => {
    Object.assign(api, { deny: vi.fn().mockResolvedValue(undefined) });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Alice',
      role: 'guest',
      permissions: ['module:pc'],
    });
    const { harness, el } = await open('/ajustes/dispositivos?codigo=bcdf2345');
    const refuse = () =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Não fui eu');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(refuse()).toBeDefined();
    });
    refuse()!.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.textContent).toContain('Código recusado. Nenhum computador foi conectado.');
    });
  });

  it('offers Connect this PC only on Windows and opens its sheet', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS);
    const { harness, el } = await open('/ajustes/dispositivos');
    const find = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
    expect(find('Conectar Este PC').classList.contains('primary')).toBe(true);
    expect(el.textContent).not.toContain('abra esta tela nele');
    find('Conectar Este PC').click();
    harness.detectChanges();
    expect(el.querySelector('app-connect-sheet')).not.toBeNull();
    find('Fechar').click();
    harness.detectChanges();
    expect(el.querySelector('app-connect-sheet')).toBeNull();
  });

  it('on other systems hides the action and says the connector is for a Windows PC', async () => {
    const { el } = await open('/ajustes/dispositivos');
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).not.toContain('Conectar Este PC');
    expect(el.textContent).toContain('Para conectar um PC, abra esta tela nele (Windows).');
  });
});

describe('devices route', () => {
  it('renders the page lazily, inside the shell, under Configurações', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        { provide: DevicesApi, useValue: { list: () => Promise.resolve([]) } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/ajustes/dispositivos');
    const root = harness.routeNativeElement as HTMLElement;
    expect(root.matches('app-shell')).toBe(true);
    expect(root.querySelector('app-devices-page')).not.toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('Dispositivos');
  });

  it('serves the same page at the address the agent QR points to', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        {
          provide: DevicesApi,
          useValue: {
            list: () => Promise.resolve([]),
            connectByCode: () => Promise.resolve({ id: 'pc-1', name: 'PC da Sala' }),
          },
        },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/ajustes/dispositivos?codigo=bcdf2345');
    const root = harness.routeNativeElement as HTMLElement;
    expect(root.querySelector('app-devices-page')).not.toBeNull();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(root.querySelector('app-scan-connect')?.textContent).toContain('PC da Sala conectado');
    });
    expect(root.querySelector('app-pair-sheet')).toBeNull();
  });
});
