import { signal } from '@angular/core';
import {
  PERMISSION_NEEDED_CODE,
  TEXT_KEY_UNSUPPORTED_CODE,
  TEXT_UNCONFIRMED_CODE,
  TV_UNSUPPORTED_CODE,
  TvFailure,
  TvFailureKind,
} from './tv-errors';

/** Falhas depois das quais não se sabe se o texto chegou à TV. As outras são recusa: a TV ficou como estava. */
const UNCERTAIN: ReadonlySet<TvFailureKind> = new Set([
  'network',
  'timeout',
  'command-failed',
  'unknown',
]);

/** Insistir é inútil: só outro texto (ou outra conta) muda a resposta. */
const REFUSED: ReadonlySet<string> = new Set([
  'forbidden',
  'session',
  'unsupported',
  'invalid',
  TEXT_KEY_UNSUPPORTED_CODE,
  TV_UNSUPPORTED_CODE,
]);
/** Falta alguém agir fora daqui (aceitar na TV, escolher o PC): só tenta de novo quando a conexão volta. */
const WAITS_FOR_PERSON: ReadonlySet<string> = new Set([
  'not-configured',
  'adb-permission',
  'adb-device-changed',
  PERMISSION_NEEDED_CODE,
]);

function isOneOf(failure: TvFailure, set: ReadonlySet<string>): boolean {
  return set.has(failure.kind) || (failure.code !== undefined && set.has(failure.code));
}

/** Tira do fim de `text` ao menos `count` caracteres Unicode, sem partir um emoji nem uma letra acentuada. */
function dropEnd(text: string, count: number): string {
  const parts = Array.from(new Intl.Segmenter().segment(text), (part) => part.segment);
  for (let left = count; left > 0 && parts.length > 0;) left -= [...parts.pop()!].length;
  return parts.join('');
}

