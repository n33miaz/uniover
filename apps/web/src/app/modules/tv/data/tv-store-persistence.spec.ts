import { TestBed } from '@angular/core/testing';
import { TV_CONFIG, type TvConfig } from './tv-config';
import { HOT, makeShortcut } from '../tv-test-kit';
import { TvPcBack } from './tv-pc-back';
import { tvIconsCacheKey, tvStateCacheKey } from './tv-state-cache';
import type { TvShortcut, TvState } from './tv-types';
import { TvStorePersistence, type TvStorePersistenceHost } from './tv-store-persistence';

const ACCOUNT = 'conta-a';
const ICON_A = 'data:image/png;base64,AAAA';
const ICON_B = 'data:image/png;base64,BBBB';

const flags = {
  account: ACCOUNT as string | null,
  scope: null as string | null,
  state: null as TvState | null,
  seenAt: null as number | null,
  shortcuts: null as TvShortcut[] | null,
  linkOffline: false,
};

let watchWakingCalls: boolean[];
let stateClearedCalls: number;
let persistence: TvStorePersistence;

function makeHost(): TvStorePersistenceHost {
  watchWakingCalls = [];
  stateClearedCalls = 0;
  return {
    account: () => flags.account,
    scope: () => flags.scope,
    state: () => flags.state,
    setState: (value) => {
      flags.state = value;
    },
    seenAt: () => flags.seenAt,
    setSeenAt: (value) => {
      flags.seenAt = value;
    },
    shortcuts: () => flags.shortcuts,
    restoreShortcuts: (value) => {
      flags.shortcuts = value;
    },
    linkOffline: () => flags.linkOffline,
    watchWaking: (waking) => {
      watchWakingCalls.push(waking);
    },
    stateCleared: () => {
      stateClearedCalls++;
    },
  } satisfies TvStorePersistenceHost;
}

