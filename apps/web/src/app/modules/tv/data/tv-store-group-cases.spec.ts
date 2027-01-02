import { TestBed } from '@angular/core/testing';
import { TvStore } from './tv-store';
import { TvSummary, parseState } from './tv-types';
import {
  ACCOUNT,
  api,
  configure,
  createTvStore,
  disposeTvStore,
  emit,
  flush,
  help,
  hot,
  identify,
  online,
  problem,
  serverState,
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

  describe('link state', () => {
    const linked = (state: string, extra: Record<string, unknown> = {}) => ({
      ...hot,
      ...extra,
      link: { version: 1, state },
    });
    /** O que a API serve já passado pelo `parseState`, como o `TvApi` entrega. */
    const read = (state: string, extra: Record<string, unknown> = {}) =>
      parseState(linked(state, extra))!;
    const pending = () => {
      let resolve!: (value: unknown) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      return { promise, resolve, reject };
    };

    beforeEach(() => {
      api.state.mockResolvedValue(read('ready'));
    });

    it('shows what the read says and follows the stream', async () => {
      expect(store.linkState()).toBeNull();
      await started();
      expect(store.linkState()).toBe('ready');
      emit('tv.state', linked('tv_off', { power: 'off' }));
      expect(store.linkState()).toBe('tv_off');
      emit('tv.state', linked('pc_offline', { agentOnline: false }));
      expect(store.linkState()).toBe('pc_offline');
    });

    it('never works the link out from the rest of the state', async () => {
      api.state.mockResolvedValue(parseState({ ...hot, power: 'off' }));
      await started();
      expect(store.state()?.power).toBe('off');
      expect(store.linkState()).toBeNull();
    });

    it('drops a read that answers after a newer state came by the stream', async () => {
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      await started();
      emit('tv.state', linked('tv_off', { volume: 30 }));
      slow.resolve(read('ready'));
      await flush();
      expect(store.linkState()).toBe('tv_off');
      expect(store.state()?.volume).toBe(30);
    });

    it('drops an older read that answers after a newer one', async () => {
      await started();
      const older = pending();
      const newer = pending();
      api.state.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = store.refresh();
      const second = store.refresh();
      newer.resolve(read('tv_standby'));
      await flush();
      older.resolve(read('ready'));
      await Promise.all([first, second]);
      expect(store.linkState()).toBe('tv_standby');
    });

    it('applies reads that answer in the order they were asked', async () => {
      await started();
      const older = pending();
      const newer = pending();
      api.state.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = store.refresh();
      const second = store.refresh();
      older.resolve(read('tv_off'));
      await flush();
      expect(store.linkState()).toBe('tv_off');
      newer.resolve(read('tv_sleep'));
      await Promise.all([first, second]);
      expect(store.linkState()).toBe('tv_sleep');
    });

    it('keeps the last link when a read fails', async () => {
      await started();
      api.state.mockRejectedValue(problem(500));
      await store.refresh();
      expect(store.linkState()).toBe('ready');
    });

    it('ignores a read that fails late with the PC off, after the stream said it is back', async () => {
      await started();
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      const reading = store.refresh();
      emit('tv.state', linked('ready'));
      slow.reject(problem(503, 'agent-offline'));
      await reading;
      expect(store.linkState()).toBe('ready');
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('ignores a command that fails late with the PC off, after a newer state', async () => {
      await started();
      const slow = pending();
      api.sendKey.mockReturnValueOnce(slow.promise);
      const sending = store.sendKey('MUTE');
      emit('tv.state', linked('tv_off'));
      slow.reject(problem(503, 'agent-offline'));
      expect(await sending).toBe(false);
      expect(store.linkState()).toBe('tv_off');
      expect(store.canSend()).toBe(true);
      expect(help()?.help.title).toBe('PC Desligado');
    });

    it('stops vouching for the old link when a command confirms the PC is off', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('MUTE');
      expect(store.status()).toBe('agent-off');
      expect(store.linkState()).toBeNull();
    });

    /** Uma TV que aceita os três comandos (abrir a tela de rede exige que o agente o declare). */
    const startedWithSettingsTv = async () => {
      api.tvs.mockResolvedValue([
        {
          id: 'sala',
          name: 'Sala',
          isDefault: true,
          agentSlug: null,
          kind: 'android',
          online: true,
          capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'],
        } satisfies TvSummary,
      ]);
      await started();
    };
    const afterPresence = [
      ['launch', () => store.launch(shortcut(1)), api.launch],
      ['openSettings', () => store.openSettings('WIFI'), api.openSettings],
      ['cleanup', () => store.cleanup(), api.cleanup],
    ] as const;

    it.each(afterPresence)(
      '%s: a failure is newer than a state that came while waiting for presence',
      async (_name, command, request) => {
        await startedWithSettingsTv();
        const signal = pending();
        api.presence.mockReturnValueOnce(signal.promise);
        request.mockRejectedValueOnce(problem(503, 'agent-offline'));
        const sending = command();
        await flush();
        expect(request).not.toHaveBeenCalled();
        emit('tv.state', linked('ready'));
        signal.resolve(undefined);
        expect(await sending).toBe(false);
        expect(request).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('agent-off');
        expect(store.linkState()).toBeNull();
        expect(store.canSend()).toBe(false);
      },
    );

    it.each(afterPresence)(
      '%s: a state that came with the request in flight is newer than its failure',
      async (_name, command, request) => {
        await startedWithSettingsTv();
        const slow = pending();
        request.mockReturnValueOnce(slow.promise);
        const sending = command();
        await flush();
        expect(request).toHaveBeenCalledTimes(1);
        emit('tv.state', linked('tv_off'));
        slow.reject(problem(503, 'agent-offline'));
        expect(await sending).toBe(false);
        expect(store.linkState()).toBe('tv_off');
        expect(store.canSend()).toBe(true);
      },
    );

    it('does not let a read asked before that confirmation bring the old link back', async () => {
      await started();
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      const reading = store.refresh();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('MUTE');
      slow.resolve(read('ready'));
      await reading;
      expect(store.status()).toBe('agent-off');
      expect(store.linkState()).toBeNull();
    });

    it('claims nothing while the device is without network, and never revives a stored link', async () => {
      await started();
      online.set(false);
      expect(store.linkState()).toBeNull();
      store.stop();

      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      store = TestBed.inject(TvStore);
      await started();
      expect(store.state()).not.toBeNull();
      online.set(true);
      expect(store.linkState()).toBeNull();
    });

    it('does not bring the old link back after a drop, until a new read or event confirms it', async () => {
      await started();
      const asked = pending();
      api.state.mockReturnValueOnce(asked.promise);
      const reading = store.refresh();
      online.set(false);
      TestBed.tick();
      online.set(true);
      TestBed.tick();
      expect(store.linkState()).toBeNull();

      // Pedida antes da queda: o resto do estado vale, o elo não.
      asked.resolve(read('ready', { volume: 31 }));
      await reading;
      expect(store.state()?.volume).toBe(31);
      expect(store.linkState()).toBeNull();

      api.state.mockRejectedValueOnce(problem(500));
      await store.refresh();
      expect(store.linkState()).toBeNull();

      await store.refresh();
      expect(store.linkState()).toBe('ready');

      serverState.set('offline');
      TestBed.tick();
      serverState.set('ok');
      TestBed.tick();
      expect(store.linkState()).toBeNull();
      emit('tv.state', linked('tv_off'));
      expect(store.linkState()).toBe('tv_off');
    });

    it('does not carry the link of the previous TV to the next one', async () => {
      const tv = (id: string, isDefault = false): TvSummary => ({
        id,
        name: id,
        isDefault,
        agentSlug: null,
        kind: 'android',
        online: true,
        capabilities: [],
      });
      api.tvs.mockResolvedValue([tv('casa', true), tv('amigo')]);
      await started();
      expect(store.linkState()).toBe('ready');
      const late = pending();
      const next = pending();
      api.state.mockReturnValueOnce(late.promise).mockReturnValueOnce(next.promise);
      const reading = store.refresh();

      store.selectTv('amigo');
      expect(store.linkState()).toBeNull();
      late.resolve(read('tv_sleep'));
      await reading;
      expect(store.linkState()).toBeNull();
      next.resolve(read('pc_offline', { agentOnline: false }));
      await flush();
      expect(store.linkState()).toBe('pc_offline');
    });
  });
});