/** Quebras de linha e tabulações viram espaço; os outros caracteres de controle saem. */
function clean(text: string): string {
  return (
    text
      .replace(/\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  );
}

/**
 * O que o campo pode ter, a partir do que ele tem agora e de onde está o cursor. O que acabou de entrar termina no
 * cursor, então é dali para trás que sai o que passa de `max` caracteres Unicode: o texto que já estava depois fica.
 */
export function fitText(
  value: string,
  caret: number,
  max: number,
): { readonly text: string; readonly caret: number } {
  let head = clean(value.slice(0, caret));
  let tail = clean(value.slice(caret));
  const over = () => [...head].length + [...tail].length - max;
  if (over() > 0) head = dropEnd(head, over());
  if (over() > 0) tail = dropEnd(tail, over());
  return { text: head + tail, caret: head.length };
}

/**
 * `sent` e `unconfirmed` só valem enquanto o campo é igual ao que a TV recebeu; ao digitar de novo volta a `idle`.
 * `unconfirmed`: o texto foi e a TV não confirmou, o que não é falha.
 */
export type LiveTextStatus = 'idle' | 'sending' | 'sent' | 'unconfirmed' | 'error';

/**
 * A parte que fala com a TV, isolada atrás desta interface: o que muda quando a forma de enviar o texto muda (texto
 * completo, só o acréscimo, apagar). O resto (ritmo, uma requisição por vez, coalescência) não depende dela.
 */
export interface LiveTextSender {
  /** Manda o texto; devolve a falha ou `null` se a TV confirmou. Nunca deve lançar. */
  send(text: string): Promise<TvFailure | null>;
  /**
   * Texto que pode ir para a TV: de 0 a 200 caracteres, sem caractere de controle. O **vazio é válido** (apaga o
   * que o agente digitou na TV); só o que passa do limite ou tem caractere de controle nunca é enviado.
   */
  isValid(text: string): boolean;
  /** Há por onde mandar agora; sem isso nada sai, e o texto espera o {@link LiveTextSync.resume}. */
  ready(): boolean;
}

export interface LiveTextOptions {
  /**
   * Cauda: o intervalo mínimo entre o **início** de dois envios. A primeira mudança depois de uma pausa vai na hora
   * (sem esperar); o que se digita durante a cauda se junta num envio só, que sai quando ela termina.
   */
  readonly tailMs: number;
  /**
   * Freio do ritmo: no máximo `maxRequests` envios em qualquer janela deslizante de `windowMs`. Existe porque o
   * servidor aceita 300 comandos por minuto por pessoa (teclas, aquecer e abrir app contam no mesmo balde) e quem
   * digita rápido, com a TV respondendo rápido, passaria disso só com a cauda.
   */
  readonly maxRequests: number;
  readonly windowMs: number;
  /** As esperas entre as tentativas depois de falhas seguidas; a última vale daí em diante. */
  readonly retryMs: readonly number[];
  readonly sender: LiveTextSender;
}

/**
 * Espelha o campo do celular no campo da TV enquanto se digita. Cada envio leva o **texto completo** (a TV passa a
 * ter exatamente aquele texto, nunca se acrescenta). Regras:
 * - **primeira mudança vai na hora** (borda de subida); as seguintes, enquanto a cauda (`tailMs`) não terminou ou um
 *   envio está em voo, se juntam e só o texto mais recente vai depois (coalescência);
 * - **uma** requisição em voo por vez; o intervalo entre dois envios nunca é menor que a cauda, e nunca passa de
 *   `maxRequests` por `windowMs`;
 * - o que a TV já recebeu não é reenviado (depois de uma falha incerta, não se sabe o que ela recebeu);
 * - falha não apaga nada: o texto mais recente vai de novo sozinho, com espera crescente (`retryMs`) ou assim que a
 *   conexão volta (`resume`), até o `stop`. Uma recusa que não muda sozinha (sem permissão, TV sem a função) não
 *   insiste. Se o servidor pediu espera por excesso de comandos, qualquer envio, inclusive o imediato, aguarda o prazo;
 * - texto que a TV não confirmou conta como entregue: não é falha e não se repete;
 * - **texto vazio é válido**: apagar o campo até esvaziar manda o vazio, e o agente apaga tudo o que digitou. Só o que
 *   passa do limite ou tem caractere de controle nunca é enviado.
 * O campo do celular não é limpo por aqui: ele é o espelho do da TV.
 */
export class LiveTextSync {
  readonly status = signal<LiveTextStatus>('idle');
  readonly failure = signal<TvFailure | null>(null);

  private latest = '';
  /**
   * O que a TV tem (o último envio confirmado). Começa vazio: abrir e fechar o painel sem digitar nada não manda
   * nada, e apagar de volta ao vazio só manda se a TV tinha algo. `null` depois de uma falha incerta: não se sabe o
   * que a TV tem, então o próximo texto sempre vai, o vazio inclusive.
   */
  private lastSent: string | null = '';
  private inFlight = false;
  private queued = false;
  /** O que ficou na fila veio de um `flush` (Enter, "Limpar"): quando o envio em voo voltar, sai sem esperar a cauda. */
  private queuedUrgent = false;
  private blockedUntil = 0;
  private lastStart = Number.NEGATIVE_INFINITY;
  /** Início dos envios dentro da janela do freio, do mais antigo para o mais novo. */
  private starts: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Falhas seguidas, para a espera crescer. */
  private failures = 0;
  private stopped = false;

  constructor(private readonly options: LiveTextOptions) {}

  /** O campo mudou: envia na hora se der (primeira mudança) ou agenda o texto atual para o fim da cauda. */
  change(text: string): void {
    if (text === this.latest) return;
    this.latest = text;
    if (this.status() === 'sent' || this.status() === 'unconfirmed') this.status.set('idle');
    if (!this.options.sender.isValid(text)) {
      // Não vai para a TV: o que estava agendado ou na fila perdeu o sentido.
      this.queued = false;
      this.queuedUrgent = false;
      this.cancelTimer();
      return;
    }
    this.schedule(false);
  }

  /**
   * Há texto que a TV ainda não tem: um envio em voo, um texto na fila ou esperando a cauda, ou um envio que falhou. O texto
   * que a TV já confirmou não conta, nem o que nunca seria enviado (passou do limite).
   */
  hasPending(): boolean {
    if (this.inFlight || this.queued || this.timer !== undefined) return true;
    return this.options.sender.isValid(this.latest) && this.latest !== this.lastSent;
  }

  /**
   * Envia já o que estiver pendente (Enter, "Limpar" ou ao sair da aba), sem esperar a cauda. Respeita a
   * uma-em-voo, o freio de ritmo e a espera pedida pelo servidor.
   */
  flush(): void {
    this.cancelTimer();
    this.schedule(true);
  }

  /** Voltou a haver caminho até a TV: o que falta vai já, a não ser depois de uma recusa que não muda sozinha. */
  resume(): void {
    const failure = this.failure();
    if (failure && isOneOf(failure, REFUSED)) return;
    this.failures = 0;
    this.schedule(true);
  }

  /** O campo saiu da tela: manda o que falta uma última vez e para de insistir. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const failure = this.failure();
    if (!failure || !isOneOf(failure, REFUSED)) this.flush();
  }

  private schedule(urgent: boolean): void {
    if (!this.options.sender.isValid(this.latest)) return;
    if (this.inFlight) {
      // O fim do envio em voo reavalia: o mais recente vai então. Não se compara com `lastSent` aqui, porque a TV
      // ainda não confirmou o texto em voo (o vazio digitado logo depois de "abc" não é "o que a TV já tem").
      this.queued = true;
      this.queuedUrgent ||= urgent;
      return;
    }
    if (this.latest === this.lastSent) {
      // Voltou ao que a TV já tem: a falha do texto do meio não interessa mais.
      if (this.failure()) this.succeed('idle');
      return;
    }
    if (!this.options.sender.ready()) return;
    const wait = this.waitMs(urgent);
    if (wait <= 0) {
      this.cancelTimer();
      void this.dispatch();
      return;
    }
    // Um só relógio armado: mudanças novas não o adiam (senão digitar sem parar nunca enviaria).
    if (this.timer === undefined) this.arm(wait);
  }

  /** Quanto falta para poder iniciar um envio: o maior entre a espera do servidor, o freio de ritmo e a cauda. */
  private waitMs(urgent: boolean): number {
    const now = Date.now();
    const tail = urgent ? 0 : this.lastStart + this.options.tailMs - now;
    return Math.max(this.blockedUntil - now, this.budgetWait(now), tail);
  }

  /** Quanto falta para caber mais um envio na janela deslizante do freio. */
  private budgetWait(now: number): number {
    const { maxRequests, windowMs } = this.options;
    this.starts = this.starts.filter((at) => at > now - windowMs);
    if (this.starts.length < maxRequests) return 0;
    return this.starts[this.starts.length - maxRequests] + windowMs - now;
  }

  private arm(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.schedule(false);
    }, ms);
  }

  private cancelTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private succeed(status: LiveTextStatus): void {
    clearTimeout(this.retryTimer);
    this.failures = 0;
    this.failure.set(null);
    this.status.set(status);
  }

  private armRetry(failure: TvFailure): void {
    if (this.stopped || isOneOf(failure, REFUSED) || isOneOf(failure, WAITS_FOR_PERSON)) return;
    const { retryMs } = this.options;
    const wait = retryMs[Math.min(this.failures, retryMs.length) - 1];
    this.retryTimer = setTimeout(() => this.schedule(true), wait);
  }

  private async dispatch(): Promise<void> {
    clearTimeout(this.retryTimer);
    const text = this.latest;
    const now = Date.now();
    this.lastStart = now;
    this.starts.push(now);
    this.inFlight = true;
    this.status.set('sending');
    let failure: TvFailure | null;
    try {
      failure = await this.options.sender.send(text);
    } catch {
      failure = { kind: 'unknown', message: '', retryAfterSeconds: null, help: 'unknown' };
    }
    this.inFlight = false;
    if (failure === null || failure.code === TEXT_UNCONFIRMED_CODE) {
      this.lastSent = text;
      // Se o campo mudou durante o envio, o que estiver na fila (ou agendado) volta a marcar `sending` sozinho; se ele
      // virou algo que não se envia (passou do limite), nada mais sairá e o estado não pode ficar preso em "enviando".
      const delivered = failure === null ? 'sent' : 'unconfirmed';
      this.succeed(this.latest === text ? delivered : 'idle');
    } else {
      if (UNCERTAIN.has(failure.kind)) this.lastSent = null;
      this.failures++;
      this.failure.set(failure);
      this.status.set('error');
      if (failure.retryAfterSeconds !== null) {
        this.blockedUntil = Date.now() + failure.retryAfterSeconds * 1000;
      }
    }
    if (this.queued) {
      const urgent = this.queuedUrgent;
      this.queued = false;
      this.queuedUrgent = false;
      this.schedule(urgent);
    } else if (failure !== null && this.status() === 'error') this.armRetry(failure);
  }
}
