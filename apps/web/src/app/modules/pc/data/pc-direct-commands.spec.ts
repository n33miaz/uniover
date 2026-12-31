import { HttpErrorResponse } from '@angular/common/http';
import { ACK_TIMEOUT_MS, DIRECT_BACKOFF_MS, DirectNotSent, PING_MS } from './pc-direct';
import { openChannel, setup, stopAndRestoreClock } from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect commands', () => {
  it('sends the command with the pointer snapshot and resolves on the agent ack', async () => {
    const { direct, connections } = setup();
    const { input } = await openChannel(direct, connections);
    direct.sendPointer(12, -4, 0, 0);
    const sending = direct.command('pc.click.v1', { button: 'LEFT', action: 'DOWN' });
    const message = input.last('cmd')!;
    expect(message).toMatchObject({
      k: 'cmd',
      t: 'pc.click.v1',
      b: { button: 'LEFT', action: 'DOWN' },
      p: { s: 1, x: 12, y: -4, w: 0, h: 0 },
    });
    expect(typeof message['ts']).toBe('number');

    input.receive({ k: 'ack', i: message['i'], ok: true });
    await expect(sending).resolves.toBeUndefined();
  });

  it.each<[string, number]>([
    ['rate_limited', 429],
    ['invalid_message', 400],
    ['not_allowed', 400],
    ['expired', 504],
    ['failed', 502],
  ])(
    'an agent refusal %s becomes the same error the cloud gives (%i)',
    async (code, httpStatus) => {
      const { direct, connections } = setup();
      const { input } = await openChannel(direct, connections);
      const sending = direct.command('pc.key.v1', { key: 'A' });
      input.receive({ k: 'ack', i: input.last('cmd')!['i'], ok: false, c: code });

      const error = (await sending.catch((e: unknown) => e)) as HttpErrorResponse;
      expect(error).toBeInstanceOf(HttpErrorResponse);
      expect(error.status).toBe(httpStatus);
    },
  );

  it('no ack in time is an uncertain result (504), and the command is not sent again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { direct, connections } = setup();
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const connection = connections[0]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    connection.channel('input').receive({ k: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    const sending = direct.command('pc.text.v1', { text: 'x' });
    const failure = sending.catch((e: unknown) => e);
    // O sinal de vida segue respondido: só o ack deste comando não vem.
    for (let waited = 0; waited < ACK_TIMEOUT_MS; waited += PING_MS) {
      connection.channel('pointer').receive({ k: 'pong', n: -1 });
      await vi.advanceTimersByTimeAsync(PING_MS);
    }

    expect(((await failure) as HttpErrorResponse).status).toBe(504);
    expect(connection.channel('input').sent.filter((m) => m['k'] === 'cmd')).toHaveLength(1);
  });

  it('a channel that closes with commands waiting turns them into uncertain results, not resends', async () => {
    const { direct, connections } = setup();
    const { input, connection } = await openChannel(direct, connections);
    const sending = direct.command('pc.text.v1', { text: 'x' });
    const failure = sending.catch((e: unknown) => e);
    connection.connectionState = 'failed';
    connection.dispatchEvent(new Event('connectionstatechange'));

    expect(((await failure) as HttpErrorResponse).status).toBe(504);
    expect(direct.mode()).toBe('cloud');
    expect(input.sent.filter((m) => m['k'] === 'cmd')).toHaveLength(1);
    await expect(direct.command('pc.text.v1', { text: 'y' })).rejects.toBeInstanceOf(DirectNotSent);
  });

  it('tells the listeners when an open channel drops by itself', async () => {
    const { direct, connections } = setup();
    const lost = vi.fn();
    direct.onLost(lost);
    const { connection } = await openChannel(direct, connections);
    connection.connectionState = 'disconnected';
    connection.dispatchEvent(new Event('connectionstatechange'));

    // A short network failure is not a drop: the open channel waits for it to pass.
    expect(lost).not.toHaveBeenCalled();
    expect(direct.mode()).toBe('direct');

    connection.connectionState = 'failed';
    connection.dispatchEvent(new Event('connectionstatechange'));

    expect(lost).toHaveBeenCalledTimes(1);
    expect(direct.mode()).toBe('cloud');
  });

  it('an open channel that drops tries again after the first backoff (5 s), not by chance', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { direct, connections } = setup();
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    const first = connections[0]!;
    first.channel('pointer').open();
    first.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    first.channel('input').receive({ k: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    expect(direct.mode()).toBe('direct');

    first.channel('input').close(); // o canal de entrada cai sozinho
    expect(direct.mode()).toBe('cloud');
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 100);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(connections).toHaveLength(2);
  });

  it('does not tell the listeners when the screen closes the channel', async () => {
    const { direct, connections } = setup();
    const lost = vi.fn();
    direct.onLost(lost);
    await openChannel(direct, connections);
    direct.stop();

    expect(lost).not.toHaveBeenCalled();
  });
});
