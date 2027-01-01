import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { DeviceAgent, DevicesApi } from './devices-api';
import { DevicesPage } from './devices.page';
import { GuestPairSheet } from './guest-pair-sheet';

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
          useValue: { isGuest: () => true, knownPermissions: () => permissions, user: () => null },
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
});
