import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  type DirectAnswer,
  type DirectOfferRequest,
  type DirectScope,
  type DirectTvTarget,
} from './direct-channel';

/** Um canal de dados de mentira: guarda o que se manda e deixa o teste abrir, fechar e responder. */
class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  readonly sent: Record<string, unknown>[] = [];
  constructor(readonly label: string) {
    super();
  }
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (this.label === 'pointer' && message['k'] === 'ping') {
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
    }
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  last(kind: string): Record<string, unknown> | undefined {
    return [...this.sent].reverse().find((message) => message['k'] === kind);
  }
}

class FakeConnection extends EventTarget {
  iceGatheringState: 'new' | 'complete' = 'complete';
  connectionState: 'new' | 'connected' | 'failed' | 'closed' | 'disconnected' = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];
  closed = false;
  createDataChannel(label: string) {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }
  createOffer() {
    return Promise.resolve({
      type: 'offer',
      sdp: 'v=0\r\nm=application\r\na=fingerprint:sha-256 AA',
    });
  }
  setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
    return Promise.resolve();
  }
  setRemoteDescription(description: { type: string; sdp: string }) {
    this.remoteDescription = description;
    return Promise.resolve();
  }
  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }
  channel(label: string): FakeChannel {
    return this.channels.find((c) => c.label === label)!;
  }
}

export const TV_MESSAGES = ['tv.key.v3', 'tv.text.v1'];

export const pcStatus = (overrides: Partial<PcStatus> = {}): PcStatus => ({
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
  ...overrides,
});

export const tvTarget = (overrides: Partial<DirectTvTarget> = {}): DirectTvTarget => ({
  tvId: 'tv-1',
  usable: true,
  live: true,
  ...overrides,
});

export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function setup(initialPc: PcStatus | null = null) {
  const pc = signal<PcStatus | null>(initialPc);
  const connections: FakeConnection[] = [];
  const refresh = vi.fn(() => Promise.resolve(true));
  const signaling = {
    // A API concede o que foi pedido (o que não couber, o teste troca com `mockImplementationOnce`).
    offer: vi.fn((_sdp: string, request: DirectOfferRequest) =>
      Promise.resolve<DirectAnswer>({
        sessionId: `s${connections.length}`,
        sdp: 'ANSWER',
        token: `tok-${connections.length}`,
        scopes: [...request.scopes] as DirectScope[],
      }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: pc.asReadonly(), refresh } },
      { provide: DirectSignaling, useValue: signaling },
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
  return { channel: TestBed.inject(DirectChannel), signaling, connections, pc, refresh };
}

/** Termina de abrir o canal que está negociando: os dois canais de dados abertos e o `ready` do agente (com as mensagens da TV, se quiser). */
export async function finishOpening(
  channel: DirectChannel,
  connections: FakeConnection[],
  index: number,
  ready: Record<string, unknown> = { k: 'ready', life: 600, caps: TV_MESSAGES, sc: ['tv'] },
) {
  await vi.waitFor(() => expect(connections[index]?.remoteDescription).toBeTruthy());
  const connection = connections[index]!;
  connection.channel('pointer').open();
  connection.channel('input').open();
  await vi.waitFor(() => expect(connection.channel('input').last('auth')).toBeDefined());
  connection.channel('input').receive(ready);
  await vi.waitFor(() => expect(channel.mode()).toBe('direct'));
  return { connection, pointer: connection.channel('pointer'), input: connection.channel('input') };
}

export async function openForTv(
  channel: DirectChannel,
  connections: FakeConnection[],
  target: DirectTvTarget = tvTarget(),
) {
  channel.setTvTarget(target);
  channel.start('tv');
  await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
  return finishOpening(channel, connections, 0);
}
