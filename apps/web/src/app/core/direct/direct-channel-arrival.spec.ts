import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
} from './direct-channel';
import { RETURN_RETRY_GAP_MS } from './direct-channel-timing';
import { PcArrival } from './pc-arrival';

class FakeConnection extends EventTarget {
  iceGatheringState = 'complete';
  localDescription = { type: 'offer', sdp: 'v=0' };
  createDataChannel = () => Object.assign(new EventTarget(), { close: () => undefined });
  createOffer = () => Promise.resolve(this.localDescription);
  setLocalDescription = () => Promise.resolve();
  close = () => undefined;
}

const ON: PcStatus = {
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
};

describe('the direct channel when the PC comes back', () => {
  const status = signal<PcStatus | null>(ON);
  const refresh = vi.fn();
  const offer = vi.fn();
  /** What the live connection calls; `null` while nothing is heard. */
  let arrive: (() => void) | null;
  const watch = vi.fn((_: () => string | null, back: () => void) => {
    arrive = back;
    return () => (arrive = null);
  });
  let channel: DirectChannel;
  const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const refuse = () => Promise.reject(new HttpErrorResponse({ status: 503 }));

  beforeEach(async () => {
    vi.useFakeTimers();
    arrive = null;
    watch.mockClear();
    status.set(ON);
    refresh.mockReset();
    offer.mockReset().mockImplementation(refuse);
    TestBed.configureTestingModule({
      providers: [
        { provide: PcAvailability, useValue: { status: status.asReadonly(), refresh } },
        { provide: DirectSignaling, useValue: { offer, close: () => Promise.resolve() } },
        { provide: PcArrival, useValue: { watch } },
        { provide: PC_RTC_FACTORY, useValue: () => new FakeConnection() },
      ],
    });
    channel = TestBed.inject(DirectChannel);
    channel.start('pc');
    await after(0);
    expect(offer).toHaveBeenCalledTimes(1);
  });

  afterEach(() => {
    channel.stop('pc');
    vi.useRealTimers();
  });

  it('drops the wait in progress and tries at once', async () => {
    await after(5_000);
    expect(offer).toHaveBeenCalledTimes(2);
    await after(1_000);
    arrive!();
    await after(0);
    expect(offer).toHaveBeenCalledTimes(3);
  });

  it('keeps the waits after a failure of the network when no return is told', async () => {
    for (const [index, wait] of [5_000, 15_000, 60_000].entries()) {
      await after(wait - 1);
      expect(offer).toHaveBeenCalledTimes(index + 1);
      await after(1);
      expect(offer).toHaveBeenCalledTimes(index + 2);
    }
  });

  it('does not make a storm of tries when the PC comes and goes', async () => {
    const tries: number[] = [];
    offer.mockImplementation(() => {
      tries.push(Date.now());
      return refuse();
    });
    for (let second = 0; second < 30; second++) {
      arrive!();
      await after(1_000);
    }
    expect(tries.length).toBeGreaterThan(1);
    const gaps = tries.slice(1).map((at, index) => at - tries[index]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(RETURN_RETRY_GAP_MS);
  });

  it('tries once more when the PC came back with a try on its way that fails', async () => {
    let fail!: (error: unknown) => void;
    offer.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await after(5_000);
    expect(offer).toHaveBeenCalledTimes(2);
    arrive!();
    await after(0);
    expect(offer).toHaveBeenCalledTimes(2);
    fail(new HttpErrorResponse({ status: 503 }));
    await after(0);
    expect(offer).toHaveBeenCalledTimes(3);
    await after(14_000);
    expect(offer).toHaveBeenCalledTimes(3);
  });

  it('reads the state of a PC that was off, and opens when it is back', async () => {
    status.set({ ...ON, online: false });
    await after(5_000);
    expect(offer).toHaveBeenCalledTimes(1);
    refresh.mockImplementation(() => status.set({ ...ON }));
    arrive!();
    await after(0);
    expect(refresh).toHaveBeenCalledOnce();
    expect(offer).toHaveBeenCalledTimes(2);
  });

  it('hears one connection through the waits, and stops with the screen', async () => {
    await after(25_000);
    expect(watch).toHaveBeenCalledOnce();
    channel.stop('pc');
    expect(arrive).toBeNull();
  });

  it('stops hearing once the access is gone', async () => {
    offer.mockImplementation(() =>
      Promise.reject(
        new HttpErrorResponse({
          status: 409,
          error: { type: 'https://uniover.app/problems/pc-direct-revoked' },
        }),
      ),
    );
    await after(5_000);
    expect(arrive).toBeNull();
  });

  it('asks nothing for a screen of the TV alone', async () => {
    channel.setTvTarget({ tvId: 'tv-1', usable: true, live: true });
    channel.start('tv');
    channel.stop('pc');
    watch.mockClear();
    await after(30_000);
    expect(offer.mock.calls.length).toBeGreaterThan(1);
    expect(watch).not.toHaveBeenCalled();
  });
});
