import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { RENEW_MS } from '../data/screen-connection-state';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

class FakeChannel extends EventTarget {
  readonly send = vi.fn();
  readonly close = vi.fn();
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  readonly close = vi.fn();
  readonly channel = new FakeChannel();
  readonly createDataChannel = () => this.channel;
  localDescription: RTCSessionDescriptionInit | null = null;

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'OFFER' };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }

  readonly setRemoteDescription = async () => undefined;
}

describe('screen page regressions', () => {
  afterEach(() => vi.useRealTimers());

  it('issue #718: reports why the 75 s renewal could not open the screen again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const allowed = signal(true);
    const connection = new FakeConnection();
    const telemetry = { record: vi.fn() };
    const signaling = {
      offer: vi.fn(async () => ({
        sessionId: 'screen-session',
        sdp: 'ANSWER',
        token: 'test-token',
        scopes: ['screen'],
      })),
      close: vi.fn(async () => undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ClientTelemetry, useValue: telemetry },
        {
          provide: DirectChannel,
          useValue: {
            pcSessionId: signal('pc-session'),
            pcOfferRefusal: signal(null),
            renewing: signal(false),
          },
        },
        { provide: PcStore, useValue: createFakePcStore() },
        { provide: DirectSignaling, useValue: signaling },
        { provide: PC_RTC_FACTORY, useValue: () => connection },
        { provide: AccountScope, useValue: { id: signal('account-1') } },
        {
          provide: PcScreenAccess,
          useValue: {
            allowed,
            accountCanView: signal(true),
            touch: signal(false),
            blocks: signal(false),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ScreenPage);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('button.ask')!.click();
    await vi.advanceTimersByTimeAsync(0);
    const receive = (message: unknown) =>
      connection.channel.dispatchEvent(
        new MessageEvent('message', { data: JSON.stringify(message) }),
      );
    receive({
      k: 's.mon',
      monitors: [{ id: 1, width: 800, height: 600, primary: true }],
      layout: 1,
    });
    // The PC keeps answering, so neither the start-up nor the frame deadline fires first.
    for (let second = 1; second < RENEW_MS / 1_000; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      receive({ k: 's.same', crc: 1 });
    }
    expect(telemetry.record).not.toHaveBeenCalled();

    // Access ends right before the renewal, before the page reacts to it.
    allowed.set(false);
    await vi.advanceTimersByTimeAsync(1_000);
    fixture.detectChanges();

    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(telemetry.record).toHaveBeenCalledTimes(1);
    expect(telemetry.record).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'screen.access-lost' }),
    );
  });
});
