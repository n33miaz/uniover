import { TestBed } from '@angular/core/testing';
import { TvApi } from './tv-api';
import { TV_CONFIG, type TvConfig } from './tv-config';
import { TvPresence } from './tv-presence';

/**
 * A página oculta, o espaço de 5 s entre toques e a espera do comando estão em tv-store.spec.ts. Aqui ficam os limites
 * exatos e o que acontece com o sinal seguinte.
 */
describe('TvPresence', () => {
  const MIN_INTERVAL_MS = 5_000;
  const MAX_WAIT_MS = 1_500;

  let send: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let presence: TvPresence;

  /** Diz se a chamada já voltou, sem esperar por ela. */
  function follow(call: Promise<void>) {
    const state = { returned: false };
    void call.then(() => (state.returned = true));
    return state;
  }

  const hung = () => new Promise<void>(() => undefined);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    send = vi.fn(() => Promise.resolve());
    const config: Partial<TvConfig> = {
      presenceMinIntervalMs: MIN_INTERVAL_MS,
      presenceMaxWaitMs: MAX_WAIT_MS,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: { presence: send } },
        { provide: TV_CONFIG, useValue: config },
      ],
    });
    presence = TestBed.inject(TvPresence);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('manda de novo só quando o espaço mínimo termina, contado do começo do sinal', async () => {
    await presence.signal();
    await vi.advanceTimersByTimeAsync(MIN_INTERVAL_MS - 1);
    await presence.signal();
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await presence.signal();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('um toque com a página oculta não gasta o espaço mínimo', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await presence.signal();
    expect(send).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    await presence.signal();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('depois de uma falha o toque seguinte já manda, sem esperar o espaço mínimo', async () => {
    send.mockRejectedValueOnce(new Error('sem resposta'));
    await expect(presence.signal()).resolves.toBeUndefined();
    await presence.signal();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('volta exatamente no limite da espera quando o envio não termina', async () => {
    send.mockImplementation(hung);
    const call = follow(presence.signal());
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 1);
    expect(call.returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.returned).toBe(true);
  });

  it('quem chega no meio do envio espera até o seu próprio limite, sem mandar outro', async () => {
    send.mockImplementation(hung);
    void presence.signal();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = follow(presence.signal());
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 1);
    expect(second.returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(second.returned).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('com o envio terminado, uma chamada dentro do espaço volta na hora e não deixa relógio', async () => {
    await presence.signal();
    const again = follow(presence.signal());
    await vi.advanceTimersByTimeAsync(0);
    expect(again.returned).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('o fim de um envio antigo não esconde o que ainda está a caminho', async () => {
    let finishFirst!: () => void;
    send.mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)));
    send.mockImplementationOnce(hung);
    void presence.signal();
    await vi.advanceTimersByTimeAsync(MIN_INTERVAL_MS);
    void presence.signal();
    finishFirst();
    await vi.advanceTimersByTimeAsync(0);
    const third = follow(presence.signal());
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(third.returned).toBe(false);
  });
});
