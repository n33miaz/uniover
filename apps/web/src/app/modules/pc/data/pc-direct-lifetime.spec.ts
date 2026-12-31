import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { BYE_FLUSH_MS } from '../../../core/direct/direct-channel';
import { CLOCK_TIMEOUT_MS, DIRECT_BACKOFF_MS, DirectNotSent, STABLE_MS } from './pc-direct';
import {
  FAKE_TIMERS,
  freezeClock,
  openChannel,
  openWithFakeTimers,
  setup,
  stopAndRestoreClock,
} from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect clock and lifetime', () => {
  it('stays on the cloud until the agent says it has the clock scale (the first command is refused without it)', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const connection = connections[0]!;
    connection.channel('pointer').respond = false;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    connection.channel('input').receive({ k: 'ready', life: 600 });
    await vi.advanceTimersByTimeAsync(500);

    expect(direct.mode()).toBe('cloud');
    expect(direct.canUse()).toBe(false);
    // Os sinais de vida seguem saindo enquanto espera (dois que concordam firmam a escala).
    expect(
      connection.channel('pointer').sent.filter((m) => m['k'] === 'ping').length,
    ).toBeGreaterThan(2);

    // Um `pong` que ainda diz "sem escala" não basta; o que diz "tenho" abre o canal.
    connection.channel('pointer').receive({ k: 'pong', n: 1, c: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(direct.mode()).toBe('cloud');
    connection.channel('pointer').receive({ k: 'pong', n: 2, c: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(direct.mode()).toBe('direct');
  });

  it('gives up on a channel whose agent never gets the clock scale, and tries again later', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const first = connections[0]!;
    first.channel('pointer').respond = false;
    first.channel('pointer').open();
    first.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    first.channel('input').receive({ k: 'ready', life: 600 });
    await vi.advanceTimersByTimeAsync(CLOCK_TIMEOUT_MS + 100 + BYE_FLUSH_MS);

    expect(direct.mode()).toBe('cloud');
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);
    expect(connections).toHaveLength(2);
  });

  it('opens a new channel before the lifetime ends, with nobody noticing, when nothing is held', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections, signaling } = setup();
    const lost = vi.fn();
    direct.onLost(lost);
    const first = await openWithFakeTimers(direct, connections, 0, 50); // a vida é de 50 s: renova aos 20 s
    expect(direct.mode()).toBe('direct');

    await vi.advanceTimersByTimeAsync(19_000);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(first.closed).toBe(false);
    const next = connections[1]!;
    next.channel('pointer').open();
    next.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    next.channel('input').receive({ k: 'ready', life: 600 });
    await vi.advanceTimersByTimeAsync(10 + BYE_FLUSH_MS);

    expect(first.closed).toBe(true);
    expect(signaling.close).toHaveBeenCalledWith('s1', false);
    expect(connections).toHaveLength(2);
    expect(lost).not.toHaveBeenCalled(); // renovar não é perder: nada foi segurado nem solto
  });

  it('waits for what is held to be released before it renews the channel', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    let held = true;
    direct.setBusyProbe(() => held);
    await openWithFakeTimers(direct, connections, 0, 50);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(connections).toHaveLength(1);
    expect(direct.mode()).toBe('direct');

    held = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(connections).toHaveLength(2);
  });

  it.each(['replaced', 'revoked'])(
    'after the agent says %s the channel is not retried by itself, only when the screen opens again',
    async (reason) => {
      vi.useFakeTimers(FAKE_TIMERS);
      const { direct, connections } = setup();
      const lost = vi.fn();
      direct.onLost(lost);
      const first = await openWithFakeTimers(direct, connections);
      first.channel('input').receive({ k: 'bye', r: reason });
      await vi.advanceTimersByTimeAsync(10);

      expect(direct.mode()).toBe('cloud');
      expect(lost).toHaveBeenCalledTimes(1); // a tela alinha o estado: o agente já soltou o que segurava
      await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS.at(-1)! * 3);
      expect(connections).toHaveLength(1);

      direct.start(); // a próxima visita à tela
      await vi.advanceTimersByTimeAsync(10);
      expect(connections).toHaveLength(2);
    },
  );

  it('a send that throws with the channel still open hands the input back to the cloud until it is done', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);
    expect(direct.canUse()).toBe(true); // a primeira entrada: o canal assumiu

    input.send = () => {
      throw new Error('o canal fechou agora');
    };
    await expect(direct.command('pc.media.v1', { action: 'MUTE' })).rejects.toBeInstanceOf(
      DirectNotSent,
    );
    // Antes de o pedido da nuvem entrar em voo (passos assíncronos de quem chama), o canal também não pode ser readotado.
    expect(direct.canUse()).toBe(false);
    // Quem chama recua para a nuvem: o pedido dela está em voo, e o próximo comando NÃO pode passar por ela na frente.
    let finish: () => void = () => undefined;
    const cloud = direct.trackCloud(new Promise<void>((resolve) => (finish = resolve)));
    expect(direct.canUse()).toBe(false);

    finish();
    await cloud;
  });

  it('a 409 pc-direct-revoked on the offer suspends the channel: no backoff retry, back on the next screen visit', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections, signaling } = setup();
    signaling.offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 409,
        error: { type: 'https://uniover.app/problems/pc-direct-revoked' },
      }),
    );
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS.at(-1)! * 3);
    expect(connections).toHaveLength(1);

    direct.start(); // a próxima visita à tela
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(2);
  });

  it('a revoked suspension also ends when the access token is renewed', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections, signaling } = setup();
    const session = TestBed.inject(SessionState);
    session.setToken('token-1', 600, 1_000);
    signaling.offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 409,
        error: { type: 'https://uniover.app/problems/pc-direct-revoked' },
      }),
    );
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS.at(-1)! * 2);
    expect(connections).toHaveLength(1);

    session.setToken('token-2', 600, 2_000_000); // o refresh trouxe outro token de acesso
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(2);
  });

  it('any other 409 on the offer keeps the generic retry with backoff', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections, signaling } = setup();
    signaling.offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 409,
        error: { type: 'https://uniover.app/problems/pc-direct-unavailable' },
      }),
    );
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);

    expect(connections).toHaveLength(2);
  });

  it('opens another channel at once when the agent says the lifetime is over', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    const first = await openWithFakeTimers(direct, connections);
    first.channel('input').receive({ k: 'bye', r: 'lifetime' });
    await vi.advanceTimersByTimeAsync(10);

    expect(connections).toHaveLength(2);
  });

  it('follows the backoff after the other reasons (the cloud closed it, idle...)', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    const first = await openWithFakeTimers(direct, connections);
    first.channel('input').receive({ k: 'bye', r: 'cloud' });
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 100);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);

    expect(connections).toHaveLength(2);
  });

  it('the backoff grows when the channel keeps dropping soon after it opens (two devices fighting)', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    const first = await openWithFakeTimers(direct, connections);
    first.channel('input').receive({ k: 'bye', r: 'cloud' }); // caiu logo: 5 s
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);
    expect(connections).toHaveLength(2);
    const second = await openWithFakeTimers(direct, connections, 1);
    second.channel('input').receive({ k: 'bye', r: 'cloud' }); // caiu logo de novo: agora 15 s, não 5

    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 500);
    expect(connections).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[1]!);
    expect(connections).toHaveLength(3);
  });

  it('a channel that lasted a while and then drops starts the backoff over', async () => {
    vi.useFakeTimers(FAKE_TIMERS);
    const { direct, connections } = setup();
    const first = await openWithFakeTimers(direct, connections);
    first.channel('input').receive({ k: 'bye', r: 'cloud' });
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);
    const second = await openWithFakeTimers(direct, connections, 1);
    await vi.advanceTimersByTimeAsync(STABLE_MS + 1_000); // o agente de mentira responde aos sinais de vida
    second.channel('input').receive({ k: 'bye', r: 'cloud' });

    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);
    expect(connections).toHaveLength(3);
  });

  it('after the first command the channel keeps every input, even with the cloud busy with something else', async () => {
    const { direct, connections } = setup();
    await openChannel(direct, connections);
    expect(direct.canUse()).toBe(true); // a nuvem sem nada em voo: o canal assume (primeiro uso)

    let finish: () => void = () => undefined;
    void direct.trackCloud(new Promise<void>((resolve) => (finish = resolve)));
    // Energia ou favorito pela nuvem não tiram o canal da entrada (o agente só fecha o canal por entrada da nuvem).
    expect(direct.canUse()).toBe(true);
    finish();
  });

  it('the first use waits for the cloud to settle, and then it never mixes again', async () => {
    const { direct, connections } = setup();
    await openChannel(direct, connections);
    // (openChannel não chamou canUse: ainda não houve primeiro uso)
    freezeClock();
    let finish: () => void = () => undefined;
    const request = direct.trackCloud(new Promise<void>((resolve) => (finish = resolve)));
    expect(direct.canUse()).toBe(false);
    finish();
    await request;
    expect(direct.canUse()).toBe(true);
    void direct.trackCloud(new Promise<void>(() => undefined));
    expect(direct.canUse()).toBe(true);
  });
});
