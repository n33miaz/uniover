import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { DeviceAgent, DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';
import { PairSheet } from './pair-sheet';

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