describe('tv-store-persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    flags.account = ACCOUNT;
    flags.scope = null;
    flags.state = null;
    flags.seenAt = null;
    flags.shortcuts = null;
    flags.linkOffline = false;
    vi.restoreAllMocks();
    TestBed.configureTestingModule({
      providers: [{ provide: TV_CONFIG, useValue: { stateFreshMs: 60_000 } as TvConfig }],
    });
    persistence = TestBed.runInInjectionContext(() => new TvStorePersistence(makeHost()));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('hydrate', () => {
    it('traz o estado, a hora e os atalhos guardados na visita anterior', () => {
      flags.state = HOT;
      flags.seenAt = 1_000;
      flags.shortcuts = [makeShortcut(1), makeShortcut(2)];
      persistence.persist();

      flags.state = null;
      flags.seenAt = null;
      flags.linkOffline = true;

      persistence.hydrate();

      const restored = flags.shortcuts;
      expect(flags.state).toMatchObject(HOT);
      expect(flags.seenAt).toBe(1_000);
      expect(restored?.map((item) => item.id)).toEqual(['s1', 's2']);
      expect(watchWakingCalls).toEqual([false]);
    });

    it('recomeça o vigia da "TV ligando" quando o estado guardado está assim', () => {
      flags.state = { ...HOT, connection: 'waking' };
      flags.seenAt = 1_000;
      flags.linkOffline = true;
      persistence.persist();

      flags.state = null;
      flags.seenAt = null;

      persistence.hydrate();

      expect(watchWakingCalls).toEqual([true]);
    });

    it('não traz nada quando há rede', () => {
      flags.state = HOT;
      flags.seenAt = 1_000;
      flags.shortcuts = [makeShortcut(1)];
      persistence.persist();

      flags.state = null;
      flags.seenAt = null;
      flags.shortcuts = null;

      persistence.hydrate();

      expect(flags.state).toBeNull();
      expect(flags.shortcuts).toBeNull();
      expect(watchWakingCalls).toHaveLength(0);
    });

    it('não traz nada sem conta', () => {
      flags.state = HOT;
      flags.seenAt = 1_000;
      flags.shortcuts = [makeShortcut(1)];
      persistence.persist();

      flags.state = null;
      flags.seenAt = null;
      flags.shortcuts = null;
      flags.account = null;

      persistence.hydrate();

      expect(flags.state).toBeNull();
      expect(flags.shortcuts).toBeNull();
    });

    it('não traz nada quando não há o que está guardado', () => {
      flags.linkOffline = true;

      persistence.hydrate();

      expect(flags.state).toBeNull();
      expect(flags.seenAt).toBeNull();
      expect(flags.shortcuts).toBeNull();
      expect(watchWakingCalls).toHaveLength(0);
    });
  });

  describe('persist', () => {
    it('guarda o estado, a hora e os atalhos da conta, sem os ícones', () => {
      flags.state = HOT;
      flags.seenAt = 1_000;
      flags.shortcuts = [makeShortcut(1, { iconDataUri: ICON_A }), makeShortcut(2)];
      persistence.persist();

      const stored = JSON.parse(localStorage.getItem(tvStateCacheKey(ACCOUNT))!);
      expect(stored.state).toMatchObject(HOT);
      expect(stored.seenAt).toBe(1_000);
      expect(stored.shortcuts.map((item: TvShortcut) => item.iconDataUri)).toEqual([null, null]);
      expect(localStorage.getItem(tvIconsCacheKey(ACCOUNT))).toBeNull();
    });

    it('não guarda sem conta, nem sem estado, nem sem hora', () => {
      const key = tvStateCacheKey(ACCOUNT);

      flags.seenAt = 1_000;
      persistence.persist();
      expect(localStorage.getItem(key)).toBeNull();

      flags.state = HOT;
      flags.seenAt = null;
      persistence.persist();
      expect(localStorage.getItem(key)).toBeNull();

      flags.account = null;
      persistence.persist();
      expect(localStorage.getItem(key)).toBeNull();
      expect(localStorage.length).toBe(0);
    });
  });

  describe('forgetOldState', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 9, 19, 14, 30));
    });

    it('esquece o estado velho, mais velho que o frescor, e limpa o que se sabia do agente', () => {
      flags.state = HOT;
      flags.seenAt = Date.now() - 120_000;

      persistence.forgetOldState();

      expect(flags.state).toBeNull();
      expect(flags.seenAt).toBeNull();
      expect(stateClearedCalls).toBe(1);
    });

    it('mantém o estado recente', () => {
      flags.state = HOT;
      flags.seenAt = Date.now() - 10_000;

      persistence.forgetOldState();

      expect(flags.state).toBe(HOT);
      expect(flags.seenAt).toBe(Date.now() - 10_000);
      expect(stateClearedCalls).toBe(0);
    });

    it('não faz nada sem hora guardada', () => {
      flags.state = HOT;
      flags.seenAt = null;

      persistence.forgetOldState();

      expect(flags.state).toBe(HOT);
      expect(stateClearedCalls).toBe(0);
    });
  });

  describe('discardLegacy', () => {
    it('apaga as chaves sem conta, e só elas', () => {
      localStorage.setItem('uniover.tv.last-state', 'antigo');
      localStorage.setItem('uniover.tv.app-icons', 'antigo');
      localStorage.setItem(tvStateCacheKey(ACCOUNT), 'da-conta');

      persistence.discardLegacy(ACCOUNT);

      expect(localStorage.getItem('uniover.tv.last-state')).toBeNull();
      expect(localStorage.getItem('uniover.tv.app-icons')).toBeNull();
      expect(localStorage.getItem(tvStateCacheKey(ACCOUNT))).toBe('da-conta');
    });

    it('sem conta não apaga nada', () => {
      localStorage.setItem('uniover.tv.last-state', 'antigo');

      persistence.discardLegacy(null);

      expect(localStorage.getItem('uniover.tv.last-state')).toBe('antigo');
    });
  });

  describe('salvar ícones', () => {
    it('mantém os ícones à parte do estado da conta', () => {
      flags.shortcuts = [
        makeShortcut(1, { iconDataUri: ICON_A }),
        makeShortcut(2, { iconDataUri: ICON_B }),
      ];
      persistence.saveIcons(ACCOUNT, flags.shortcuts);

      expect(JSON.parse(localStorage.getItem(tvIconsCacheKey(ACCOUNT))!)).toEqual({
        s1: ICON_A,
        s2: ICON_B,
      });
      expect(localStorage.getItem(tvStateCacheKey(ACCOUNT))).toBeNull();
    });

    it('após reset, grava os ícones de novo (a conta mudou)', () => {
      flags.shortcuts = [makeShortcut(1, { iconDataUri: ICON_A })];
      persistence.saveIcons(ACCOUNT, flags.shortcuts);

      persistence.reset();
      flags.shortcuts = [makeShortcut(2, { iconDataUri: ICON_B })];
      persistence.saveIcons(ACCOUNT, flags.shortcuts);

      expect(JSON.parse(localStorage.getItem(tvIconsCacheKey(ACCOUNT))!)).toEqual({
        s2: ICON_B,
      });
    });
  });

  it('tells that the PC is back once for each state that arrives with it connected', () => {
    const back = vi.fn();
    TestBed.inject(TvPcBack).listen(back);
    flags.state = { ...HOT, agentOnline: false };
    flags.seenAt = 1;
    persistence.persist();
    expect(back).not.toHaveBeenCalled();
    flags.state = HOT;
    flags.seenAt = 2;
    persistence.persist();
    flags.shortcuts = [];
    persistence.persist();
    expect(back).toHaveBeenCalledTimes(1);
  });
});
