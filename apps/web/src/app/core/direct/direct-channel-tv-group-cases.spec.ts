import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_TV_MAX_RTT_MS, DirectNotSent, DirectRetryCloud } from './direct-channel';
import { tvTarget, setup, finishOpening, openForTv } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel TV commands', () => {
  it('sends a key as the same cmd message of the PC, without the pointer total, and resolves on the ack', async () => {
    const { channel, connections } = setup();
    const { input } = await openForTv(channel, connections);

    const sending = channel.command('tv.key.v3', { key: 'RIGHT' });
    const message = input.last('cmd')!;
    expect(message).toMatchObject({ k: 'cmd', t: 'tv.key.v3', b: { key: 'RIGHT' } });
    expect(message['p']).toBeUndefined();
    expect(typeof message['ts']).toBe('number');
    input.receive({ k: 'ack', i: message['i'], ok: true });

    await expect(sending).resolves.toBeUndefined();
  });

  it('turns the refusal of the agent into the error shape of the cloud', async () => {
    const { channel, connections } = setup();
    const { input } = await openForTv(channel, connections);

    const sending = channel.command('tv.key.v3', { key: 'OK' });
    input.receive({ k: 'ack', i: input.last('cmd')!['i'], ok: false, c: 'TV_UNREACHABLE' });

    await expect(sending).rejects.toMatchObject({
      status: 502,
      error: { agentError: 'TV_UNREACHABLE' },
    });
  });

  it.each(['busy', 'rate_limited'])(
    'asks for the cloud when the agent refused the key before delivering it (%s)',
    async (code) => {
      const { channel, connections } = setup();
      const { input } = await openForTv(channel, connections);

      const sending = channel.command('tv.key.v3', { key: 'OK' });
      input.receive({ k: 'ack', i: input.last('cmd')!['i'], ok: false, c: code });

      await expect(sending).rejects.toBeInstanceOf(DirectRetryCloud);
    },
  );

  it('keeps a failure after the delivery as the error of the cloud, never as a retry', async () => {
    const { channel, connections } = setup();
    const { input } = await openForTv(channel, connections);

    const sending = channel.command('tv.text.v1', { text: 'a' });
    input.receive({ k: 'ack', i: input.last('cmd')!['i'], ok: false, c: 'failed' });

    const error = await sending.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(DirectRetryCloud);
    expect(error).toMatchObject({ status: 502 });
  });

  it('lists the TV messages from the ready of the agent: an agent that did not list them gets nothing', async () => {
    const { channel, connections } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    await finishOpening(channel, connections, 0, { k: 'ready', life: 600, sc: ['tv'] });

    expect(channel.accepts('tv.key.v3')).toBe(false);
    expect(channel.accepts('tv.text.v1')).toBe(false);
  });

  it('accepts the TV messages the agent listed', async () => {
    const { channel, connections } = setup();
    await openForTv(channel, connections);

    expect(channel.accepts('tv.key.v3')).toBe(true);
    expect(channel.accepts('tv.text.v1')).toBe(true);
  });

  it('only carries the TV with the session of the TV open', async () => {
    const { channel, connections } = setup();
    await openForTv(channel, connections);
    expect(channel.canUseTv()).toBe(true);

    channel.setTvTarget(tvTarget({ live: false }));
    expect(channel.canUseTv()).toBe(false);

    channel.setTvTarget(tvTarget({ live: true }));
    expect(channel.canUseTv()).toBe(true);
  });

  it('leaves the TV to the cloud while a request of the TV is in flight, and takes it back after', async () => {
    const { channel, connections } = setup();
    await openForTv(channel, connections);

    let finish: (value: string) => void = () => undefined;
    const inFlight = channel.trackTvCloud(new Promise<string>((resolve) => (finish = resolve)));
    expect(channel.canUseTv()).toBe(false);

    finish('ok');
    await inFlight;
    expect(channel.canUseTv()).toBe(true);
  });

  it('leaves the TV to the cloud when the channel is slower than the cloud floor', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    const { channel, connections } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(10);
    const { pointer } = await finishOpening(channel, connections, 0);

    // O agente demora a responder o sinal de vida: a ida e volta medida passa do piso da nuvem.
    pointer.send = (text: string) => {
      const ping = JSON.parse(text) as Record<string, unknown>;
      setTimeout(
        () => pointer.receive({ k: 'pong', n: ping['n'], c: true }),
        DIRECT_TV_MAX_RTT_MS + 100,
      );
    };
    await vi.advanceTimersByTimeAsync(3_000);

    expect(channel.rtt()).toBeGreaterThan(DIRECT_TV_MAX_RTT_MS);
    expect(channel.canUseTv()).toBe(false);
  });

  it('never sends when the channel is not open: nothing leaves and the caller goes to the cloud', async () => {
    const { channel } = setup();

    await expect(channel.command('tv.key.v3', { key: 'UP' })).rejects.toBeInstanceOf(DirectNotSent);
    expect(channel.canUseTv()).toBe(false);
  });

  it('marks an unanswered key as uncertain when the channel drops, never to be resent', async () => {
    const { channel, connections } = setup();
    const { input } = await openForTv(channel, connections);

    const sending = channel.command('tv.key.v3', { key: 'UP' });
    input.close();

    await expect(sending).rejects.toBeInstanceOf(HttpErrorResponse);
    await expect(sending).rejects.toMatchObject({ status: 504 });
  });
});
