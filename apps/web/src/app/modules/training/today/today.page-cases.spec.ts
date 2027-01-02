import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import { eventually, item, saveRoutine } from '../shell/screen-test-kit';
import { IllustrationPrefetcher } from '../illustrations/illustration-prefetcher';
import { open, show } from './today-page-test-kit';

describe('TodayPage', () => {
  afterEach(() => localStorage.clear());

  describe('warming the figures for offline use', () => {
    // O exercício do teste tem um par de figuras (duas poses); o aquecimento só vale quando as duas estão guardadas.
    async function openWarming(warm: ReturnType<typeof vi.fn>) {
      TestBed.overrideProvider(IllustrationPrefetcher, { useValue: { warm } });
      const kit = await open();
      await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
      const shown = await show(kit);
      return shown;
    }

    it('asks again when the network drops halfway, as soon as it is back', async () => {
      let completeFirst: (stored: number) => void = () => undefined;
      const first = new Promise<number>((resolve) => {
        completeFirst = resolve;
      });
      const warm = vi.fn().mockReturnValueOnce(first).mockResolvedValue(2);
      const { fixture } = await openWarming(warm);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));
      expect(warm.mock.calls[0][0]).toEqual(['supino-reto-com-barra']);

      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      completeFirst(1);
      await first;
      connectivity.online.set(true);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(2));
    });

    /**
     * Derruba e devolve a rede e só volta quando a tela parou de pedir: a volta também relê as rotinas, e um pedido
     * atrasado, chegando depois do fim do primeiro download, esconderia o que o teste quer ver.
     */
    async function reconnect(fixture: Awaited<ReturnType<typeof openWarming>>['fixture']) {
      const get = vi.spyOn(TestBed.inject(CatalogRepository), 'get');
      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      connectivity.online.set(true);
      fixture.detectChanges();
      let seen = 0;
      await vi.waitFor(
        () => {
          const before = seen;
          seen = get.mock.calls.length;
          expect(seen).toBeGreaterThan(0);
          expect(seen).toBe(before);
        },
        { timeout: 3000, interval: 200 },
      );
    }

    interface Settle {
      resolve: (stored: number) => void;
      reject: (error: Error) => void;
    }

    it.each([
      ['incomplete', (first: Settle) => first.resolve(1), 2],
      ['rejected', (first: Settle) => first.reject(new Error('offline')), 2],
      ['complete', (first: Settle) => first.resolve(2), 1],
    ])(
      'remembers the network coming back while the first download is still running (%s)',
      async (_, settle, calls) => {
        let first!: Settle;
        const pending = new Promise<number>((resolve, reject) => {
          first = { resolve, reject };
        });
        const warm = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(1);
        const { fixture } = await openWarming(warm);
        await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));

        await reconnect(fixture);
        expect(warm).toHaveBeenCalledTimes(1);
        settle(first);

        await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(calls));
        // Sem um pedido novo, o conjunto que continua incompleto não é buscado em laço.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(warm).toHaveBeenCalledTimes(calls);
      },
    );

    it('does not ask again once every file is stored', async () => {
      const warm = vi.fn().mockResolvedValue(2);
      const { fixture } = await openWarming(warm);
      await eventually(fixture, () => expect(warm).toHaveBeenCalledTimes(1));

      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.online.set(false);
      fixture.detectChanges();
      connectivity.online.set(true);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(warm).toHaveBeenCalledTimes(1);
    });
  });
});
