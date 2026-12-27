import { InjectionToken, signal } from '@angular/core';

/**
 * Quanto quem espera a primeira passada do servidor (Hoje, Rotinas, Progresso, Corpo...) espera no máximo **sem notícia da
 * rede**: o prazo corre da hora em que a passada pode começar (banco lido, fila hidratada, com rede) e volta a zero a cada
 * resposta recebida; passado o prazo em silêncio, o que o banco local tem vale, mesmo com a requisição pendurada (portal
 * cativo, TCP sem resposta). Enquanto o aparelho grava o que chegou (a escrita local) o prazo de silêncio não corre: uma
 * gravação lenta não é silêncio da rede (o que a limita é `FIRST_PULL_WRITE_STALL_MS`). Não há teto no tempo total: uma
 * passada lenta mas viva nunca é cortada. É o único lugar deste número.
 */
export const FIRST_PULL_WAIT_MS = new InjectionToken<number>('FIRST_PULL_WAIT_MS', {
  providedIn: 'root',
  factory: () => 8_000,
});

/**
 * Quanto a gravação local pode ficar **sem andar** antes de a espera acabar: o prazo de silêncio não corre enquanto o
 * aparelho grava o que chegou, mas um banco pendurado numa gravação não pode deixar o esqueleto para sempre. Conta da
 * última prova de vida (página gravada, cursor guardado), então uma passada lenta que segue gravando nunca o atinge.
 */
export const FIRST_PULL_WRITE_STALL_MS = new InjectionToken<number>('FIRST_PULL_WRITE_STALL_MS', {
  providedIn: 'root',
  factory: () => 45_000,
});

/**
 * Teto de segurança, contado da criação do puxador: vale quando a passada nem chega a poder começar (o banco ou a fila
 * pendurados na hidratação). É maior que `FIRST_PULL_WAIT_MS` de propósito: uma hidratação lenta não gasta o prazo da
 * passada, mas também não deixa o esqueleto durar para sempre.
 */
export const FIRST_PULL_BOOT_MAX_MS = new InjectionToken<number>('FIRST_PULL_BOOT_MAX_MS', {
  providedIn: 'root',
  factory: () => 30_000,
});

/**
 * A espera pela primeira passada do puxador: se ela já decidiu, se o prazo acabou e o único temporizador em curso.
 * O teto de partida corre desde a criação.
 */
export class FirstPullWait {
  private readonly _settled = signal(false);
  private readonly _expired = signal(false);
  /** A primeira passada já decidiu o que podia. */
  readonly settled = this._settled.asReadonly();
  /** O prazo da espera acabou sem a primeira passada decidir. */
  readonly expired = this._expired.asReadonly();

  private timer: ReturnType<typeof setTimeout> | null = null;
  private armed = false;

  constructor(
    private readonly waitMs: number,
    private readonly stallMs: number,
    bootMaxMs: number,
  ) {
    this.timer = setTimeout(() => this._expired.set(true), bootMaxMs);
  }

  clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A primeira passada decidiu: nenhum prazo da espera é mais necessário. */
  settle(): void {
    this._settled.set(true);
    this.clearTimer();
  }

  /**
   * Troca o teto de partida pelo prazo da passada, uma vez, quando ela pode de fato começar (rede, banco e fila prontos): o
   * prazo de silêncio (`FIRST_PULL_WAIT_MS`, renovado a cada prova de vida). Não há teto no tempo total.
   */
  armDeadline(): void {
    if (this.armed || this._settled()) return;
    this.armed = true;
    this.clearTimer();
    this.timer = setTimeout(() => this.expire(), this.waitMs);
  }

  /**
   * Vai esperar a rede (um pedido ao servidor): o prazo de silêncio começa de novo. Não faz nada antes de a passada poder
   * começar nem depois de ela decidir ou de o prazo acabar.
   */
  awaitNetwork(): void {
    if (!this.armed || this._settled() || this._expired()) return;
    this.clearTimer();
    this.timer = setTimeout(() => this.expire(), this.waitMs);
  }

  /**
   * A rede respondeu e o resto é trabalho do aparelho (gravar a página no banco): o prazo de silêncio da rede para, e a
   * gravação ganha o seu, bem mais largo (`FIRST_PULL_WRITE_STALL_MS`), que volta a zero a cada passo que andou. Uma
   * gravação lenta (o catálogo, num aparelho lento) não é rede muda e nunca é cortada enquanto avança; só um banco parado.
   */
  workLocally(): void {
    if (!this.armed || this._settled() || this._expired()) return;
    this.clearTimer();
    this.timer = setTimeout(() => this.expire(), this.stallMs);
  }

  private expire(): void {
    this._expired.set(true);
    this.clearTimer();
  }
}
