import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import { ClientTelemetry } from '../telemetry/client-telemetry';
import {
  DirectChannel,
  DirectSignaling,
  OPEN_TIMEOUT_MS,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  directOpenCauseOf,
} from './direct-channel';

class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  constructor(readonly label: string) {
    super();
  }
  send(): void {
    // nada responde: o teste de abertura nunca chega ao `ready`
  }
  close(): void {
    this.readyState = 'closed';
  }
}

class FakeConnection extends EventTarget {
  iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];
  createDataChannel(label: string) {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }
  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'v=0' });
  }
  setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
    return Promise.resolve();
  }
  setRemoteDescription() {
    return Promise.resolve();
  }
  close(): void {
    this.connectionState = 'closed';
  }
}

const status: PcStatus = {
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
};

function setup() {
  const record = vi.fn();
  const signaling = {
    offer: vi.fn(() =>
      Promise.resolve({ sessionId: 's1', sdp: 'ANSWER', token: 'secret-token', scopes: ['pc'] }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: PcAvailability,
        useValue: { status: signal<PcStatus | null>(status).asReadonly() },
      },
      { provide: DirectSignaling, useValue: signaling },
      { provide: ClientTelemetry, useValue: { record } },
      {
        provide: PC_RTC_FACTORY,
        useValue: () => new FakeConnection() as unknown as RTCPeerConnection,
      },
    ],
  });
  return { channel: TestBed.inject(DirectChannel), signaling, record };
}

const problem = (status: number, type?: string) =>
  new HttpErrorResponse({
    status,
    error: type ? { type: `https://uniover.dev/problems/${type}` } : null,
  });

afterEach(() => {
  vi.useRealTimers();
});

describe('direct channel open failure cause', () => {
  it('maps each step and API answer to one closed cause', () => {
    expect(directOpenCauseOf(problem(403, 'pc-direct-forbidden'), 'offer')).toBe('forbidden');
    expect(directOpenCauseOf(problem(403, 'pc-device-denied'), 'offer')).toBe('device-denied');
    expect(directOpenCauseOf(problem(409, 'pc-direct-revoked'), 'offer')).toBe('access-lost');
    expect(directOpenCauseOf(problem(0), 'offer')).toBe('offer-network');
    expect(directOpenCauseOf(problem(401), 'offer')).toBe('offer-session');
    expect(directOpenCauseOf(problem(503), 'offer')).toBe('offer-unavailable');
    expect(directOpenCauseOf(new Error('formato'), 'offer')).toBe('offer-failed');
    expect(directOpenCauseOf(new Error('x'), 'setup')).toBe('setup');
    expect(directOpenCauseOf(new Error('x'), 'local-offer')).toBe('local-offer');
    expect(directOpenCauseOf(new Error('x'), 'remote-answer')).toBe('remote-answer');
    expect(directOpenCauseOf(new Error('x'), 'channels')).toBe('open-timeout');
    expect(directOpenCauseOf(new Error('x'), 'ready')).toBe('start-timeout');
    expect(directOpenCauseOf(new Error('x'), 'clock')).toBe('clock-timeout');
  });

  it('exposes the cause and records it once when the API refuses the offer', async () => {
    const { channel, signaling, record } = setup();
    signaling.offer.mockRejectedValueOnce(problem(403, 'pc-direct-forbidden'));
    channel.start('pc');

    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('forbidden'));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      kind: 'command-failure',
      module: 'pc',
      code: 'direct.forbidden',
      transport: 'direct',
    });
  });

  it('records the network cause without any message, offer or token', async () => {
    const { channel, signaling, record } = setup();
    signaling.offer.mockRejectedValueOnce(problem(0));
    channel.start('pc');

    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('offer-network'));
    const serialized = JSON.stringify(record.mock.calls);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('v=0');
    expect(record.mock.calls[0]?.[0]).toMatchObject({ code: 'direct.offer-network' });
  });

  it('names the step when the channels never open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, record } = setup();
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 100);

    expect(channel.pcOpenFailure()).toBe('open-timeout');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'direct.open-timeout' }));
  });
});

describe('direct channel retry after a refused offer', () => {
  const fakeTimers = () =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

  it('retries at once when the device is approved while the offer is negotiating', async () => {
    fakeTimers();
    const { channel, signaling } = setup();
    let refuse: (error: unknown) => void = () => undefined;
    signaling.offer.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(0);
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    channel.retryNow();
    refuse(problem(403, 'pc-device-pending'));
    await vi.advanceTimersByTimeAsync(0);

    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  it('stops repeating on its own after a forbidden refusal and retries only on retryNow', async () => {
    fakeTimers();
    const { channel, signaling } = setup();
    signaling.offer.mockRejectedValue(problem(403, 'pc-direct-forbidden'));
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(channel.pcOfferRefusal()).toBe('forbidden');

    channel.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });
});
