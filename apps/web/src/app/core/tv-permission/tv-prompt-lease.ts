import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, Injector, Signal, inject, signal } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { APP_CONFIG } from '../config/app-config';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/** Duração que vale até a API dizer a dela: o agente aceita o que vier, e a renovação sai a cada terço disso. */
export const LEASE_DEFAULT_SECONDS = 15;
/** Nunca renova mais rápido que isto, qualquer que seja a duração que a API disse. */
const LEASE_MIN_TURN_MS = 1000;
/** Quanto se espera cada resposta da API: quem abre um aval nunca fica preso a um servidor mudo. */
export const LEASE_ANSWER_MS = 6000;
/** A primeira chamada sem resposta sai mais uma vez depois disto (o computador da TV pode estar voltando). */
export const LEASE_RETRY_MS = 1000;

/**
 * Um aval aberto: enquanto está de pé, o computador da TV pode deixar a TV mostrar um pedido (permissão ou pareamento).
 * `lost` vira `true` quando o aval acabou sem a pessoa pedir (a tela foi para o fundo ou a página fechou): quem espera
 * deve largar a espera e mostrar de novo o botão de tentar. `release` encerra o aval e é seguro chamar mais de uma vez.
 */
export interface PromptLeaseHandle {
  readonly lost: Signal<boolean>;
  /**
   * Se o aval chegou a valer. `hold` responde já na primeira falha, e a segunda tentativa segue aqui: `false` quando nem ela
   * teve resposta. Sem aval a TV não mostra nada.
   */
  readonly ready?: Promise<boolean>;
  release(): void;
}

interface LeaseAnswer {
  readonly supported: boolean;
  readonly seconds: number;
}

/**
 * O aval do celular ("a pessoa está olhando a tela que avisa o que vai aparecer na TV"). Toda chamada que pode fazer a TV
 * mostrar um pedido abre um aval antes (`hold`), a partir de uma tela que já diz o que vai aparecer. Ele é renovado a cada
 * terço da duração enquanto a tela está visível e termina ao soltar, ao ir para o fundo e ao fechar a página (esta última
 * com um pedido que sobrevive ao fechamento). Uma renovação que falha é repetida na vez seguinte: o computador da TV
 * expira o aval sozinho.
 *
 * Computador antigo (`supported: false`) ou API antiga (404) não bloqueiam nada: o pedido segue como antes, sem renovar.
 * Nenhum temporizador fica de pé depois de soltar.
 */
@Injectable({ providedIn: 'root' })
export class TvPromptLease {
  private readonly injector = inject(Injector);
  private readonly doc = inject(DOCUMENT);

  /** Abre um aval para a TV (`undefined`: a única da conta) e responde depois da primeira resposta da API ou da falha dela (veja `ready`). */
  async hold(tvId: string | undefined, onLost?: () => void): Promise<PromptLeaseHandle> {
    const lease = new Lease(this.injector.get(HttpClient), this.doc, tvId, onLost);
    await lease.open();
    return lease;
  }
}

class Lease implements PromptLeaseHandle {
  private readonly id = crypto.randomUUID();
  private readonly _lost = signal(false);
  readonly lost = this._lost.asReadonly();
  private held = true;
  ready: Promise<boolean> = Promise.resolve(false);
  private supported = true;
  private seconds = LEASE_DEFAULT_SECONDS;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopWaiting: () => void = () => undefined;
  private sentOpen = false;
  private ended = false;
  private readonly view: Window | null;
  private readonly onVisibility = () => {
    if (this.doc.visibilityState === 'hidden') this.lose();
  };
  private readonly onPageHide = () => this.lose();

  constructor(
    private readonly http: HttpClient,
    private readonly doc: Document,
    private readonly tvId: string | undefined,
    private readonly onLost?: () => void,
  ) {
    this.view = doc.defaultView;
  }

  async open(): Promise<void> {
    if (this.doc.visibilityState === 'hidden') {
      this.lose();
      return;
    }
    this.doc.addEventListener('visibilitychange', this.onVisibility);
    this.view?.addEventListener('pagehide', this.onPageHide);
    this.sentOpen = true;
    const answer = await this.send(true, false);
    if (answer) this.apply(answer);
    // Soltou ou foi para o fundo enquanto a primeira resposta vinha: o encerramento sai agora.
    if (!this.held) this.end(false);
    else if (answer) {
      this.ready = Promise.resolve(true);
      this.schedule();
    } else this.ready = this.openAgain();
  }

  private async openAgain(): Promise<boolean> {
    await new Promise<void>((resolve) => {
      this.timer = setTimeout(resolve, LEASE_RETRY_MS);
      this.stopWaiting = resolve;
    });
    if (!this.held) return false;
    const answer = await this.send(true, false);
    if (!this.held) return false;
    if (answer) this.apply(answer);
    this.schedule();
    return answer !== null;
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.cleanup();
    this.end(false);
  }

  private lose(): void {
    if (!this.held) return;
    this.held = false;
    this.cleanup();
    this._lost.set(true);
    // A página pode estar fechando: o encerramento sai por um pedido que sobrevive a ela.
    this.end(true);
    this.onLost?.();
  }

  /** O encerramento sai uma vez só, e só se o aval chegou a abrir e o computador o entende. */
  private end(keepalive: boolean): void {
    if (this.ended || !this.sentOpen || !this.supported) return;
    this.ended = true;
    void this.send(false, keepalive);
  }

  private cleanup(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopWaiting();
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.view?.removeEventListener('pagehide', this.onPageHide);
  }

  private apply(answer: LeaseAnswer): void {
    this.supported = answer.supported;
    if (answer.seconds > 0) this.seconds = answer.seconds;
  }

  private schedule(): void {
    if (!this.held || !this.supported) return;
    const turn = Math.max(LEASE_MIN_TURN_MS, (this.seconds * 1000) / 3);
    this.timer = setTimeout(() => void this.renew(), turn);
  }

  private async renew(): Promise<void> {
    this.timer = undefined;
    if (!this.held) return;
    if (this.doc.visibilityState === 'hidden') {
      this.lose();
      return;
    }
    const answer = await this.send(true, false);
    if (!this.held) return;
    if (answer) this.apply(answer);
    this.schedule();
  }

  /** `null` quando ninguém respondeu (rede, servidor, computador fora do ar): o aval expira sozinho no computador. */
  private async send(active: boolean, keepalive: boolean): Promise<LeaseAnswer | null> {
    try {
      const dto = await firstValueFrom(
        this.http
          .post<unknown>(
            `${BASE}/permission/lease`,
            { leaseId: this.id, active },
            {
              ...(this.tvId ? { params: { tvId: this.tvId } } : {}),
              ...(keepalive ? { keepalive: true } : {}),
            },
          )
          .pipe(timeout(LEASE_ANSWER_MS)),
      );
      const body = (dto ?? {}) as { supported?: unknown; seconds?: unknown };
      return {
        supported: body.supported !== false,
        seconds: typeof body.seconds === 'number' ? body.seconds : 0,
      };
    } catch (error) {
      // API antiga (sem a rota): o pedido segue como sempre, sem renovar.
      if (error instanceof HttpErrorResponse && error.status === 404) {
        return { supported: false, seconds: 0 };
      }
      // A API respondeu e recusou o aval (conta, ritmo): é o pedido que conta o motivo à pessoa.
      if (error instanceof HttpErrorResponse && error.status >= 400 && error.status < 500) {
        return { supported: true, seconds: 0 };
      }
      return null;
    }
  }
}
