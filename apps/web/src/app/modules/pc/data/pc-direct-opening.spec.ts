import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { BYE_FLUSH_MS } from '../../../core/direct/direct-channel';
import {
  DIRECT_BACKOFF_MS,
  DirectNotSent,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  PcDirect,
} from './pc-direct';
import { flush, openChannel, setup, stopAndRestoreClock } from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect opening', () => {
  it('does nothing without WebRTC in the browser, and the cloud stays the way', async () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PcAvailability,
          useValue: { status: signal(status({ capabilities: [PC_RTC_CAPABILITY] })).asReadonly() },
        },
        { provide: PC_RTC_FACTORY, useValue: null },
      ],
    });
    const direct = TestBed.inject(PcDirect);
    direct.start();
    await flush();

    expect(direct.mode()).toBe('cloud');
    expect(direct.canUse()).toBe(false);
    await expect(direct.command('pc.key.v1', { key: 'A' })).rejects.toBeInstanceOf(DirectNotSent);
    expect(() => direct.sendPointer(1, 1, 0, 0)).toThrow(DirectNotSent);
  });

  it.each<[string, Partial<PcStatus>]>([
    ['the agent does not declare pc.rtc.v1', { capabilities: [] }],
    ['the PC is offline', { online: false, capabilities: [PC_RTC_CAPABILITY] }],
    ['there is no PC', { available: false, online: false, capabilities: [] }],
  ])('does not try when %s', async (_name, overrides) => {
    const { direct, connections, signaling } = setup(status(overrides));
    direct.start();
    await flush();

    expect(connections).toHaveLength(0);
    expect(signaling.offer).not.toHaveBeenCalled();
  });

  it('opens the two channels, offers through the API and authenticates with the token first', async () => {
    const { direct, connections, signaling } = setup();
    const { connection, pointer, input } = await openChannel(direct, connections);

    // O ponteiro sem ordem e sem retransmissão; a entrada ordenada e confiável.
    expect(pointer.options).toEqual({ ordered: false, maxRetransmits: 0 });
    expect(input.options).toEqual({ ordered: true });
    expect(signaling.offer).toHaveBeenCalledWith(expect.stringContaining('a=fingerprint'), {
      scopes: ['pc'],
      tvId: null,
    });
    expect(connection.remoteDescription).toEqual({ type: 'answer', sdp: 'ANSWER' });
    // A primeira (e única até o ready) mensagem do canal de entrada é o token que a API emitiu.
    expect(input.sent[0]).toEqual({
      k: 'auth',
      tok: 'tok-1',
      cs: 0,
      ce: direct.cloudEpoch,
    });
    expect(pointer.sent.filter((m) => m['k'] === 'ptr')).toEqual([]);
  });

  it('the first ping goes right behind the token, without waiting for the ready', async () => {
    const { direct, connections } = setup();
    direct.start();
    await vi.waitFor(() => expect(connections[0]?.remoteDescription).not.toBeNull());
    const [pointer, input] = ['pointer', 'input'].map((label) => connections[0]!.channel(label));
    const tokenFirst: boolean[] = [];
    const send = pointer!.send.bind(pointer);
    pointer!.send = (text: string) => {
      tokenFirst.push(input!.last('auth') !== undefined);
      send(text);
    };
    pointer!.open();
    input!.open();
    await flush();

    expect(tokenFirst).toEqual([true]);
    expect(pointer!.sent).toEqual([expect.objectContaining({ k: 'ping', n: 1 })]);
    expect(direct.mode()).toBe('cloud'); // the scale alone opens nothing: the agent has to accept the token

    input!.receive({ k: 'ready' });
    await vi.waitFor(() => expect(direct.mode()).toBe('direct'));
    expect(pointer!.sent).toHaveLength(1);
  });

  it('shows the cloud until the agent accepts the token', async () => {
    const { direct, connections } = setup();
    direct.start();
    await vi.waitFor(() => expect(connections[0]?.remoteDescription).not.toBeNull());
    connections[0]!.channel('pointer').open();
    connections[0]!.channel('input').open();
    await flush();

    expect(direct.mode()).toBe('cloud');
    expect(direct.canUse()).toBe(false);
  });

  it('falls back silently when the offer fails, and tries again after the backoff', async () => {
    const { direct, connections, signaling } = setup();
    signaling.offer.mockRejectedValueOnce(new HttpErrorResponse({ status: 409 }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    direct.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(direct.mode()).toBe('cloud');
    expect(connections).toHaveLength(1);
    expect(connections[0]!.closed).toBe(true);

    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 20);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40);
    expect(connections).toHaveLength(2);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  it('the backoff grows (5, 15, 60 s) and then stays', async () => {
    const { direct, connections, signaling } = setup();
    signaling.offer.mockRejectedValue(new Error('sem rede'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(1);
    for (const [index, wait] of DIRECT_BACKOFF_MS.entries()) {
      await vi.advanceTimersByTimeAsync(wait + 20);
      expect(connections).toHaveLength(index + 2);
    }
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS.at(-1)! + 20);
    expect(connections).toHaveLength(DIRECT_BACKOFF_MS.length + 2);
  });

  it('does not try while the page is hidden, and tries when it shows again', async () => {
    const { direct, connections } = setup();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    direct.start();
    await flush();
    expect(connections).toHaveLength(0);

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    direct.stop();
    visibility.mockRestore();
  });

  it('opens later when the agent starts declaring the capability (the status poll)', async () => {
    const { direct, connections, current } = setup(status({ capabilities: [] }));
    direct.start();
    await flush();
    expect(connections).toHaveLength(0);

    current.set(status({ capabilities: [PC_RTC_CAPABILITY] }));
    TestBed.tick();
    await vi.waitFor(() => expect(connections).toHaveLength(1));
  });

  it('closing the screen closes the channel and tells the API, and never retries', async () => {
    const { direct, connections, signaling } = setup();
    const { connection } = await openChannel(direct, connections);
    direct.stop();

    await vi.waitFor(() => expect(connection.closed).toBe(true), { timeout: BYE_FLUSH_MS * 10 }); // espera o instante do `bye`
    expect(direct.mode()).toBe('cloud');
    expect(signaling.close).toHaveBeenCalledWith('s1', false);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS.at(-1)! * 2);
    expect(connections).toHaveLength(1);
  });

  it('leaving the page closes the channel with a keepalive close', async () => {
    const { direct, connections, signaling } = setup();
    await openChannel(direct, connections);
    window.dispatchEvent(new Event('pagehide'));

    expect(direct.mode()).toBe('cloud');
    expect(signaling.close).toHaveBeenCalledWith('s1', true);
    vi.restoreAllMocks();
    direct.stop();
  });

  it('an account change closes the channel (it was the other account PC)', async () => {
    const { direct, connections } = setup();
    const { connection } = await openChannel(direct, connections);
    TestBed.inject(SessionState).setUser({
      id: 'outra',
      email: 'outra@exemplo.com',
      displayName: 'Outra',
      role: 'owner',
    });
    TestBed.tick();

    await vi.waitFor(() => expect(connection.closed).toBe(true), { timeout: BYE_FLUSH_MS * 10 });
    expect(direct.mode()).toBe('cloud');
  });
});
