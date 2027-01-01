import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { SessionState } from '../../../core/session/session-state';
import { QUIET_DROP_MS } from '../../../core/status/quiet-drop';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAdbPermission } from './tv-adb-permission';
import { QUIET_SHORTCUTS_REFRESH_MS, TvStore, tvStateCacheKey } from './tv-store';
import { TvSummary, parseState } from './tv-types';
import {
  ACCOUNT,
  PROBLEM,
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
  serverState,
  setVisibility,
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

  describe('opening', () => {
    it('opens the stream on the plain events path and loads state, shortcuts and wakes', async () => {
      await started();
      expect(open).toHaveBeenCalledTimes(1);
      const [path, types] = open.mock.calls[0];
      expect(path).toBe('/api/v1/tv/events');
      expect(path).not.toMatch(/token|\?/);
      expect(types).toEqual(expect.arrayContaining(['tv.state', 'tv.shortcuts', 'tv.watchdog']));
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.shortcuts).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(store.state()?.volume).toBe(22);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 2]);
      expect(store.status()).toBe('hot');
    });

    it('starts only once', async () => {
      await started();
      store.start();
      await flush();
      expect(open).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
    });
  });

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

  describe('state by SSE', () => {
    it('follows the state events', async () => {
      await started();
      emit('tv.state', { ...hot, volume: 30 });
      expect(store.state()?.volume).toBe(30);
      expect(store.streamStatus()).toBe('live');
    });

    it('"hibernating" is "controle dormindo" and the buttons still work (the first command reconnects)', async () => {
      api.state.mockResolvedValue({ ...hot, connection: 'hibernating' });
      await started();
      // O dono pediu verde "mesmo quando estiver dormindo": a sessão dormindo sai verde (hot), logo na leitura...
      expect(store.state()?.connection).toBe('hibernating');
      expect(store.lastKnownStatus()).toBe('hibernating');
      expect(store.status()).toBe('hot');
      // ...depois do prazo do acordar, e também quando o evento "dormindo" chega depois de uma leitura "ligada".
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.status()).toBe('hot');
      emit('tv.state', hot);
      emit('tv.state', { ...hot, connection: 'hibernating' });
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBeNull();
    });

    it('"waking" says the TV is turning on, keeps the buttons working and clears when the session opens', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'waking' });
      expect(store.lastKnownStatus()).toBe('tv-waking');
      expect(store.status()).toBe('tv-waking');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toContain('TV ligando');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.disabledReason()).toBeNull();
    });

    it('a connection kind this version does not know is "reconnecting", not "agent off"', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'algo-novo' });
      expect(store.lastKnownStatus()).toBe('loading');
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
    });

    it('"not_paired" blocks the buttons and clears when the session opens again', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'not_paired' });
      expect(store.status()).toBe('not-paired');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe('A TV não está pareada.');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('an offline agent is "agent-off" and disables the buttons with a reason', async () => {
      await started();
      emit('tv.state', { ...hot, agentOnline: false, connection: 'disconnected', volume: null });
      expect(store.status()).toBe('agent-off');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('computador que controla a TV está desligado');
      expect(store.state()?.volume).toBeNull();
    });

    it('an online agent without a TV session is "tv-unreachable": buttons stay on and the reason says why', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'disconnected', power: 'unknown' });
      expect(store.status()).toBe('tv-unreachable');
      expect(store.lastKnownStatus()).toBe('tv-unreachable');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBe('Não alcançamos a TV');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.disabledReason()).toBeNull();
    });

    describe('the PC is up and the TV only waits for "Permitir" on its screen', () => {
      const down = { ...hot, connection: 'disconnected', power: 'unknown' };
      const waiting = [{ tvId: 'tv-a', name: 'Sala' }];
      const tv = {
        id: 'tv-a',
        name: 'Sala',
        isDefault: true,
        agentSlug: 'sala',
        kind: 'samsung',
        online: true,
        capabilities: [],
      };
      const unreachable = new HttpErrorResponse({
        status: 502,
        error: { type: `${PROBLEM}command-failed`, agentError: 'TV_UNREACHABLE' },
      });
      let permission: TvPermissionService;
      let refresh: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        permission = TestBed.inject(TvPermissionService);
        refresh = vi.spyOn(permission, 'refresh').mockResolvedValue(undefined);
        api.tvs.mockResolvedValue([tv]);
      });

      it('says the permission is missing instead of the network, and follows the late notice', async () => {
        await started();
        expect(refresh).not.toHaveBeenCalled();
        emit('tv.state', down);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('tv-unreachable');

        // O aviso da falta de permissão pode chegar à API depois do "sem a TV": a conferência seguinte o acha.
        refresh.mockImplementation(async () => permission.pending.set(waiting));
        await vi.advanceTimersByTimeAsync(15_000);
        expect(store.status()).toBe('permission-needed');
        expect(store.disabledReason()).toBe('Falta escolher Permitir na tela da TV.');
        expect(store.canSend()).toBe(true);
      });

      it('recovers by itself when the TV connects, and stops asking', async () => {
        permission.pending.set(waiting);
        await started();
        emit('tv.state', down);
        expect(store.status()).toBe('permission-needed');
        refresh.mockImplementation(async () => permission.pending.set([]));
        emit('tv.state', hot);
        expect(store.status()).toBe('hot');
        expect(permission.current()).toBeNull();
        const calls = refresh.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refresh).toHaveBeenCalledTimes(calls);
      });

      it('another TV waiting does not change what this one shows', async () => {
        permission.pending.set([{ tvId: 'tv-b', name: 'Quarto' }]);
        await started();
        emit('tv.state', down);
        expect(store.status()).toBe('tv-unreachable');
      });

      it('asks nothing with the PC off or after the screen closes', async () => {
        await started();
        emit('tv.state', { ...down, agentOnline: false });
        expect(refresh).not.toHaveBeenCalled();
        emit('tv.state', down);
        expect(refresh).toHaveBeenCalledTimes(1);
        store.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refresh).toHaveBeenCalledTimes(1);
      });

      it('the action opens the sheet again, also after "Depois"', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        expect(permission.current()).toBeNull();
        store.askPermission();
        expect(permission.current()).toEqual(waiting[0]);
      });

      it('the action opens nothing for an account that only sees the TV', async () => {
        TestBed.inject(SessionState).setUser({
          id: ACCOUNT,
          email: 'ana@example.com',
          displayName: 'Ana',
          role: 'guest',
          permissions: ['module:tv'],
        });
        const reopen = vi.spyOn(permission, 'reopen');
        await started();
        emit('tv.state', down);
        expect(store.selectedTv()?.id).toBe('tv-a');
        store.askPermission();
        expect(reopen).not.toHaveBeenCalled();
      });

      it('a key that fails opens the permission sheet, with no help sheet on top', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        api.sendKey.mockRejectedValue(unreachable);
        await store.sendKey('OK');
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
        // Com a folha da permissão já aberta, outra falha também não põe nada por cima.
        api.sendKey.mockRejectedValue(problem(504, 'agent-timeout'));
        await store.sendKey('OK');
        expect(help()).toBeNull();
      });

      it('a command refused with tv_permission_needed reads the list and opens the sheet at once, even after "Depois"', async () => {
        const needed = new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'tv_permission_needed' },
        });
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', { ...hot });
        refresh.mockImplementation(async () => permission.pending.set(waiting));
        api.sendKey.mockRejectedValue(needed);
        await store.sendKey('OK');
        await vi.advanceTimersByTimeAsync(0);
        expect(refresh).toHaveBeenCalled();
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
      });

      it('a tv_permission_needed answer the list does not confirm falls back to the help sheet', async () => {
        const needed = new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'tv_permission_needed' },
        });
        await started();
        emit('tv.state', { ...hot });
        api.sendKey.mockRejectedValue(needed);
        await store.sendKey('OK');
        await vi.advanceTimersByTimeAsync(0);
        expect(permission.current()).toBeNull();
        expect(help()?.help.message).toBe('A TV ainda não permitiu este PC.');
      });

      it('nothing asks the TV by itself when the sheet opens', async () => {
        permission.pending.set(waiting);
        const ask = vi.spyOn(permission, 'ask');
        await started();
        emit('tv.state', down);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(permission.current()).toEqual(waiting[0]);
        expect(ask).not.toHaveBeenCalled();
      });

      it('an account that cannot ask the TV reads what is missing in the help sheet', async () => {
        TestBed.inject(SessionState).setUser({
          id: ACCOUNT,
          email: 'guest@example.com',
          displayName: 'guest',
          role: 'guest',
          permissions: ['module:tv', 'tv:launch'],
        });
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        api.launch.mockRejectedValueOnce(unreachable);
        await store.launch(shortcut(1));
        expect(permission.current()).toBeNull();
        expect(help()?.help.message).toBe('Falta escolher Permitir na tela da TV.');
        expect(help()?.canRetry).toBe(false);
      });

      it('the permission sheet takes the place of a help sheet that was already open', async () => {
        await started();
        emit('tv.state', down);
        api.sendKey.mockRejectedValue(unreachable);
        await store.sendKey('OK');
        expect(help()?.help.title).toBe('TV Fora do Ar');
        permission.pending.set(waiting);
        TestBed.tick();
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
      });

      it('a key that fails after leaving the remote does not bring the permission sheet back', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        let fail: (reason: unknown) => void = () => undefined;
        api.sendKey.mockReturnValueOnce(
          new Promise((_, reject) => {
            fail = reject;
          }),
        );
        const pending = store.sendKey('OK');
        store.stop();
        fail(unreachable);
        await pending;
        expect(permission.current()).toBeNull();
        expect(help()).toBeNull();
      });
    });

    describe('the account has the TV of another PC', () => {
      const tv = (id: string, overrides: Partial<TvSummary> = {}): TvSummary => ({
        id,
        name: id,
        isDefault: false,
        agentSlug: id,
        kind: 'samsung',
        online: true,
        capabilities: [],
        ...overrides,
      });
      const oldPc = tv('old', { isDefault: true, online: false });
      const newPc = tv('new');
      const off = { ...hot, agentOnline: false };

      it('keeps the default TV of the PC that is off, and offers the one that answers', async () => {
        api.tvs.mockResolvedValue([oldPc, newPc]);
        api.state.mockResolvedValue(parseState(off));
        await started();
        expect(store.status()).toBe('agent-off');
        expect(store.selectedTv()?.id).toBe('old');
        expect(store.otherTv()?.id).toBe('new');

        api.state.mockResolvedValue(parseState(hot));
        store.selectTv('new');
        await flush();
        expect(store.status()).toBe('hot');
        expect(store.otherTv()).toBeNull();
      });

      it('finds the TV of a PC installed while the remote was already open', async () => {
        api.tvs.mockResolvedValue([oldPc]);
        api.state.mockResolvedValue(parseState(off));
        await started();
        expect(store.otherTv()).toBeNull();
        api.tvs.mockResolvedValue([oldPc, newPc]);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(store.selectedTv()?.id).toBe('old');
        expect(store.otherTv()?.id).toBe('new');
      });

      it('offers nothing while the TV in use answers, nor a TV that is out of reach too', async () => {
        api.tvs.mockResolvedValue([tv('old', { isDefault: true }), newPc]);
        await started();
        expect(store.status()).toBe('hot');
        expect(store.otherTv()).toBeNull();

        api.tvs.mockResolvedValue([oldPc, tv('new', { link: 'tv_unresponsive' })]);
        await store.refreshTvs();
        emit('tv.state', off);
        expect(store.status()).toBe('agent-off');
        expect(store.otherTv()).toBeNull();
      });
    });

    it('applies shortcut lists and ignores events it cannot read', async () => {
      await started();
      emit('tv.shortcuts', [shortcut(3), shortcut(1)]);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 3]);
      emit('tv.shortcuts', 'lixo');
      emit('tv.state', 'lixo');
      expect(store.shortcuts()).toHaveLength(2);
      expect(store.state()?.volume).toBe(22);
    });

    it('shows "reconectando" only when the stream stays cut, and "live" when it opens again', async () => {
      await started();
      emit('open');
      emit('error');
      expect(store.streamStatus()).toBe('live');
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS);
      expect(store.streamStatus()).toBe('reconnecting');
      emit('open');
      expect(store.streamStatus()).toBe('live');
    });

    describe('while the server is replaced', () => {
      const off = { ...hot, agentOnline: false, connection: 'disconnected', volume: null };

      it('a PC the new server does not know yet is waited for: the state stays and is asked again soon', async () => {
        await started();
        emit('tv.state', hot);
        emit('error');
        emit('open');
        api.state.mockClear().mockResolvedValue(parseState(hot));
        emit('tv.state', off);
        expect(store.status()).toBe('hot');
        expect(store.canSend()).toBe(true);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(api.state).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('hot');
      });

      it('a PC that does not come back in the quiet time is off', async () => {
        await started();
        emit('tv.state', hot);
        emit('error');
        emit('open');
        api.state.mockResolvedValue(parseState(off));
        emit('tv.state', off);
        await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1_000);
        expect(store.status()).toBe('hot');
        await vi.advanceTimersByTimeAsync(9_000);
        expect(store.status()).toBe('agent-off');
      });

      it('an error page of the proxy says nothing about the PC, and the read goes on by itself', async () => {
        api.state.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        api.wake.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        await started();
        expect(store.status()).toBe('loading');
        expect(store.canSend()).toBe(true);
        api.state.mockResolvedValue(parseState(hot));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(store.status()).toBe('hot');
      });

      it('the read that goes on by itself waits for the page to be visible', async () => {
        api.state.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        await started();
        setVisibility('hidden');
        api.state.mockClear().mockResolvedValue(parseState(hot));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(api.state).not.toHaveBeenCalled();
        setVisibility('visible');
        await flush();
        expect(store.status()).toBe('hot');
      });

      it('without a drop the PC that goes off is shown at once', async () => {
        await started();
        emit('tv.state', hot);
        emit('tv.state', off);
        expect(store.status()).toBe('agent-off');
      });
    });

    it('turns the watchdog event into a note with the time', async () => {
      await started();
      expect(store.watchdogNote()).toBeNull();
      emit('tv.watchdog', {
        kind: 'repaired',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 2).toISOString(),
      });
      expect(store.watchdogNote()).toBe('controle religado às 14:02');
      emit('tv.watchdog', {
        kind: 'repair_failed',
        severity: 'error',
        detail: '',
        attempts: 3,
        at: new Date(2026, 9, 19, 14, 5).toISOString(),
      });
      expect(store.watchdogNote()).toBe('reparo do controle falhou às 14:05');
      emit('tv.watchdog', {
        kind: 'port_closed',
        severity: 'warn',
        detail: '',
        attempts: 0,
        at: new Date(2026, 9, 19, 14, 6).toISOString(),
      });
      expect(store.watchdogNote()).toBeNull();
    });

    it('shows a repair in progress and clears it when it ends or times out', async () => {
      await started();
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 2).toISOString(),
      });
      expect(store.watchdogNote()).toBe('Religando o controle da TV (pode levar alguns minutos)');
      emit('tv.watchdog', {
        kind: 'repaired',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 3).toISOString(),
      });
      expect(store.watchdogNote()).toBe('controle religado às 14:03');
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 4).toISOString(),
      });
      // O vigia do agente tem 4 min para religar: o aviso dura mais que isso e some depois.
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(store.watchdogNote()).toBe('Religando o controle da TV (pode levar alguns minutos)');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.watchdogNote()).toBeNull();
    });
  });

  describe('keys', () => {
    it('sends the key and never changes the state by itself', async () => {
      await started();
      await expect(store.sendKey('VOLUME_UP')).resolves.toBe(true);
      expect(api.sendKey).toHaveBeenCalledWith('VOLUME_UP');
      expect(store.state()?.volume).toBe(22);
      expect(store.inFlightKeys()).toBe(0);
    });

    it('counts every key that goes out, failed or not, for the header dot to blink', async () => {
      await started();
      expect(store.sentCount()).toBe(0);
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(1);
      api.sendKey.mockRejectedValueOnce(problem(500));
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(2);
    });

    describe('keys the TV cannot do', () => {
      const unsupported = () =>
        new HttpErrorResponse({
          status: 502,
          error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'unsupported' },
        });

      it('say in plain words that this device does not change the TV volume', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await expect(store.sendKey('VOLUME_UP')).resolves.toBe(false);
        expect(store.notice()).toEqual({
          kind: 'error',
          text: 'Este aparelho não muda o volume da TV. Use o controle da TV.',
        });
        await store.sendKey('MUTE');
        expect(store.notice()?.text).toBe(
          'Este aparelho não muda o volume da TV. Use o controle da TV.',
        );
      });

      it('say in plain words that this TV does not change channels from the app', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await store.sendKey('CHANNEL_DOWN');
        expect(store.notice()).toEqual({
          kind: 'error',
          text: 'Esta TV não troca de canal pelo app.',
        });
      });

      it('never show a code for other keys either', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await store.sendKey('RED');
        expect(store.notice()).toEqual({ kind: 'error', text: 'Esta TV não tem essa tecla.' });
      });
    });

    describe('keys the PC dropped for arriving late', () => {
      const expired = () =>
        new HttpErrorResponse({
          status: 502,
          error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'expired' },
        });
      const LATE = 'Algumas teclas foram ignoradas.';

      it('stay silent while they are only one or two', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        await expect(store.sendKey('RIGHT')).resolves.toBe(false);
        await store.sendKey('RIGHT');
        expect(store.notice()).toBeNull();
      });

      it('warn once when three or more expire within five seconds', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        await store.sendKey('RIGHT');
        await vi.advanceTimersByTimeAsync(2000);
        await store.sendKey('RIGHT');
        await vi.advanceTimersByTimeAsync(2000);
        await store.sendKey('RIGHT');
        expect(store.notice()).toEqual({ kind: 'error', text: LATE });

        store.clearNotice();
        await store.sendKey('RIGHT');
        await store.sendKey('RIGHT');
        expect(store.notice()).toBeNull();
      });

      it('do not warn when they are spread out', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        for (let i = 0; i < 4; i++) {
          await store.sendKey('RIGHT');
          await vi.advanceTimersByTimeAsync(5100);
        }
        expect(store.notice()).toBeNull();
      });

      it('warn again for a new burst after a pause', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        for (let i = 0; i < 3; i++) await store.sendKey('RIGHT');
        store.clearNotice();
        await vi.advanceTimersByTimeAsync(6000);
        for (let i = 0; i < 3; i++) await store.sendKey('RIGHT');
        expect(store.notice()).toEqual({ kind: 'error', text: LATE });
      });
    });

    it('counts nothing when the key is not sent at all', async () => {
      await started();
      online.set(false);
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(0);
    });

    it('counts keys waiting for an answer', async () => {
      await started();
      let release!: () => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      const pending = store.sendKey('UP');
      expect(store.inFlightKeys()).toBe(1);
      release();
      await pending;
      expect(store.inFlightKeys()).toBe(0);
    });

    it('does not send without network and says why, with the time of the last state', async () => {
      await started();
      online.set(false);
      expect(store.status()).toBe('offline');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe(
        'Sem rede: o controle precisa de internet. Estado visto às 14:30.',
      );
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(api.sendKey).not.toHaveBeenCalled();
    });

    it('keeps the remote green and usable while the server is waking up: the tap goes out and waits', async () => {
      await started();
      serverState.set('waking');
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBeNull();
      await expect(store.sendKey('OK')).resolves.toBe(true);
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('504 opens the help sheet once, with a retry, and does not repeat the request', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(help()?.help.title).toBe('Sem Resposta');
      expect(help()?.help.message).toBe('A TV não respondeu a tempo.');
      expect(help()?.canRetry).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('503 agent-offline marks the agent as down and disables the buttons', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(store.status()).toBe('agent-off');
      expect(store.canSend()).toBe(false);
      expect(store.state()?.volume).toBeNull();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('429 shows one short text, without the wait time', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(429, 'rate-limited', { 'Retry-After': '9' }));
      await store.sendKey('OK');
      expect(help()?.help.message).toBe('Toques demais. Espere um pouco.');
    });

    it('502 shows the message of the agent code', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'TV_UNREACHABLE' },
        }),
      );
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('TV Fora do Ar');
      expect(help()?.help.message).toBe('A TV não respondeu. Veja se está ligada.');
    });

    it('keeps the help sheet open until the person closes it, and a new failure replaces it', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Sem Resposta');
      // A folha não expira sozinha: quem a fecha é a pessoa.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(help()).not.toBeNull();

      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('PC Desligado');
    });
  });

  describe('commands without an answer and coming back to the app', () => {
    it('a key that gets no answer for 3 s raises the "A TV não está respondendo" flag, and it goes away with the answer', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let release!: () => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      const pending = store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(2_900);
      expect(watch.isSlow('tv')).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(watch.isSlow('tv')).toBe(true);
      release();
      await pending;
      expect(watch.isSlow('tv')).toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('a key that answers in time never raises it', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      await store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(watch.isSlow('tv')).toBe(false);
    });

    it('a key that fails clears the flag and still shows the failure (never silence when the command did not arrive)', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let fail!: (error: unknown) => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((_, reject) => (fail = reject)));
      const pending = store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(watch.isSlow('tv')).toBe(false);
      expect(help()?.help.title).toBe('Sem Resposta');
    });

    it('launching an app and opening settings are watched too', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      api.launch.mockReturnValueOnce(new Promise<void>(() => undefined));
      void store.launch(shortcut(1));
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
    });

    it('a quiet app list refresh is never flagged as slow, while the one the person asks for is', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let release!: () => void;
      const hold = () =>
        api.refreshShortcuts.mockReturnValueOnce(
          new Promise<void>((resolve) => (release = resolve)),
        );

      hold();
      const background = store.refreshShortcuts({ quiet: true });
      await vi.advanceTimersByTimeAsync(3_100);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(watch.isSlow('tv')).toBe(false);
      release();
      await expect(background).resolves.toBe(true);

      hold();
      const asked = store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
      release();
      await asked;
      expect(watch.isSlow('tv')).toBe(false);
    });

    describe('every action the person starts is watched from the tap', () => {
      const hang = () => new Promise<never>(() => undefined);
      const watch = () => TestBed.inject(SlowCommandWatch);

      it.each([
        ['refreshing the app list', () => api.refreshShortcuts, () => store.refreshShortcuts()],
        ['renaming a shortcut', () => api.updateShortcut, () => store.renameShortcut('s1', 'Meu')],
        [
          'toggling a shortcut',
          () => api.updateShortcut,
          () => store.setShortcutEnabled('s1', false),
        ],
        ['reordering the shortcuts', () => api.reorderShortcuts, () => store.reorder(['s2', 's1'])],
      ])(
        '%s that gets no answer raises the flag after 3 s and clears with the answer',
        async (_name, call, run) => {
          await started();
          let release!: (value?: unknown) => void;
          call().mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
          const pending = run();
          await vi.advanceTimersByTimeAsync(2_900);
          expect(watch().isSlow('tv')).toBe(false);
          await vi.advanceTimersByTimeAsync(300);
          expect(watch().isSlow('tv')).toBe(true);
          release([shortcut(1), shortcut(2)]);
          await pending;
          expect(watch().isSlow('tv')).toBe(false);
        },
      );

      it('opening the TV settings is watched too', async () => {
        api.tvs.mockResolvedValue([
          {
            id: 'sala',
            name: 'Sala',
            isDefault: true,
            agentSlug: null,
            kind: 'android',
            online: true,
            capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'],
          },
        ]);
        await started();
        api.openSettings.mockReturnValueOnce(hang());
        void store.openSettings('WIFI');
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('cleaning the TV is flagged too, but only after its longer limit, and the flag clears when it ends', async () => {
        await started();
        let release!: () => void;
        api.cleanup.mockReturnValueOnce(
          new Promise((resolve) => (release = () => resolve({ ok: true }))),
        );
        const pending = store.cleanup();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(watch().isSlow('tv')).toBe(false);
        await vi.advanceTimersByTimeAsync(20_100);
        expect(watch().isSlow('tv')).toBe(true);
        release();
        await pending;
        expect(watch().isSlow('tv')).toBe(false);
      });

      it('powering off is flagged too, only after its longer limit', async () => {
        await started();
        api.powerOff.mockReturnValueOnce(hang());
        void store.powerOff();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(watch().isSlow('tv')).toBe(false);
        await vi.advanceTimersByTimeAsync(20_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('an action that fails clears the flag (the failure has its own text)', async () => {
        await started();
        let fail!: (error: unknown) => void;
        api.updateShortcut.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
        const pending = store.renameShortcut('s1', 'x');
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
        fail(problem(500));
        await pending;
        expect(watch().isSlow('tv')).toBe(false);
      });

      it('the time counts from the tap, presence wait included: a hung presence signal does not hide the flag', async () => {
        await started();
        api.presence.mockReturnValue(hang());
        api.launch.mockReturnValueOnce(hang());
        void store.launch(shortcut(1));
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('a cleaning stuck in the presence wait is flagged and does not leave the cleaning state stuck on failure', async () => {
        await started();
        api.presence.mockReturnValue(hang());
        api.cleanup.mockRejectedValueOnce(problem(504, 'agent-timeout'));
        await vi.advanceTimersByTimeAsync(0);
        const pending = store.cleanup();
        await vi.advanceTimersByTimeAsync(6_000);
        await pending;
        expect(store.cleaning()).toBe(false);
        expect(watch().isSlow('tv')).toBe(false);
      });
    });

    it('coming back with every request failing for lack of response shows no notice at all, and nothing is flagged', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      const noResponse = () => new HttpErrorResponse({ status: 0 });
      api.state.mockRejectedValue(noResponse());
      api.shortcuts.mockRejectedValue(noResponse());
      api.wake.mockRejectedValue(noResponse());
      api.tvs.mockRejectedValue(noResponse());
      api.presence.mockRejectedValue(noResponse());

      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(4_500);

      expect(store.notice()).toBeNull();
      expect(store.status()).not.toBe('offline');
      expect(watch.slowModules()).toEqual([]);
    });

    it('a command held by the grace period is flagged only when it ends', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
      api.sendKey.mockReturnValueOnce(new Promise<void>(() => undefined));
      void store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(watch.isSlow('tv')).toBe(true);
    });

    it('a failed command is registered for the owner (module and kind only, never the message)', async () => {
      await started();
      const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(record).toHaveBeenCalledWith({
        kind: 'command-failure',
        module: 'tv',
        code: 'timeout',
      });
    });
  });

  describe('wake while visible', () => {
    it('wakes on opening and again every two minutes', async () => {
      await started();
      expect(api.wake).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(api.wake).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(3);
    });

    it('stops while the page is hidden and resumes (with a fresh read) when it is visible again', async () => {
      await started();
      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(api.wake).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(2);
      expect(api.state).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(3);
    });

    it('does not wake on a hidden page even if called', async () => {
      setVisibility('hidden');
      await started();
      expect(api.wake).not.toHaveBeenCalled();
    });

    it('stops everything on stop: no more wake, no stream, no listeners', async () => {
      await started();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(events.observed).toBe(false);
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(1);
    });

    it('a notice on screen when the remote closes is gone when it opens again', async () => {
      await started();
      await store.powerOff();
      expect(store.notice()).not.toBeNull();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      await started();
      expect(store.notice()).toBeNull();
    });

    it('a repair note on screen when the remote closes is gone when it opens again', async () => {
      await started();
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: '2026-10-19T14:30:00Z',
      });
      expect(store.watchdog()).not.toBeNull();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      await started();
      expect(store.watchdog()).toBeNull();
    });

    it('does not call the server without network, and comes back when the network does', async () => {
      online.set(false);
      await started();
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.state).not.toHaveBeenCalled();
      online.set(true);
      window.dispatchEvent(new Event('online'));
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
    });

    it('a failed wake that says "no agent configured" is shown, and a later good one clears it', async () => {
      api.wake.mockRejectedValueOnce(problem(503, 'agent-not-configured'));
      api.state.mockResolvedValue({ ...hot, agentOnline: false, connection: 'disconnected' });
      await started();
      expect(store.status()).toBe('unconfigured');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('Nenhum computador foi configurado');

      // Enquanto o agente segue fora do ar nada é aquecido; quando ele volta, o estado limpa o aviso.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(store.status()).toBe('unconfigured');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('does not wake while the agent is known to be offline, and wakes again once it is back', async () => {
      const down = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(down);
      await started();
      emit('tv.state', down);
      await vi.advanceTimersByTimeAsync(240_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      api.state.mockResolvedValue(hot);
      emit('tv.state', hot);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(2);
    });
  });

  describe('offline with a last seen state', () => {
    it('shows the cached state with the time it was seen, disabled', async () => {
      localStorage.setItem(
        tvStateCacheKey(ACCOUNT),
        JSON.stringify({
          state: { ...hot, connection: 'hibernating' },
          seenAt: new Date(2026, 9, 19, 13, 7).getTime(),
          shortcuts: [shortcut(1)],
        }),
      );
      online.set(false);
      await started();
      expect(store.state()?.connection).toBe('hibernating');
      expect(store.lastKnownStatus()).toBe('hibernating');
      expect(store.status()).toBe('offline');
      expect(store.seenAtText()).toBe('13:07');
      expect(store.disabledReason()).toContain('visto às 13:07');
      expect(store.shortcuts()).toHaveLength(1);
      expect(api.state).not.toHaveBeenCalled();
    });

    it('ignores a corrupt cache and a cache when there is network', async () => {
      localStorage.setItem(tvStateCacheKey(ACCOUNT), '{lixo');
      online.set(false);
      await started();
      expect(store.state()).toBeNull();
      expect(store.status()).toBe('offline');
    });
  });

  describe('power off', () => {
    it('asks once, with no passkey step, and tells the TV will not come back by itself', async () => {
      await started();
      await expect(store.powerOff()).resolves.toBeNull();
      expect(api.powerOff).toHaveBeenCalledTimes(1);
      expect(store.notice()?.text).toContain('Se o app não a ligar');
    });

    it('returns the failure so the sheet can show it, and never repeats the request', async () => {
      await started();
      api.powerOff.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      const failure = await store.powerOff();
      expect(failure?.kind).toBe('timeout');
      expect(failure?.message).toContain('A TV não respondeu a tempo');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.powerOff).toHaveBeenCalledTimes(1);
    });

    it('a 403 is just a failure: there is no step-up path', async () => {
      await started();
      api.powerOff.mockRejectedValueOnce(problem(403, 'step-up-required'));
      const failure = await store.powerOff();
      expect(failure).not.toBeNull();
      expect(api.powerOff).toHaveBeenCalledTimes(1);
    });

    describe('with an agent that powers off after reading', () => {
      const safeTv: TvSummary = {
        id: 'sala',
        name: 'Sala',
        isDefault: true,
        agentSlug: null,
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
      };

      it('loads, changes and cancels only the schedule of the current TV', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const active = {
          id: 'agendamento',
          dueAtUtc: '2026-10-20T01:00:00Z',
          timeZone: 'America/Sao_Paulo',
          status: 'pending',
          result: null,
          reason: null,
          version: 1,
        };
        api.powerSchedule.mockResolvedValue({ active, last: null });
        await store.refreshPowerSchedule();
        expect(store.powerSchedule()).toEqual(active);
        expect(store.canSchedulePowerOff()).toBe(true);
        api.savePowerSchedule.mockResolvedValue({ ...active, version: 2 });
        await expect(
          store.savePowerSchedule('2026-10-20T02:00:00Z', 'America/Sao_Paulo'),
        ).resolves.toBeNull();
        expect(api.savePowerSchedule).toHaveBeenCalledWith(
          '2026-10-20T02:00:00Z',
          'America/Sao_Paulo',
          1,
        );
        await expect(store.cancelPowerSchedule()).resolves.toBeNull();
        expect(api.cancelPowerSchedule).toHaveBeenCalledWith(2);
        expect(store.powerSchedule()).toBeNull();
        expect(api.powerOff).not.toHaveBeenCalled();
      });

      const scheduled = {
        id: 'agendamento',
        dueAtUtc: '2026-10-20T01:00:00Z',
        timeZone: 'America/Sao_Paulo',
        status: 'pending',
        result: null,
        reason: null,
        version: 1,
      };
      const heldRead = () => {
        let answer!: (value: unknown) => void;
        api.powerSchedule.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        return (value: unknown) => answer(value);
      };

      it('a schedule read that answers after a save does not hide the saved schedule', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const answer = heldRead();
        const reading = store.refreshPowerSchedule();
        api.savePowerSchedule.mockResolvedValue(scheduled);
        await store.savePowerSchedule(scheduled.dueAtUtc, scheduled.timeZone);
        answer({ active: null, last: null });
        await reading;
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('a schedule read that answers after a cancel does not bring the schedule back', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await started();
        const answer = heldRead();
        const reading = store.refreshPowerSchedule();
        await store.cancelPowerSchedule();
        answer({ active: scheduled, last: null });
        await reading;
        expect(store.powerSchedule()).toBeNull();
      });

      it('a schedule read that answers after a newer one is dropped', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const answer = heldRead();
        const older = store.refreshPowerSchedule();
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await store.refreshPowerSchedule();
        answer({ active: null, last: null });
        await older;
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('a cancel refused because the schedule changed reads it again, so the next one is accepted', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await started();
        const current = { ...scheduled, version: 3 };
        api.powerSchedule.mockResolvedValue({ active: current, last: null });
        api.cancelPowerSchedule.mockRejectedValueOnce(problem(409, 'power-schedule-changed'));
        const failure = await store.cancelPowerSchedule();
        expect(failure?.message).toBe('O agendamento mudou. Confira e tente de novo.');
        expect(store.powerSchedule()).toEqual(current);
        await expect(store.cancelPowerSchedule()).resolves.toBeNull();
        expect(api.cancelPowerSchedule).toHaveBeenLastCalledWith(3);
      });

      it('a save refused because the schedule changed shows the one that holds', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        api.savePowerSchedule.mockRejectedValueOnce(problem(409, 'power-schedule-changed'));
        const failure = await store.savePowerSchedule('2026-10-20T02:00:00Z', 'America/Sao_Paulo');
        expect(failure?.kind).toBe('schedule-changed');
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('asks for the safe power off, and says the TV is off once the agent confirmed it', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockResolvedValueOnce('off');
        await started();
        expect(store.safePowerOff()).toBe(true);
        await expect(store.powerOff()).resolves.toBeNull();
        expect(api.powerOff).toHaveBeenCalledWith(true);
        expect(store.notice()?.text).toBe(
          'TV desligada. Se o app não a ligar, use o controle original.',
        );
      });

      it('tells the TV was already off instead of calling it an error', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockResolvedValueOnce('already_off');
        await started();
        await expect(store.powerOff()).resolves.toBeNull();
        expect(store.notice()).toEqual({
          kind: 'info',
          text: 'A TV já estava desligada.',
        });
      });

      it('returns the agent reason to the sheet and never repeats the request', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockRejectedValueOnce(
          new HttpErrorResponse({
            status: 502,
            error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'uncertain' },
          }),
        );
        await started();
        const failure = await store.powerOff();
        expect(failure?.kind).toBe('command-failed');
        expect(failure?.message).toBe('Veja se a TV desligou.');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(api.powerOff).toHaveBeenCalledTimes(1);
      });

      it('an agent without the capability keeps the request of before', async () => {
        api.tvs.mockResolvedValue([{ ...safeTv, capabilities: ['tv.remote', 'tv.kind.android'] }]);
        await started();
        expect(store.safePowerOff()).toBe(false);
        await expect(store.powerOff()).resolves.toBeNull();
        expect(api.powerOff).toHaveBeenCalledWith(false);
        expect(store.notice()?.text).toContain('A TV deve desligar');
      });

      it('without the list of TVs it also keeps the request of before', async () => {
        api.tvs.mockRejectedValue(problem(404));
        await started();
        expect(store.safePowerOff()).toBe(false);
        await store.powerOff();
        expect(api.powerOff).toHaveBeenCalledWith(false);
      });
    });

    it('does not call the API when the buttons are disabled', async () => {
      await started();
      online.set(false);
      const failure = await store.powerOff();
      expect(failure?.message).toContain('Sem rede');
      expect(api.powerOff).not.toHaveBeenCalled();
    });
  });

  describe('shortcuts', () => {
    it('launches an app in the control and names it by "Atalho n"', async () => {
      await started();
      await expect(store.launch(shortcut(2))).resolves.toBe(true);
      expect(api.launch).toHaveBeenCalledWith('s2');
      expect(store.notice()?.text).toBe('App aberto na TV.');
    });

    it('launches an installed app that is out of the control: pinning only decides the row of shortcuts', async () => {
      await started();
      await expect(store.launch(shortcut(2, { enabled: false, installed: true }))).resolves.toBe(
        true,
      );
      expect(api.launch).toHaveBeenCalledWith('s2');
    });

    it('does not launch an app that left the TV', async () => {
      await started();
      await expect(store.launch(shortcut(2, { enabled: false, installed: false }))).resolves.toBe(
        false,
      );
      expect(api.launch).not.toHaveBeenCalled();
    });

    it('does not launch while the remote cannot send, whatever the app', async () => {
      await started();
      online.set(false);
      await expect(store.launch(shortcut(2))).resolves.toBe(false);
      expect(api.launch).not.toHaveBeenCalled();
    });

    it('refreshes the list through the API and reads it again', async () => {
      await started();
      api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2), shortcut(3)]);
      await expect(store.refreshShortcuts()).resolves.toBe(true);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(store.shortcuts()).toHaveLength(3);
      expect(store.notice()?.text).toBe('Lista de apps atualizada.');
    });

    it('a quiet refresh fails without a notice', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(problem(502, 'command-failed'));
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('asks the TV for its apps quietly at most once per interval, a tap on refresh always', async () => {
      await started();
      await store.refreshShortcuts({ quiet: true });
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      await store.refreshShortcuts();
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      vi.setSystemTime(Date.now() + QUIET_SHORTCUTS_REFRESH_MS);
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(true);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(3);
    });

    it('renames and hides, replacing the item with what the API returned', async () => {
      await started();
      api.updateShortcut.mockResolvedValueOnce(shortcut(1, { customLabel: 'Sala' }));
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(true);
      expect(api.updateShortcut).toHaveBeenCalledWith('s1', { customLabel: 'Sala' });
      expect(store.shortcuts()?.[0].customLabel).toBe('Sala');

      api.updateShortcut.mockResolvedValueOnce(shortcut(2, { enabled: false }));
      await expect(store.setShortcutEnabled('s2', false)).resolves.toBe(true);
      expect(store.shortcuts()?.[1].enabled).toBe(false);
    });

    it('does not edit without network', async () => {
      await started();
      online.set(false);
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(false);
      expect(api.updateShortcut).not.toHaveBeenCalled();
      expect(help()?.help.title).toBe('Sem Internet');
    });

    it('offers "Tentar de Novo" on a failed edit even with the PC off, and the retry edits again', async () => {
      const down = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(down);
      await started();
      expect(store.canSend()).toBe(false);
      api.updateShortcut.mockRejectedValueOnce(problem(504));
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(false);
      expect(help()?.canRetry).toBe(true);

      api.updateShortcut.mockResolvedValueOnce(shortcut(1, { customLabel: 'Sala' }));
      TestBed.inject(FailureHelpService).retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.updateShortcut).toHaveBeenCalledTimes(2);
      expect(store.shortcuts()?.[0].customLabel).toBe('Sala');
    });
  });

  describe('missing ADB permission', () => {
    const unauthorized = () =>
      new HttpErrorResponse({
        status: 502,
        error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'adb_unauthorized' },
      });
    let permission: TvAdbPermission;

    beforeEach(() => {
      permission = TestBed.inject(TvAdbPermission);
      permission.attach(); // a tela do controle hospeda a folha
    });

    afterEach(() => permission.detach());

    it('opens the permission sheet instead of only showing the error when a shortcut is refused', async () => {
      await started();
      api.launch.mockRejectedValueOnce(unauthorized());
      await expect(store.launch(shortcut(1))).resolves.toBe(false);
      expect(permission.sheetOpen()).toBe(true);
      expect(permission.needs()).toBe(true);
      expect(store.notice()).toBeNull(); // o erro não aparece em cima da folha
      expect(help()).toBeNull(); // nem a folha de ajuda
    });

    it('opens it for the other ADB actions too (cleanup), and after "Agora Não" a refused launch offers the retry', async () => {
      await started();
      api.cleanup.mockRejectedValueOnce(unauthorized());
      await store.cleanup();
      expect(permission.sheetOpen()).toBe(true);
      permission.dismiss();
      api.launch.mockRejectedValueOnce(unauthorized());
      await store.launch(shortcut(1));
      // Depois de "Agora Não": a folha de ajuda abre com o botão "Tentar de Novo"
      expect(permission.sheetOpen()).toBe(false);
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);

      // Usar o retry chama refreshShortcuts (barulhento), não launch de novo
      api.refreshShortcuts.mockResolvedValueOnce(undefined);
      api.shortcuts.mockResolvedValueOnce([shortcut(1)]);
      TestBed.inject(FailureHelpService).retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(api.launch).toHaveBeenCalledTimes(1); // só o launch original
    });

    it('keeps the plain error for failures that are not about the permission', async () => {
      await started();
      api.launch.mockRejectedValueOnce(problem(502, 'command-failed'));
      await store.launch(shortcut(1));
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.needs()).toBe(false);
      expect(help()?.help.title).toBe('Não Deu Certo');
    });

    it('Atualizar lista is the request that shows the prompt: the notice shows once the agent says "pending", with no sheet', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({ ...hot, adbPermission: 'pending' });
      await expect(store.refreshShortcuts()).resolves.toBe(false);
      await flush();
      expect(permission.waiting()).toBe(true);
      expect(permission.sheetOpen()).toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('a refused refresh that shows no prompt on the TV is told, not turned into a notice', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({
        ...hot,
        adbPermission: 'missing',
        adbPermissionReason: 'tv_refused',
      });
      await store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3000);
      expect(permission.waiting()).toBe(false);
      expect(permission.phase()).toBe('noprompt');
      expect(permission.sheetOpen()).toBe(true);
    });

    it('with a panel blocking the screen, that same case becomes a short error instead', async () => {
      await started();
      const dialog = document.createElement('dialog');
      const lookup = vi
        .spyOn(document, 'querySelector')
        .mockImplementation((selector: string) => (selector.startsWith('dialog') ? dialog : null));
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({
        ...hot,
        adbPermission: 'missing',
        adbPermissionReason: 'tv_refused',
      });
      await store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3000);
      expect(help()?.help.message).toBe('A TV não mostrou o aviso. Tente de novo.');
      lookup.mockRestore();
    });

    it('another device at the address opens the "TV não encontrada" sheet instead of only an error', async () => {
      await started();
      api.launch.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 502,
          error: {
            type: PROBLEM + 'command-failed',
            status: 502,
            agentError: 'adb_device_changed',
          },
        }),
      );
      await store.launch(shortcut(1));
      expect(permission.sheetOpen()).toBe(true);
      expect(permission.phase()).toBe('notfound');
      expect(store.notice()).toBeNull();
    });

    it('with no screen to host the sheet, the help sheet shows with the retry button', async () => {
      permission.detach();
      await started();
      api.launch.mockRejectedValueOnce(unauthorized());
      await store.launch(shortcut(1));
      // Sem tela para hospedar a folha de permissão: a folha de ajuda abre com "Tentar de Novo"
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);
      // Limpa a folha para provar que a segunda falha a abre de novo
      TestBed.inject(FailureHelpService).close();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      await store.refreshShortcuts();
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);
      permission.attach();
    });

    it('an account with control but without tv:launch, refused with adb_unauthorized, gets the help sheet with canRetry false', async () => {
      const permService = TestBed.inject(TvPermissionService);
      const adbPermission = TestBed.inject(TvAdbPermission);
      adbPermission.detach();
      const waiting = [{ tvId: 'tv-a', name: 'Sala' }];
      permService.pending.set(waiting);
      permService.dismiss('tv-a');
      TestBed.inject(SessionState).setUser({
        id: ACCOUNT,
        email: 'guest@example.com',
        displayName: 'guest',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      TestBed.tick();
      const down = { ...hot, connection: 'disconnected', power: 'unknown' };
      api.tvs.mockResolvedValue([
        {
          id: 'tv-a',
          name: 'Sala',
          isDefault: true,
          agentSlug: 'sala',
          kind: 'samsung',
          online: true,
          capabilities: [],
        },
      ]);
      await started();
      emit('tv.state', down);
      api.sendKey.mockRejectedValueOnce(unauthorized());
      await store.sendKey('OK');
      expect(permService.current()).toBeNull();
      expect(help()?.help.message).toBe('A TV ainda não liberou o app.');
      expect(help()?.canRetry).toBe(false);
      adbPermission.attach();
    });

    it('a refresh that works clears the need', async () => {
      await started();
      permission.denied();
      await expect(store.refreshShortcuts()).resolves.toBe(true);
      expect(permission.needs()).toBe(false);
      expect(permission.sheetOpen()).toBe(false);
    });

    it('a quiet refresh (opening the apps) that is refused shows nothing and opens no sheet', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      await flush();
      expect(store.notice()).toBeNull();
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.waiting()).toBe(false);
    });

    it('a quiet refresh does not ask the TV again while the permission is missing', async () => {
      await started();
      permission.denied();
      permission.dismiss();
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });
  });
});
