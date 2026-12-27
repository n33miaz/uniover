import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectScope } from './direct-messages';
import { OPEN_TIMEOUT_MS, LinkCloser, createLink, opened, sendBye, type Link } from './direct-link';

/** Canal de dados falso: grava o que sai e abre ou fecha quando mandado. */
class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';
  readonly sent: string[] = [];
  options: RTCDataChannelInit | undefined;

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = 'closed';
  }

  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}

/** Conexão falsa que cria os dois canais de um link direto e nada mais. */
class FakeConnection extends EventTarget {
  readonly channels = new Map<string, FakeChannel>();

  createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
    const channel = new FakeChannel();
    channel.options = options;
    this.channels.set(label, channel);
    return channel as unknown as RTCDataChannel;
  }

  close(): void {
    // nada para fazer
  }
}

function linkCom(
  requested: ReadonlySet<DirectScope> = new Set(['pc']),
  tvId: string | null = null,
): { link: Link; connection: FakeConnection } {
  const connection = new FakeConnection();
  return {
    link: createLink(connection as unknown as RTCPeerConnection, requested, tvId),
    connection,
  };
}

function canalDe(connection: FakeConnection, label: string): FakeChannel {
  return connection.channels.get(label)!;
}

describe('createLink', () => {
  it('cria o ponteiro sem confirmação e o input com confirmação, e o link vazio', () => {
    const requested = new Set<DirectScope>(['pc', 'screen']);
    const { link, connection } = linkCom(requested, 'tv/1');

    expect(link.sessionId).toBeNull();
    expect(link.agentId).toBeNull();
    expect(link.statusAtAnswer).toBeNull();
    expect(link.authSent).toBe(false);
    expect(link.types).toEqual(new Set<string>());
    expect(link.life).toBe(0);
    expect(link.requested).toBe(requested);
    expect(link.tvId).toBe('tv/1');

    const ponteiro = canalDe(connection, 'pointer');
    const entrada = canalDe(connection, 'input');
    expect(ponteiro).toBe(link.pointer);
    expect(entrada).toBe(link.input);
    expect(ponteiro.options).toEqual({ ordered: false, maxRetransmits: 0 });
    expect(entrada.options).toEqual({ ordered: true });
    expect(ponteiro.readyState).toBe('connecting');
  });

  it('dropped rejeita quando o link é solto', async () => {
    const { link } = linkCom();
    link.drop();
    await expect(link.dropped).rejects.toThrow('link dropped');
  });
});

describe('opened', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolve logo se os dois canais já estão abertos', async () => {
    const { link, connection } = linkCom();
    canalDe(connection, 'pointer').open();
    canalDe(connection, 'input').open();
    await opened(link);
  });

  it('espera o último canal se abrir', async () => {
    const { link, connection } = linkCom();
    const ponteiro = canalDe(connection, 'pointer');
    const entrada = canalDe(connection, 'input');
    let resolvido = false;
    const promessa = opened(link).then(() => (resolvido = true));
    ponteiro.open();
    expect(resolvido).toBe(false);
    entrada.open();
    await promessa;
    expect(resolvido).toBe(true);
  });

  it('rejeita quando nenhum canal abre dentro do prazo', async () => {
    const { link } = linkCom();
    const promessa = opened(link);
    promessa.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);
    await expect(promessa).rejects.toThrow('canais não abriram');
  });

  it('não rejeita se os canais abrem antes do prazo', async () => {
    const { link, connection } = linkCom();
    const promessa = opened(link);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS - 10);
    canalDe(connection, 'pointer').open();
    canalDe(connection, 'input').open();
    await promessa;
    await vi.advanceTimersByTimeAsync(20);
  });
});

describe('sendBye', () => {
  it('não envia nada quando o canal de entrada não está aberto', () => {
    const { link, connection } = linkCom();
    const input = canalDe(connection, 'input');
    expect(sendBye(link, 'encerrado')).toBe(false);
    expect(input.sent).toEqual([]);
  });

  it('envia o motivo no canal de entrada e devolve verdadeiro', () => {
    const { link, connection } = linkCom();
    const input = canalDe(connection, 'input');
    input.open();
    expect(sendBye(link, 'saindo')).toBe(true);
    expect(input.sent).toEqual([JSON.stringify({ k: 'bye', r: 'saindo' })]);
  });

  it('devolve falso se o envio falhar', () => {
    const { link, connection } = linkCom();
    const input = canalDe(connection, 'input');
    input.open();
    input.send = () => {
      throw new Error('canal fechado');
    };
    expect(sendBye(link, 'x')).toBe(false);
    expect(input.sent).toEqual([]);
  });
});

describe('LinkCloser', () => {
  function falsoLink(): Link {
    return {
      input: { close: vi.fn() },
      pointer: { close: vi.fn() },
      connection: { close: vi.fn() },
    } as unknown as Link;
  }

  it('sem bye fecha entrada, ponteiro e conexão de uma vez', () => {
    const closer = new LinkCloser();
    const link = falsoLink();
    closer.close(link, false);
    expect(link.input.close).toHaveBeenCalledTimes(1);
    expect(link.pointer.close).toHaveBeenCalledTimes(1);
    expect(link.connection.close).toHaveBeenCalledTimes(1);
  });

  it('fecha canais já fechados sem estourar', () => {
    const closer = new LinkCloser();
    const link = falsoLink();
    closer.close(link, false);
    closer.close(link, false);
    expect(link.input.close).toHaveBeenCalledTimes(2);
  });
});
