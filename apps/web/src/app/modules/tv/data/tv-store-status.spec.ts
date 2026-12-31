import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvSelection } from './tv-selection';
import { type TvStatus, TvStoreStatus, TvStoreStatusHost, appOnlyText } from './tv-store-status';
import type { TvStorePhone } from './tv-store-phone';
import type { TvLink } from './tv-store';
import { type TvState, dayClockText } from './tv-types';

const SINCE = '2026-10-28T19:24:00';

const tvState = (over: Partial<TvState> = {}): TvState => ({
  power: 'on',
  volume: 10,
  app: null,
  connection: 'hot',
  agentOnline: true,
  updatedAt: null,
  ...over,
});

const agentOff = (offlineSince: string | null = null): TvState =>
  tvState({ agentOnline: false, offlineSince });

describe('TvStoreStatus', () => {
  const selected = signal<{ id: string } | undefined>(undefined);
  const pending = signal<readonly { tvId: string }[]>([]);

  let world: {
    currentAccount: boolean;
    identified: boolean;
    listFirst: boolean;
    link: TvLink;
    state: TvState | null;
    notConfigured: boolean;
    agentUnavailable: boolean;
    readTimedOut: boolean;
    wakingTimedOut: boolean;
    seenAt: string | null;
    carries: boolean;
    only: boolean;
    accepts: boolean;
    needsPermission: boolean;
    unread: boolean;
    paired: boolean;
    saysOff: boolean;
    turningOn: boolean;
    mode: 'standby' | 'off';
    unreached: TvStatus | null;
  };

  const unreachedStatus = vi.fn<(agentOnline: boolean, alone?: boolean) => TvStatus | null>(
    () => world.unreached,
  );

  const phone = {
    tv: () => ({ status: { mode: world.mode } }),
    carries: () => world.carries,
    only: () => world.only,
    accepts: () => world.accepts,
    needsPermission: () => world.needsPermission,
    unread: () => world.unread,
    paired: () => world.paired,
    saysOff: () => world.saysOff,
    turningOn: () => world.turningOn,
    unreachedStatus,
  } as unknown as TvStorePhone;

  const host: TvStoreStatusHost = {
    currentAccount: () => world.currentAccount,
    identified: () => world.identified,
    listFirst: () => world.listFirst,
    link: () => world.link,
    state: () => world.state,
    notConfigured: () => world.notConfigured,
    agentUnavailable: () => world.agentUnavailable,
    readTimedOut: () => world.readTimedOut,
    wakingTimedOut: () => world.wakingTimedOut,
    seenAtText: () => world.seenAt,
    phone,
  };

  /** A new instance for each reading: the host of the test is not made of signals. */
  const make = (over: Partial<typeof world> = {}): TvStoreStatus => {
    Object.assign(world, over);
    return TestBed.runInInjectionContext(() => new TvStoreStatus(host));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    selected.set({ id: 'tv-1' });
    pending.set([]);
    world = {
      currentAccount: true,
      identified: true,
      listFirst: false,
      link: 'live' as TvLink,
      state: tvState(),
      notConfigured: false,
      agentUnavailable: false,
      readTimedOut: false,
      wakingTimedOut: false,
      seenAt: null,
      carries: false,
      only: false,
      accepts: false,
      needsPermission: false,
      unread: false,
      paired: false,
      saysOff: false,
      turningOn: false,
      mode: 'off',
      unreached: null,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: TvSelection, useValue: { selected } },
        { provide: TvPermissionService, useValue: { pending } },
      ],
    });
  });

  it('says that a TV without a PC works only through the app', () => {
    expect(appOnlyText()).toContain('só pelo app Android');
  });

  describe('agentOffText', () => {
    it('writes since when the computer is off', () => {
      const text = make({ state: agentOff(SINCE) }).agentOffText();

      expect(text).toBe(`PC Desligado desde ${dayClockText(SINCE)}`);
      expect(text).toMatch(/28\/10 19:24$/);
    });

    it.each([
      ['no state', null],
      ['no offlineSince field', tvState()],
      ['a null offlineSince', agentOff(null)],
      ['an empty offlineSince', agentOff('')],
      ['an unreadable date', agentOff('not-a-date')],
    ])('is null with %s', (_, state) => {
      expect(make({ state }).agentOffText()).toBeNull();
    });
  });

  describe('lastKnownStatus', () => {
    it('is null when what is held belongs to another account', () => {
      expect(make({ currentAccount: false }).lastKnownStatus()).toBeNull();
    });

    it('is null before any state', () => {
      expect(make({ state: null }).lastKnownStatus()).toBeNull();
    });

    it('puts the agent being off above the connection', () => {
      const state = tvState({ agentOnline: false, connection: 'not_paired' });

      expect(make({ state }).lastKnownStatus()).toBe('agent-off');
    });

    it.each([
      ['hot', 'hot'],
      ['not_paired', 'not-paired'],
      ['waking', 'tv-waking'],
      ['unknown', 'loading'],
      ['hibernating', 'hibernating'],
      ['disconnected', 'tv-unreachable'],
    ] as const)('reads connection "%s" as "%s"', (connection, expected) => {
      expect(make({ state: tvState({ connection }) }).lastKnownStatus()).toBe(expected);
    });

    it.each([
      ['the TV in use waits for the permission', { id: 'tv-1' }, 'tv-1', 'permission-needed'],
      ['another TV waits for it', { id: 'tv-1' }, 'tv-2', 'tv-unreachable'],
      ['no TV is selected', undefined, 'tv-1', 'tv-unreachable'],
    ])('for a disconnected TV, when %s', (_, tv, pendingId, expected) => {
      selected.set(tv);
      pending.set([{ tvId: pendingId }]);

      const state = tvState({ connection: 'disconnected' });

      expect(make({ state }).lastKnownStatus()).toBe(expected);
    });
  });

  describe('status', () => {
    it('is "hot" whenever the phone carries the TV, even without network', () => {
      const status = make({ carries: true, link: 'offline', state: agentOff(SINCE) }).status();

      expect(status).toBe('hot');
      expect(unreachedStatus).not.toHaveBeenCalled();
    });

    it('is "offline" without network when the phone has nothing to say', () => {
      expect(make({ link: 'offline' }).status()).toBe('offline');
      expect(unreachedStatus).toHaveBeenCalledWith(false, true);
    });

    it('lets the phone speak for its TV without network', () => {
      expect(make({ link: 'offline', unreached: 'app-unpaired' }).status()).toBe('app-unpaired');
    });

    it.each([
      [true, tvState()],
      [false, agentOff()],
      [false, null],
    ])('tells the phone that the agent is online: %s', (online, state) => {
      make({ state }).status();

      expect(unreachedStatus).toHaveBeenCalledWith(online, false);
    });

    it.each<[string, Parameters<typeof make>[0]]>([
      ['is off', { state: agentOff(SINCE) }],
      ['does not answer the server', { agentUnavailable: true }],
      ['was never chosen', { notConfigured: true, state: null }],
      ['does not reach the TV', { state: tvState({ connection: 'disconnected' }) }],
      ['is not paired with the TV', { state: tvState({ connection: 'not_paired' }) }],
    ])('leaves the TV to the phone that paired it when the PC %s', (_, over) => {
      const online = over?.state?.agentOnline ?? world.state!.agentOnline;
      const asked = over?.state === null ? false : online;
      expect(make({ ...over, paired: true, unreached: 'tv-off' }).status()).toBe('tv-off');
      expect(unreachedStatus).toHaveBeenCalledWith(asked, true);
    });

    it.each([
      [undefined, 'tv-off'],
      [null, 'tv-off'],
      ['tv_off', 'tv-off'],
      ['tv_standby', 'hot'],
      ['tv_sleep', 'hot'],
      ['ready', 'hot'],
    ] as const)('with the power off and the link %s is "%s"', (link, expected) => {
      const store = make({ state: tvState({ power: 'off', link }) });
      expect(store.status()).toBe(expected);
      expect(store.canSend()).toBe(true);
      expect(store.offWithinReach()).toBe(expected === 'tv-off');
    });

    it('is off when the TV tells the phone so, and the keys still leave', () => {
      const store = make({ carries: true, saysOff: true, state: agentOff(SINCE) });
      expect(store.status()).toBe('tv-off');
      expect(store.canSend()).toBe(true);
      expect(store.offWithinReach()).toBe(true);
    });

    it('is turning on while the phone does it, and never blames the PC meanwhile', () => {
      for (const carries of [false, true]) {
        const store = make({ turningOn: true, carries, saysOff: carries, state: agentOff(SINCE) });
        expect(store.status()).toBe('tv-waking');
        expect(store.disabledReason()).toBe('Ligando a TV. Aguarde a resposta dela.');
      }
    });

    it('lets the phone speak before the server', () => {
      const status = make({ unreached: 'app-only', notConfigured: true }).status();

      expect(status).toBe('app-only');
    });

    it.each<[string, Parameters<typeof make>[0], TvStatus]>([
      ['no computer set up', { notConfigured: true, link: 'waking' }, 'unconfigured'],
      ['a waking server over a PC off', { link: 'waking', state: agentOff(SINCE) }, 'loading'],
      ['a PC off since a known time', { state: agentOff(SINCE), agentUnavailable: true }, 'pc-off'],
      ['an agent off without the time', { state: agentOff() }, 'agent-off'],
      ['an agent confirmed down', { agentUnavailable: true }, 'agent-off'],
      ['no state yet', { state: null }, 'loading'],
      ['a first read past its deadline', { state: null, readTimedOut: true }, 'unresponsive'],
      ['a sleeping session', { state: tvState({ connection: 'hibernating' }) }, 'hot'],
      ['a TV turning on', { state: tvState({ connection: 'waking' }) }, 'tv-waking'],
      [
        'a TV turning on for too long',
        { state: tvState({ connection: 'waking' }), wakingTimedOut: true },
        'unresponsive',
      ],
    ])('reads %s', (_, over, expected) => {
      expect(make(over).status()).toBe(expected);
    });

    it('claims nothing from what belongs to another account', () => {
      const status = make({
        currentAccount: false,
        notConfigured: true,
        readTimedOut: true,
        state: agentOff(SINCE),
      }).status();

      expect(status).toBe('loading');
    });
  });

  describe('canSend and keysLive', () => {
    it.each<[string, Parameters<typeof make>[0], boolean]>([
      ['everything in order', {}, true],
      ['no state yet', { state: null }, true],
      ['a waking server', { link: 'waking' }, true],
      ['another account', { currentAccount: false, carries: true }, false],
      ['an unknown account', { identified: false, carries: true }, false],
      ['the TV list not there yet', { listFirst: true, carries: true }, false],
      ['the phone carrying, without network', { carries: true, link: 'offline' }, true],
      ['a phone TV that accepts', { only: true, accepts: true, link: 'offline' }, true],
      ['a phone TV that does not accept', { only: true }, false],
      ['no network', { link: 'offline' }, false],
      ['no computer set up', { notConfigured: true }, false],
      ['an agent confirmed down', { agentUnavailable: true }, false],
      ['a TV not paired', { state: tvState({ connection: 'not_paired' }) }, false],
      ['an agent off', { state: agentOff() }, false],
    ])('with %s', (_, over, expected) => {
      const store = make(over);

      expect(store.canSend()).toBe(expected);
      expect(store.keysLive()).toBe(expected);
    });

    it('keeps the keys live with the PC off, so a touch can try again', () => {
      const store = make({ state: agentOff(SINCE) });

      expect(store.pcOff()).toBe(true);
      expect(store.canSend()).toBe(false);
      expect(store.keysLive()).toBe(true);
    });
  });

  describe('disabledReason', () => {
    it.each<[string, Parameters<typeof make>[0], string]>([
      ['no answer to the first read', { state: null, readTimedOut: true }, 'não recebeu resposta'],
      ['a TV turning on', { state: tvState({ connection: 'waking' }) }, 'TV ligando'],
      [
        'a TV out of reach',
        { state: tvState({ connection: 'disconnected' }) },
        'Não alcançamos a TV',
      ],
    ])('warns about %s with the buttons on', (_, over, text) => {
      const store = make(over);

      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toContain(text);
    });

    it('asks for "Permitir" with the buttons on', () => {
      pending.set([{ tvId: 'tv-1' }]);

      const store = make({ state: tvState({ connection: 'disconnected' }) });

      expect(store.disabledReason()).toContain('Permitir na tela da TV');
    });

    it('is null when there is nothing to say', () => {
      expect(make().disabledReason()).toBeNull();
    });

    it('says when the state was seen, without network', () => {
      const reason = make({ link: 'offline', seenAt: '19:24' }).disabledReason();

      expect(reason).toContain('Sem rede');
      expect(reason).toContain('Estado visto às 19:24.');
    });

    it.each([null, ''])('leaves the time out when it is %j', (seenAt) => {
      expect(make({ link: 'offline', seenAt }).disabledReason()).toBe(
        'Sem rede: o controle precisa de internet.',
      );
    });

    it.each<[string, Parameters<typeof make>[0], string]>([
      ['a TV only for the app', { only: true, unreached: 'app-only' }, 'só pelo app Android'],
      ['a phone not paired', { only: true, unreached: 'app-unpaired' }, 'ainda não foi pareado'],
      [
        'a missing network permission',
        { only: true, needsPermission: true },
        'dispositivos da rede',
      ],
      ['unread TVs of the app', { only: true, unread: true }, 'não recebeu resposta'],
      [
        'a last state not paired',
        { state: tvState({ connection: 'not_paired' }) },
        'não está pareada',
      ],
      ['a phone status not paired', { only: true, unreached: 'not-paired' }, 'não está pareada'],
      ['no computer set up', { notConfigured: true }, 'Nenhum computador foi configurado'],
      ['an agent off without the time', { state: agentOff() }, 'está desligado'],
    ])('explains %s', (_, over, text) => {
      const store = make(over);

      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain(text);
    });

    it('says only what to do about a silent TV, and nothing about the PC, when the phone controls it', () => {
      const store = make({ state: agentOff(SINCE), paired: true, unreached: 'tv-off' });
      expect(store.disabledReason()).toBe('Ligue a TV e use o mesmo Wi-Fi.');
      expect(store.pcOff()).toBe(false);
      expect(store.tapRetries()).toBe(true);
      expect(store.keysLive()).toBe(true);
      expect(make({ unreached: 'loading' }).disabledReason()).toBeNull();
    });

    it('says that the TV is off when the phone read it in standby', () => {
      const store = make({ paired: true, unreached: 'tv-off', mode: 'standby' });
      expect(store.disabledReason()).toBe('A TV está desligada ou fora da rede.');
    });

    it('says since when the PC is off', () => {
      const store = make({ state: agentOff(SINCE) });

      expect(store.disabledReason()).toBe(store.agentOffText());
    });

    it('does not say that no computer is set up for another account', () => {
      const store = make({ currentAccount: false, notConfigured: true });

      expect(store.disabledReason()).toContain('está desligado');
    });
  });
});
