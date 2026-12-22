import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import { SessionState } from '../session/session-state';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  type DirectAnswer,
} from './direct-channel';
import { PcChoice } from './pc-choice';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };

class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  readonly sent: Record<string, unknown>[] = [];
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (message['k'] === 'ping') {
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
    }
  }
  close(): void {
    this.readyState = 'closed';
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: unknown = null;
  remoteDescription: unknown = null;
  readonly channels: Record<string, FakeChannel> = {};
  createDataChannel(label: string) {
    return (this.channels[label] = new FakeChannel());
  }
  createOffer = () => Promise.resolve({ type: 'offer', sdp: 'OFFER' });
  setLocalDescription(description: unknown) {
    this.localDescription = description;
    return Promise.resolve();
  }
  setRemoteDescription(description: unknown) {
    this.remoteDescription = description;
    return Promise.resolve();
  }
  close(): void {
    this.connectionState = 'closed';
  }
}

const statusOf = (pc: { id: string; name: string }): PcStatus => ({
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
  agentId: pc.id,
  name: pc.name,
});

function setup() {
  const status = signal<PcStatus | null>(statusOf(DESK));
  const refresh = vi.fn(() => Promise.resolve(true));
  const connections: FakeConnection[] = [];
  let answering = DESK.id;
  const signaling = {
    offer: vi.fn(() =>
      Promise.resolve<DirectAnswer>({
        sessionId: `s${connections.length}`,
        sdp: 'ANSWER',
        token: 'token',
        scopes: ['pc'],
        agentId: answering,
      }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: status.asReadonly(), refresh } },
      { provide: DirectSignaling, useValue: signaling },
      {
        provide: SessionState,
        useValue: { accountId: signal('a').asReadonly(), expiresAt: signal(null).asReadonly() },
      },
      {
        provide: PC_RTC_FACTORY,
        useValue: () => {
          const connection = new FakeConnection();
          connections.push(connection);
          return connection as unknown as RTCPeerConnection;
        },
      },
    ],
  });
  const channel = TestBed.inject(DirectChannel);
  const finish = async (index: number) => {
    await vi.waitFor(() => expect(connections[index]?.remoteDescription).toBeTruthy());
    const { pointer, input } = connections[index]!.channels;
    pointer!.open();
    input!.open();
    await vi.waitFor(() => expect(input!.sent.some((m) => m['k'] === 'auth')).toBe(true));
    input!.receive({ k: 'ready', life: 600, caps: [], sc: ['pc'] });
    await vi.waitFor(() => expect(channel.mode()).toBe('direct'));
    return input!;
  };
  return {
    channel,
    choice: TestBed.inject(PcChoice),
    signaling,
    connections,
    status,
    refresh,
    finish,
    answerAs: (pc: { id: string }) => (answering = pc.id),
  };
}

describe('DirectChannel and the chosen PC', () => {
  afterEach(() => {
    TestBed.inject(DirectChannel).stop();
    localStorage.clear();
  });

  it('closes the channel of the previous PC before the id changes, and opens on the new one', async () => {
    const { channel, choice, signaling, status, finish, answerAs } = setup();
    channel.start();
    const input = await finish(0);
    const closedWhile: (string | null)[] = [];
    signaling.close.mockImplementation(() => {
      closedWhile.push(choice.id());
      return Promise.resolve();
    });

    choice.choose(NOTEBOOK);
    status.set(null);
    expect(channel.mode()).toBe('cloud');
    expect(closedWhile).toEqual([null]);
    expect(input.sent.at(-1)).toEqual({ k: 'bye', r: 'rescope' });
    TestBed.tick();
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    answerAs(NOTEBOOK);
    status.set(statusOf(NOTEBOOK));
    TestBed.tick();
    await finish(1);
    expect(channel.canUse()).toBe(true);
  });

  it('holds the change until the close of the previous channel was answered', async () => {
    const { channel, choice, signaling, finish } = setup();
    channel.start();
    await finish(0);
    let answered: () => void = () => undefined;
    signaling.close.mockReturnValue(new Promise<void>((resolve) => (answered = resolve)));
    choice.choose(NOTEBOOK);
    let left = false;
    const leaving = choice.leaving!.then(() => (left = true));
    await Promise.resolve();
    expect(left).toBe(false);
    answered();
    await leaving;
    expect(left).toBe(true);
  });

  it('choosing the PC already in use keeps its channel open', async () => {
    const { channel, choice, signaling, finish } = setup();
    channel.start();
    await finish(0);
    choice.choose(DESK, { samePc: true });
    TestBed.tick();
    expect(channel.canUse()).toBe(true);
    expect(signaling.close).not.toHaveBeenCalled();
  });

  it('never uses a channel that another PC answered', async () => {
    const { channel, choice, signaling, connections } = setup();
    choice.choose(NOTEBOOK);
    channel.start();
    await vi.waitFor(() => expect(signaling.close).toHaveBeenCalledWith('s1', false));
    expect(connections[0]!.remoteDescription).toBeNull();
    expect(channel.canUse()).toBe(false);
    TestBed.tick();
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('asks for the state again when the chosen PC is not found, and not when nothing is chosen', async () => {
    const { channel, choice, signaling, refresh } = setup();
    signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 404 }));
    channel.start();
    await vi.waitFor(() => expect(channel.pcOpenFailure()).not.toBeNull());
    expect(refresh).not.toHaveBeenCalled();
    channel.stop();
    choice.choose(NOTEBOOK);
    channel.start();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });
});
