import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvAdbPermission } from './tv-adb-permission';
import { TvSelection } from './tv-selection';
import { TvStore, tvIconsCacheKey, tvStateCacheKey } from './tv-store';
import { TvShortcut, TvSummary } from './tv-types';
import {
  ACCOUNT,
  api,
  configure,
  createTvStore,
  disposeTvStore,
  emit,
  events,
  flush,
  help,
  hot,
  identify,
  online,
  open,
  problem,
  shortcut,
} from './tv-store-harness';

describe('TvStore', () => {
  let store: TvStore;
  const started = async () => {
    store.start();
    await flush();
  };

  beforeEach(() => {
    store = createTvStore();
  });

  afterEach(() => disposeTvStore(store));

  describe('several TVs', () => {
    const tvOf = (id: string, isDefault = false, extra: Partial<TvSummary> = {}): TvSummary => ({
      id,
      name: id,
      isDefault,
      agentSlug: null,
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
      ...extra,
    });
    const CASA = tvOf('casa', true);
    const AMIGO = tvOf('amigo');
    const selection = () => TestBed.inject(TvSelection);
    /** Uma promessa que o teste resolve quando quiser (a resposta que demora). */
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      return { promise, resolve, reject };
    };

    afterEach(() => localStorage.clear());

    for (const [name, act, sent] of [
      ['a cleanup', () => store.cleanup(), api.cleanup],
      ['opening settings', () => store.openSettings('WIFI'), api.openSettings],
      ['an app launch', () => store.launch(shortcut(1)), api.launch],
    ] as const) {
      it(`${name} still waiting for presence is not sent after switching TV`, async () => {
        const capabilities = [...CASA.capabilities, 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([
          { ...CASA, capabilities },
          { ...AMIGO, capabilities },
        ]);
        await started();
        const presence = deferred<void>();
        api.presence.mockReturnValueOnce(presence.promise);
        const pending = act();
        await flush();
        store.selectTv('amigo');
        presence.resolve();
        await expect(pending).resolves.toBe(false);
        expect(sent).not.toHaveBeenCalled();
        expect(store.notice()).toBeNull();
        expect(help()).toBeNull();
      });
    }

    it.each([
      ['opening the settings', () => api.openSettings, () => store.openSettings('WIFI')],
      ['the cleaning', () => api.cleanup, () => store.cleanup()],
      ['refreshing the app list', () => api.refreshShortcuts, () => store.refreshShortcuts()],
    ])(
      'a late success of %s on the previous TV does not confirm the permission of this one',
      async (_name, call, run) => {
        const capabilities = [...(CASA.capabilities ?? []), 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([{ ...CASA, capabilities }, AMIGO]);
        await started();
        const held = deferred<never>();
        call().mockReturnValueOnce(held.promise);
        const pending = run();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(call()).toHaveBeenCalledTimes(1);
        store.selectTv('amigo');
        const permission = TestBed.inject(TvAdbPermission);
        permission.denied();
        held.resolve(undefined as never);
        await pending;
        expect(permission.needs()).toBe(true);
      },
    );

    it('names the only TV in the stream once it is known, and a second opening does not reopen it', async () => {
      api.tvs.mockResolvedValue([CASA]);
      await started();
      expect(open.mock.calls.map(([path]) => path)).toEqual([
        '/api/v1/tv/events',
        '/api/v1/tv/events?tvId=casa',
      ]);
      expect(events.observed).toBe(true);
      expect(store.multiple()).toBe(false);
      // O que já se sabia fica: é a mesma TV.
      expect(store.state()?.volume).toBe(22);
      expect(store.shortcuts()).toHaveLength(2);
      await store.refreshTvs();
      expect(open).toHaveBeenCalledTimes(2);

      // Outra visita neste aparelho: o fluxo já abre com o id e não se refaz.
      store.stop();
      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      store = TestBed.inject(TvStore);
      open.mockClear();
      await started();
      expect(open.mock.calls.map(([path]) => path)).toEqual(['/api/v1/tv/events?tvId=casa']);
    });

    it('stays on the TV on the screen when another one, the default, reaches the account', async () => {
      api.tvs.mockResolvedValue([AMIGO]);
      await started();
      const streams = open.mock.calls.length;
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await store.refreshTvs();
      expect(store.multiple()).toBe(true);
      expect(store.selectedTv()?.id).toBe('amigo');
      expect(selection().tvId()).toBe('amigo');
      expect(open).toHaveBeenCalledTimes(streams);
      expect(store.state()?.volume).toBe(22);
    });

    it('keeps the plain events path when the list of TVs cannot be read', async () => {
      api.tvs.mockRejectedValue(problem(404));
      await started();
      expect(store.tvs()).toBeNull();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events');
      expect(store.state()?.volume).toBe(22);
    });

    it('adopts the first TV of the list, naming it in the stream without losing what is on the screen', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(store.multiple()).toBe(true);
      expect(store.selectedTv()?.id).toBe('casa');
      expect(open.mock.calls.map(([path]) => path)).toEqual([
        '/api/v1/tv/events',
        '/api/v1/tv/events?tvId=casa',
      ]);
      expect(store.state()?.volume).toBe(22);
    });

    it('opens the stream already on the TV the person had chosen', async () => {
      selection().setTvs([CASA, AMIGO]);
      selection().select('amigo');
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=amigo');
      expect(store.selectedTv()?.id).toBe('amigo');
    });

    it('switching erases what was known about the previous TV at once and reopens the stream on the new one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(store.shortcuts()).not.toBeNull();
      open.mockClear();
      const gate = deferred<TvShortcut[]>();
      api.shortcuts.mockReturnValueOnce(gate.promise);

      store.selectTv('amigo');
      // Nada da TV anterior aparece na nova enquanto ela não responde.
      expect(store.state()).toBeNull();
      expect(store.shortcuts()).toBeNull();
      expect(store.status()).toBe('loading');
      expect(store.selectedTv()?.id).toBe('amigo');
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=amigo');

      gate.resolve([shortcut(7)]);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s7']);
      expect(store.status()).toBe('hot');
    });

    it('does nothing when the chosen TV is the one already in use', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      open.mockClear();
      store.selectTv('casa');
      await flush();
      expect(open).not.toHaveBeenCalled();
      expect(store.state()).not.toBeNull();
    });

    it('never paints on the new TV what the previous one answers late', async () => {
      selection().setTvs([CASA, AMIGO]);
      const lateState = deferred<unknown>();
      const lateShortcuts = deferred<TvShortcut[]>();
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      api.state.mockReturnValueOnce(lateState.promise);
      api.shortcuts.mockReturnValueOnce(lateShortcuts.promise);
      await started();

      api.shortcuts.mockResolvedValue([shortcut(5)]);
      store.selectTv('amigo');
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s5']);

      lateState.resolve({ ...hot, volume: 99 });
      lateShortcuts.resolve([shortcut(9)]);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s5']);
      expect(store.state()?.volume).toBe(22);
    });

    it('does not show on the new TV the error of a key sent to the previous one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const gate = deferred<void>();
      api.sendKey.mockReturnValueOnce(gate.promise);
      const sending = store.sendKey('HOME');
      store.selectTv('amigo');
      await flush();
      gate.reject(problem(500));
      await expect(sending).resolves.toBe(false);
      expect(store.notice()).toBeNull();
      expect(store.inFlightKeys()).toBe(0);
    });

    it.each([
      ['a power off', () => api.powerOff, () => store.powerOff()],
      ['a text', () => api.sendText, () => store.sendText('oi')],
      ['a cleanup', () => api.cleanup, () => store.cleanup()],
      ['opening the settings', () => api.openSettings, () => store.openSettings('WIFI')],
    ])(
      '%s that fails late on the previous TV says nothing about this one',
      async (_name, call, run) => {
        const capabilities = [...(CASA.capabilities ?? []), 'tv.text', 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([{ ...CASA, capabilities }, AMIGO]);
        await started();
        const held = deferred<never>();
        call().mockReturnValueOnce(held.promise);
        const pending = run();
        await flush();
        expect(call()).toHaveBeenCalledTimes(1);
        // Nothing read of the new TV yet: no newer state hides what a late failure would leave.
        api.state.mockReturnValue(new Promise(() => undefined));
        store.selectTv('amigo');
        await flush();
        held.reject(problem(503, 'agent-offline'));
        await pending;
        expect(store.status()).toBe('loading');
        expect(store.canSend()).toBe(true);
        expect(store.notice()).toBeNull();
        expect(help()).toBeNull();
      },
    );

    it('does not say on the new TV that the previous one was turned off', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const held = deferred();
      api.powerOff.mockReturnValueOnce(held.promise);
      const pending = store.powerOff();
      store.selectTv('amigo');
      held.resolve('off');
      await expect(pending).resolves.toBeNull();
      expect(store.notice()).toBeNull();
    });

    it('drops the order being saved for the previous TV instead of painting it on the new one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const gate = deferred<TvShortcut[]>();
      api.reorderShortcuts.mockReturnValueOnce(gate.promise);
      const saving = store.reorder(['s2', 's1']);
      api.shortcuts.mockResolvedValue([shortcut(7)]);
      store.selectTv('amigo');
      await flush();

      gate.resolve([shortcut(2), shortcut(1)]);
      await expect(saving).resolves.toBe(false);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s7']);
      expect(store.notice()).toBeNull();
    });

    it('stamps the last state it keeps with the TV it belongs to', async () => {
      selection().setTvs([CASA, AMIGO]);
      selection().select('amigo');
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(JSON.parse(localStorage.getItem(tvStateCacheKey(ACCOUNT)) ?? 'null').tv).toBe('amigo');
    });

    it('shows offline only the last state of the TV in use, never the one of another', async () => {
      const cached = (tv: string | null) =>
        JSON.stringify({ tv, state: hot, seenAt: Date.now() - 60_000, shortcuts: [shortcut(1)] });
      online.set(false);
      selection().setTvs([CASA, AMIGO]);

      // A TV padrão, com o guardado de outra TV: nada vale.
      localStorage.setItem(tvStateCacheKey(ACCOUNT), cached('amigo'));
      store.start();
      await flush();
      expect(store.state()).toBeNull();
      expect(store.shortcuts()).toBeNull();
      store.stop();

      // A TV padrão com o guardado dela (ou de antes de haver várias, sem o campo): vale.
      localStorage.setItem(tvStateCacheKey(ACCOUNT), cached(null));
      store.start();
      await flush();
      expect(store.state()?.volume).toBe(22);
    });

    it('reads the list again when the agent comes back, because its capabilities arrive with its hello', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const reads = api.tvs.mock.calls.length;
      emit('tv.state', { ...hot, agentOnline: false });
      await flush();
      expect(api.tvs.mock.calls.length).toBe(reads);
      emit('tv.state', hot);
      await flush();
      expect(api.tvs.mock.calls.length).toBe(reads + 1);
    });

    it('does not offer cleanup or typing on a Samsung, and does not even send them', async () => {
      const samsung = tvOf('sam', true, {
        kind: 'samsung',
        capabilities: ['tv.remote', 'tv.kind.samsung'],
      });
      api.tvs.mockResolvedValue([samsung]);
      await started();
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.cleanup).not.toHaveBeenCalled();
      await expect(store.sendText('oi')).resolves.toMatchObject({ kind: 'forbidden' });
      expect(api.sendText).not.toHaveBeenCalled();
    });

    describe('when another account signs in on the same page', () => {
      const session = () => TestBed.inject(SessionState);
      const SALA = tvOf('sala', true);
      const QUARTO = tvOf('quarto');
      /** O `tvId` com que a API de verdade sairia em cada chamada: ela o lê do `TvSelection` na hora de sair. */
      let seen: { call: string; tvId: string | null }[];
      const record = <T>(call: 'state' | 'shortcuts' | 'wake', result: () => Promise<T>) =>
        api[call].mockImplementation(() => {
          seen.push({ call, tvId: selection().tvId() });
          return result();
        });

      beforeEach(() => {
        seen = [];
        // A primeira conta nasce antes do store, como uma página aberta já autenticada; a troca que o grupo exercita é A → B.
        TestBed.resetTestingModule();
        configure();
        identify('conta-a');
        store = TestBed.inject(TvStore);
      });

      it('shows nothing of the previous account and asks nothing about its TVs', async () => {
        identify('conta-a');
        api.tvs.mockResolvedValue([CASA, AMIGO]);
        await started();
        expect(store.multiple()).toBe(true);
        expect(store.state()?.volume).toBe(22);

        // A sai (a tela da TV se desfaz) e B entra na mesma página, sem recarregar; as respostas de B demoram.
        store.stop();
        session().clear();
        identify('conta-b');
        const list = deferred<TvSummary[]>();
        const state = deferred<unknown>();
        const shortcuts = deferred<TvShortcut[]>();
        api.tvs.mockReturnValue(list.promise);
        record('state', () => state.promise);
        record('shortcuts', () => shortcuts.promise);
        record('wake', async () => undefined);
        open.mockClear();
        store.start();
        await flush();

        expect(store.tvs()).toBeNull();
        expect(store.selectedTv()).toBeNull();
        expect(store.multiple()).toBe(false);
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(store.status()).toBe('loading');
        // Nada vai à API nem ao fluxo antes de a lista da conta nova chegar.
        expect(seen).toEqual([]);
        expect(open).not.toHaveBeenCalled();

        list.resolve([SALA, QUARTO]);
        await flush();
        expect(store.tvs()?.map((tv) => tv.id)).toEqual(['sala', 'quarto']);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=sala');
        expect(seen.length).toBeGreaterThan(0);
        // Nenhuma chamada saiu com o `tvId` de A.
        expect(seen.every((call) => call.tvId === 'sala')).toBe(true);

        state.resolve({ ...hot, volume: 7 });
        shortcuts.resolve([shortcut(9)]);
        await flush();
        expect(store.state()?.volume).toBe(7);
        expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s9']);
      });

      it('drops a list that the previous account asked for and that only arrives after the next one signed in', async () => {
        identify('conta-a');
        const late = deferred<TvSummary[]>();
        api.tvs.mockReturnValueOnce(late.promise);
        await started();

        // Nenhuma rodada de detecção de mudanças passou entre uma conta e outra: a guarda não pode depender de um efeito.
        identify('conta-b');
        late.resolve([CASA, AMIGO]);
        await flush();

        expect(store.tvs()).toBeNull();
        expect(selection().tvId()).toBeNull();
        expect(store.selectedTv()).toBeNull();
      });

      it('closes the stream of the previous account at once and reopens it only after the list of the new one', async () => {
        identify('conta-a');
        api.tvs.mockResolvedValue([CASA, AMIGO]);
        const lateState = deferred<unknown>();
        api.state.mockReturnValueOnce(lateState.promise);
        await started();
        emit('tv.state', { ...hot, volume: 31 });
        emit('tv.shortcuts', [shortcut(5)]);
        expect(events.observed).toBe(true);
        expect(store.state()?.volume).toBe(31);
        open.mockClear();
        api.sendKey.mockClear();

        // Outra aba entrou noutra conta e esta página renovou a sessão com ela, com a tela da TV aberta.
        const list = deferred<TvSummary[]>();
        api.tvs.mockReturnValue(list.promise);
        identify('conta-b');
        // Antes mesmo de o Angular processar o efeito da sessão, a ação não pode reutilizar a TV de A.
        await expect(store.sendKey('HOME')).resolves.toBe(false);
        expect(api.sendKey).not.toHaveBeenCalled();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        TestBed.tick();
        await flush();
        expect(events.observed).toBe(false);
        expect(store.tvs()).toBeNull();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(open).not.toHaveBeenCalled();

        // O que A ainda tinha em voo chega tarde e não é pintado.
        lateState.resolve({ ...hot, volume: 99 });
        await flush();
        expect(store.state()).toBeNull();

        list.resolve([SALA]);
        await flush();
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=sala');
        expect(events.observed).toBe(true);
        expect(store.tvs()?.map((tv) => tv.id)).toEqual(['sala']);
        expect(store.state()?.volume).toBe(22);
      });

      it('stops the stream and shows nothing when the session ends with the screen still open', async () => {
        identify('conta-a');
        await started();
        expect(store.state()).not.toBeNull();

        session().clear();
        TestBed.tick();
        await flush();
        expect(events.observed).toBe(false);
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        const calls = api.state.mock.calls.length;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(api.state.mock.calls.length).toBe(calls);
      });

      it('does not show the next account, offline, the last state the previous one left on this device', async () => {
        identify('conta-a');
        await started();
        expect(store.state()?.volume).toBe(22);
        expect(store.shortcuts()).toHaveLength(2);
        store.stop();

        // A página é recarregada (outro injetor; o armazenamento fica) e B entra sem rede.
        TestBed.resetTestingModule();
        configure();
        identify('conta-b');
        store = TestBed.inject(TvStore);
        online.set(false);
        await started();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(store.status()).toBe('offline');
        store.stop();

        // O que A deixou continua à espera dela.
        TestBed.resetTestingModule();
        configure();
        identify('conta-a');
        store = TestBed.inject(TvStore);
        await started();
        expect(store.state()?.volume).toBe(22);
        expect(store.shortcuts()).toHaveLength(2);
      });

      it.each([
        ['without network', false],
        ['with network', true],
      ])(
        'drops the caches kept before there were accounts, %s, and gives them to no one',
        async (_, network) => {
          localStorage.setItem(
            'uniover.tv.last-state',
            JSON.stringify({ state: hot, seenAt: Date.now(), shortcuts: [shortcut(1)] }),
          );
          localStorage.setItem(
            'uniover.tv.app-icons',
            JSON.stringify({ s1: 'data:image/png;base64,AAAA' }),
          );
          online.set(network);
          api.state.mockRejectedValue(problem(500));
          api.shortcuts.mockRejectedValue(problem(500));
          await started();

          expect(store.state()).toBeNull();
          expect(store.shortcuts()).toBeNull();
          expect(localStorage.getItem('uniover.tv.last-state')).toBeNull();
          expect(localStorage.getItem('uniover.tv.app-icons')).toBeNull();
          expect(localStorage.getItem(tvStateCacheKey(ACCOUNT))).toBeNull();
          expect(localStorage.getItem(tvIconsCacheKey(ACCOUNT))).toBeNull();
        },
      );

      it('keeps the app icons of each account under a key of its own, even when the lists are the same', async () => {
        const icon = 'data:image/png;base64,AAAA';
        identify('conta-a');
        await started();
        emit('tv.shortcuts', [shortcut(1, { iconDataUri: icon })]);
        expect(JSON.parse(localStorage.getItem(tvIconsCacheKey('conta-a')) ?? '{}')).toEqual({
          s1: icon,
        });
        store.stop();

        identify('conta-b');
        // Depois da troca, B só abre o fluxo quando a lista dela chega; sem isso este evento não teria assinante.
        api.tvs.mockResolvedValue([SALA]);
        await started();
        emit('tv.shortcuts', [shortcut(1, { iconDataUri: icon })]);
        expect(JSON.parse(localStorage.getItem(tvIconsCacheKey('conta-b')) ?? '{}')).toEqual({
          s1: icon,
        });
        expect(localStorage.getItem(tvStateCacheKey('conta-b'))).not.toBeNull();
      });
    });
  });
});
