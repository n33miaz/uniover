import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { status } from '../pc-test-kit';
import { PC_RTC_CAPABILITY, PC_RTC_FACTORY, PcDirect, PcDirectSignaling } from './pc-direct';

/**
 * Os construtores de evento do jsdom deste arquivo, guardados ao carregar. Um aviso que ainda estava agendado quando o ambiente
 * é desmontado (o fechamento depois do `bye`, por exemplo) acharia no global um `Event` de outro ambiente, que o `EventTarget`
 * do jsdom recusa.
 */
const JsdomEvent = Event;
const JsdomMessageEvent = MessageEvent;

/** Um canal de dados de mentira: guarda o que se manda e deixa o teste abrir, fechar e responder. */
export class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  readonly sent: Record<string, unknown>[] = [];
  /** O agente de mentira responde cada sinal de vida (com a escala de relógio já firmada). */
  respond = true;
  constructor(
    readonly label: string,
    readonly options: { ordered?: boolean; maxRetransmits?: number },
  ) {
    super();
  }
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (this.label === 'pointer' && this.respond && message['k'] === 'ping') {
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
    }
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new JsdomEvent('close'));
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new JsdomEvent('open'));
  }
  receive(message: unknown): void {
    this.dispatchEvent(new JsdomMessageEvent('message', { data: JSON.stringify(message) }));
  }
  last(kind: string): Record<string, unknown> | undefined {
    return [...this.sent].reverse().find((message) => message['k'] === kind);
  }
}

export class FakeConnection extends EventTarget {
  iceGatheringState: 'new' | 'complete' = 'complete';
  connectionState: 'new' | 'connected' | 'failed' | 'closed' | 'disconnected' = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];
  closed = false;
  createDataChannel(label: string, options: { ordered?: boolean; maxRetransmits?: number }) {
    const channel = new FakeChannel(label, options);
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

/** Os canais criados no teste. O serviço é da raiz e só a tela o para: sem parar aqui, o sinal de vida segue depois do teste. */
const created: PcDirect[] = [];

export function setup(initial: PcStatus | null = status({ capabilities: [PC_RTC_CAPABILITY] })) {
  const current = signal<PcStatus | null>(initial);
  const connections: FakeConnection[] = [];
  const signaling = {
    offer: vi.fn(() => Promise.resolve({ sessionId: 's1', sdp: 'ANSWER', token: 'tok-1' })),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: current.asReadonly() } },
      { provide: PcDirectSignaling, useValue: signaling },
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
  const direct = TestBed.inject(PcDirect);
  created.push(direct);
  return { direct, signaling, connections, current };
}

/** Abre o canal até o fim: oferta, resposta, os dois canais abertos e o `ready` do agente. */
export async function openChannel(
  direct: PcDirect,
  connections: FakeConnection[],
  index = 0,
  ready: Record<string, unknown> = {},
) {
  direct.start();
  await vi.waitFor(() => expect(connections[index]?.channels).toHaveLength(2));
  const connection = connections[index]!;
  await vi.waitFor(() => expect(connection.remoteDescription).not.toBeNull());
  connection.channel('pointer').open();
  connection.channel('input').open();
  await vi.waitFor(() => expect(connection.channel('input').last('auth')).toBeDefined());
  connection.channel('input').receive({ k: 'ready', ...ready });
  await vi.waitFor(() => expect(direct.mode()).toBe('direct'));
  return { connection, pointer: connection.channel('pointer'), input: connection.channel('input') };
}

/** Para os serviços que o teste criou. */
export function stopCreated(): void {
  for (const direct of created.splice(0)) {
    direct.stop('pc');
    direct.stop('tv');
  }
}

export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Só o relógio de parede é de mentira: o resto (promessas, `waitFor`) segue real. */
export function freezeClock(at = 10_000): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
}

export const FAKE_TIMERS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
};

/** Abre o canal com timers falsos: oferta, canais, `ready` (com a vida) e o relógio firmado pelo agente de mentira. */
export async function openWithFakeTimers(
  direct: PcDirect,
  connections: FakeConnection[],
  index = 0,
  life = 600,
) {
  direct.start();
  await vi.advanceTimersByTimeAsync(10);
  const connection = connections[index]!;
  connection.channel('pointer').open();
  connection.channel('input').open();
  await vi.advanceTimersByTimeAsync(10);
  connection.channel('input').receive({ k: 'ready', life });
  await vi.advanceTimersByTimeAsync(10);
  return connection;
}

export function stopAndRestoreClock(): void {
  // Antes de voltar ao relógio real: o que parar agendar com o relógio falso some junto com ele.
  stopCreated();
  vi.useRealTimers();
}
