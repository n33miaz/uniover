import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvStore } from './tv-store';
import {
  api,
  createTvStore,
  disposeTvStore,
  emit,
  flush,
  help,
  hot,
  identify,
  online,
  problem,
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

  describe('failure help sheet', () => {
    const service = () => TestBed.inject(FailureHelpService);

    it('"Tentar de Novo" sends the failed key again', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      service().retry();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(2);
      expect(api.sendKey).toHaveBeenLastCalledWith('OK');
    });

    it('does not offer "Tentar de Novo" when the PC is offline (the send is blocked)', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('PC Desligado');
      expect(help()?.canRetry).toBe(false);
    });

    it('does not offer "Tentar de Novo" for the limit, which the server just refused', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(429));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Toques Demais');
      expect(help()?.canRetry).toBe(false);
    });

    it('a stale shortcut says to refresh the list instead of "try again"', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(409, 'shortcut-disabled'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Lista Desatualizada');
      expect(help()?.help.fix).toBe('Atualize a lista de atalhos.');
    });

    it('a retry after the connection dropped says why instead of doing nothing', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()?.canRetry).toBe(true);
      online.set(false);
      service().retry();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
      expect(help()?.help.title).toBe('Sem Internet');
    });

    it.each([
      ['session', problem(401)],
      ['forbidden', problem(403)],
      ['unsupported', problem(409, 'settings-unsupported')],
      ['shortcut-disabled', problem(409, 'shortcut-disabled')],
    ])(
      'does not offer "Tentar de Novo" for %s, where repeating cannot work',
      async (_name, error) => {
        await started();
        api.sendKey.mockRejectedValueOnce(error);
        await store.sendKey('OK');
        expect(help()).not.toBeNull();
        expect(help()?.canRetry).toBe(false);
      },
    );

    it('the sheet of a failure does not survive leaving the remote', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()).not.toBeNull();
      store.stop();
      expect(help()).toBeNull();
    });

    it('the sheet of a failure does not survive the account changing', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()).not.toBeNull();
      identify('outra');
      await store.sendKey('OK').catch(() => undefined);
      expect(help()).toBeNull();
    });

    it('a retry that outlives the remote does nothing', async () => {
      await started();
      const open = vi.spyOn(service(), 'open');
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      const retry = open.mock.calls[0][0].retry;
      store.stop();
      retry?.();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('a key that fails after leaving the remote opens no sheet over the next screen', async () => {
      await started();
      let fail: (reason: unknown) => void = () => undefined;
      api.sendKey.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const pending = store.sendKey('OK');
      store.stop();
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(help()).toBeNull();
    });

    it('a cleanup that settles after leaving the remote opens no sheet', async () => {
      await started();
      let fail: (reason: unknown) => void = () => undefined;
      api.cleanup.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const pending = store.cleanup();
      store.stop();
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(help()).toBeNull();
    });

    it('a cleanup with failed steps is not reported as "TV limpa."', async () => {
      await started();
      api.cleanup.mockResolvedValueOnce({
        ok: true,
        latencyMs: 9000,
        closedApps: 0,
        freedMb: null,
        memoryBeforeMb: null,
        memoryAfterMb: null,
        failedSteps: ['go-home'],
      });
      await expect(store.cleanup()).resolves.toBe(true);
      expect(store.notice()).toBeNull();
      expect(help()?.help.message).toBe(
        'A limpeza terminou, mas algumas etapas não deram certo. Confira a TV.',
      );
      expect(help()?.canRetry).toBe(true);
    });

    it('an action blocked for lack of internet says "Sem Internet"', async () => {
      await started();
      online.set(false);
      const id = store.shortcuts()![0].id;
      await store.renameShortcut(id, 'Novo nome');
      expect(help()?.help.title).toBe('Sem Internet');
    });

    describe('"O PC está reconectando."', () => {
      const unavailable = (extra: object) =>
        new HttpErrorResponse({
          status: 503,
          error: { type: 'https://uniover.app/problems/agent-offline', ...extra },
        });
      const failWith = async (error: unknown) => {
        await started();
        api.sendKey.mockRejectedValueOnce(error);
        await store.sendKey('OK');
        expect(help()).not.toBeNull();
        await vi.advanceTimersByTimeAsync(1_000);
      };

      it('ends when the state arrives with the PC connected, and no key is sent again', async () => {
        await failWith(unavailable({ reconnecting: true }));
        expect(help()?.help.message).toBe('O PC está reconectando.');
        expect(help()?.ended).toBe(false);
        emit('tv.state', hot);
        expect(help()?.ended).toBe(true);
        expect(api.sendKey).toHaveBeenCalledTimes(1);
      });

      it('goes on while the state says that the PC is away, or only the apps arrive', async () => {
        await failWith(unavailable({ reconnecting: true }));
        emit('tv.shortcuts', []);
        expect(help()?.ended).toBe(false);
        emit('tv.state', { ...hot, agentOnline: false });
        expect(help()?.ended).toBe(false);
      });

      it.each([
        ['a PC that does not answer', unavailable({ reconnecting: true, stalled: true })],
        ['a PC that is off', unavailable({})],
        ['a TV that did not answer', problem(504, 'agent-timeout')],
        ['the network', new HttpErrorResponse({ status: 0 })],
      ])('the sheet of %s stays when the PC returns', async (_name, error) => {
        await failWith(error);
        emit('tv.state', hot);
        expect(help()?.ended).toBe(false);
      });
    });
  });
});
