import type { PcStatus } from '../modules/pc-availability';
import type { DirectScope } from './direct-messages';

/** Prazo para os dois canais abrirem e o agente aceitar o token (o agente fecha em 15 s). */
export const OPEN_TIMEOUT_MS = 12_000;
/**
 * Quanto o par fica aberto depois do `bye` (o aviso do motivo ao agente): fechar a conexão na mesma hora costuma levar a
 * mensagem junto, e o agente ficaria sem saber por que o canal caiu. Longer than a slow round trip.
 */
export const BYE_FLUSH_MS = 1_000;

export interface Link {
  readonly connection: RTCPeerConnection;
  readonly pointer: RTCDataChannel;
  readonly input: RTCDataChannel;
  sessionId: string | null;
  /** O que este canal pediu na oferta: quem passa a querer algo que ele não pediu o refaz (o que a API recusou não se repete). */
  readonly requested: ReadonlySet<DirectScope>;
  /** A TV que este canal pediu (`null`: a única que a conta vê). Trocar de TV refaz o canal: o agente é o da TV. */
  readonly tvId: string | null;
  /** O PC da pessoa em que o canal abriu, como a oferta respondeu (`null`: só a TV, ou uma API de antes). */
  agentId: string | null;
  /** O estado do PC que a tela tinha quando a oferta respondeu: é mais velho que ela, então não diz que o PC mudou. */
  statusAtAnswer: PcStatus | null;
  /** O `auth` já saiu no canal de entrada: o agente tem um canal a que o `bye` se refere (e nunca o recebe como primeira mensagem). */
  authSent: boolean;
  /** The v2 messages the agent listed in the `ready` of this channel, and the life it gave (seconds). */
  types: ReadonlySet<string>;
  life: number;
  /** Rejects when this side lets the link go, so the opening does not wait for its deadlines. */
  readonly dropped: Promise<never>;
  readonly drop: () => void;
}

/** A new link over `connection`, with its two data channels: the pointer one (lossy) and the input one (ordered). */
export function createLink(
  connection: RTCPeerConnection,
  requested: ReadonlySet<DirectScope>,
  tvId: string | null,
): Link {
  const pointer = connection.createDataChannel('pointer', {
    ordered: false,
    maxRetransmits: 0,
  });
  const input = connection.createDataChannel('input', { ordered: true });
  let drop: () => void = () => undefined;
  const dropped = new Promise<never>((_, reject) => {
    drop = () => reject(new Error('link dropped'));
  });
  dropped.catch(() => undefined);
  return {
    connection,
    pointer,
    input,
    sessionId: null,
    requested,
    tvId,
    agentId: null,
    statusAtAnswer: null,
    authSent: false,
    types: new Set(),
    life: 0,
    dropped,
    drop,
  };
}

/** Resolves once both data channels of the link are open. */
export function opened(link: Link): Promise<void> {
  const channels = [link.pointer, link.input];
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('canais não abriram')), OPEN_TIMEOUT_MS);
    const check = () => {
      if (channels.every((channel) => channel.readyState === 'open')) {
        clearTimeout(timer);
        resolve();
      }
    };
    for (const channel of channels) channel.addEventListener('open', check);
    check();
  });
}

/**
 * Diz ao agente por que este lado fecha o canal (`{"k":"bye","r":motivo}`), só com o canal de entrada aberto. Melhor esforço:
 * ao sair da página pode não chegar. Um agente anterior conta a mensagem como uma recusa qualquer e segue (o canal fecha
 * logo depois), então não depende de capacidade. Leva só o motivo, nunca dado da pessoa nem tecla.
 */
export function sendBye(link: Link, reason: string): boolean {
  if (link.input.readyState !== 'open') return false;
  try {
    link.input.send(JSON.stringify({ k: 'bye', r: reason }));
    return true;
  } catch {
    return false;
  }
}

/** Closes the peers of links being let go, waiting for the `bye` of those that sent one. */
export class LinkCloser {
  /** Fechamentos que esperam o `bye` sair (ver {@link BYE_FLUSH_MS}): a destruição do serviço os executa na hora. */
  private readonly delayedCloses = new Map<ReturnType<typeof setTimeout>, () => void>();

  close(link: Link, said: boolean): void {
    // Com o `bye` enviado, o canal do ponteiro e a conexão esperam um instante (o `bye` vai no canal de entrada, que fecha já: o
    // agente leria o fim do ponteiro antes dele e daria o canal por caído); sem ele, tudo fecha na hora.
    const closeRest = () => {
      try {
        link.pointer.close();
        link.connection.close();
      } catch {
        // já estava fechado
      }
    };
    try {
      link.input.close();
    } catch {
      // já estava fechado
    }
    if (said) {
      const timer = setTimeout(() => {
        this.delayedCloses.delete(timer);
        closeRest();
      }, BYE_FLUSH_MS);
      this.delayedCloses.set(timer, closeRest);
    } else closeRest();
  }

  /** Runs now every close still waiting. */
  flush(): void {
    for (const [timer, close] of this.delayedCloses) {
      clearTimeout(timer);
      close();
    }
    this.delayedCloses.clear();
  }
}
