import { BYE_FLUSH_MS } from '../../../core/direct/direct-channel';
import { DIRECT_BACKOFF_MS, PING_MS, STALL_MS, STALLED_FIRST_RETRY_MS } from './pc-direct';
import {
  type FakeConnection,
  openWithFakeTimers,
  setup,
  stopAndRestoreClock,
} from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect liveness', () => {
  async function openWithTimers(
    setupResult: ReturnType<typeof setup>,
  ): Promise<{ connection: FakeConnection }> {
    setupResult.direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const connection = setupResult.connections[0]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    connection.channel('input').receive({ k: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    return { connection };
  }

  it('pings once a second and measures the round trip from the pong', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    const result = setup();
    const { connection } = await openWithTimers(result);
    connection.channel('pointer').respond = false; // daqui o teste responde à mão
    await vi.advanceTimersByTimeAsync(PING_MS + 5);
    const ping = connection.channel('pointer').last('ping')!;
    // O primeiro sinal (n=1) firmou a escala de relógio na abertura; este é o primeiro do ritmo de 1 por segundo.
    expect(ping).toMatchObject({ k: 'ping', n: 2 });
    expect(typeof ping['t']).toBe('number');

    await vi.advanceTimersByTimeAsync(18);
    connection.channel('pointer').receive({ k: 'pong', n: 2, c: true });
    const rtt = result.direct.rtt();
    expect(rtt).toBeGreaterThanOrEqual(18);
    expect(rtt).toBeLessThan(60);
  });

  it('a channel that stops answering is dropped for the cloud, and tried again later', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    const result = setup();
    const lost = vi.fn();
    result.direct.onLost(lost);
    const { connection } = await openWithTimers(result);
    connection.channel('pointer').respond = false; // o agente parou de responder
    await vi.advanceTimersByTimeAsync(STALL_MS + PING_MS * 2 + BYE_FLUSH_MS);

    expect(result.direct.mode()).toBe('cloud');
    expect(connection.closed).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(result.signaling.close).toHaveBeenCalledWith('s1', false);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! + 50);
    expect(result.connections.length).toBeGreaterThan(1);
  });

  it('a slow answer of a few seconds does not drop the channel: only a second check in a row does', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    const result = setup();
    const { connection } = await openWithTimers(result);
    connection.channel('pointer').respond = false;
    // 3 s sem resposta (Wi-Fi com economia de energia) está abaixo do limite: nada acontece.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(result.direct.mode()).toBe('direct');
    // O limite estourou uma vez (4,5 s): a primeira amostra só avisa e o sinal de vida seguinte é o teste.
    await vi.advanceTimersByTimeAsync(STALL_MS - 3_000 + 500);
    expect(result.direct.mode()).toBe('direct');
    // A resposta voltou antes da segunda amostra: a contagem zera e o canal segue.
    connection.channel('pointer').receive({ k: 'pong', n: 2, c: true });
    await vi.advanceTimersByTimeAsync(PING_MS * 3);
    expect(result.direct.mode()).toBe('direct');
    expect(connection.closed).toBe(false);
  });

  it('the first reopening after a stalled channel is quick, but only once per stable life', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    const result = setup();
    const { connection } = await openWithTimers(result);
    connection.channel('pointer').respond = false;
    await vi.advanceTimersByTimeAsync(STALL_MS + PING_MS * 2);
    expect(result.direct.mode()).toBe('cloud');
    const before = result.connections.length;

    // Bem antes do recuo de uma falha (5 s): já voltou a tentar.
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS + 100);
    expect(result.connections.length).toBe(before + 1);
    expect(STALLED_FIRST_RETRY_MS).toBeLessThan(DIRECT_BACKOFF_MS[0]!);

    // O segundo canal também para logo: agora vale o recuo de sempre, sem repetir a volta rápida.
    const second = await openWithFakeTimers(result.direct, result.connections, 1);
    second.channel('pointer').respond = false;
    await vi.advanceTimersByTimeAsync(STALL_MS + PING_MS * 2);
    const countAfterSecondStall = result.connections.length;
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS + 500);
    expect(result.connections.length).toBe(countAfterSecondStall);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(result.connections.length).toBe(countAfterSecondStall + 1);
  });

  it('a channel that failed to open keeps the usual backoff, not the quick return', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    const result = setup();
    result.signaling.offer.mockRejectedValueOnce(new Error('sem rede'));
    result.direct.start();
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS + 200);
    expect(result.connections.length).toBe(1); // a oferta falhou: ainda não tenta de novo
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(result.connections.length).toBe(2);
  });
});
