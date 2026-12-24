import { HttpErrorResponse } from '@angular/common/http';
import { inject, signal } from '@angular/core';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TV_CONFIG } from './tv-config';
import type { TvKey } from './tv-types';

export interface TvNotice {
  readonly kind: 'error' | 'info';
  readonly text: string;
}

/** Teclas descartadas por chegarem velhas ao PC: tantas, dentro desta janela, viram um aviso. */
const EXPIRED_KEYS_TO_WARN = 3;
const EXPIRED_KEYS_WINDOW_MS = 5000;
/** O código com que o agente recusa uma tecla que a TV (ou o aparelho ligado a ela) não tem. */
const UNSUPPORTED_KEY_CODE = 'unsupported';
const VOLUME_KEYS: ReadonlySet<TvKey> = new Set<TvKey>(['VOLUME_UP', 'VOLUME_DOWN', 'MUTE']);
const CHANNEL_KEYS: ReadonlySet<TvKey> = new Set<TvKey>(['CHANNEL_UP', 'CHANNEL_DOWN']);

/** A tecla voltou recusada porque a TV não a tem (um Roku sem volume pelo HDMI, por exemplo)?
 * Só o código exato `unsupported`: os `*_unsupported` (tecla de digitação, assinatura do APK)
 * recusam outra operação. */
export function isUnsupportedKey(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || !error.error || typeof error.error !== 'object')
    return false;
  return (error.error as { agentError?: unknown }).agentError === UNSUPPORTED_KEY_CODE;
}

/** O aviso curto da tecla que a TV não tem: diz o que fazer, nunca o código. */
export function unsupportedKeyMessage(key: TvKey): string {
  if (VOLUME_KEYS.has(key)) {
    return $localize`:@@tv.key.unsupported.volume:Este aparelho não muda o volume da TV. Use o controle da TV.`;
  }
  if (CHANNEL_KEYS.has(key)) {
    return $localize`:@@tv.key.unsupported.channel:Esta TV não troca de canal pelo app.`;
  }
  return $localize`:@@tv.key.unsupported:Esta TV não tem essa tecla.`;
}

/**
 * The short notice of the remote, which leaves by itself, and the notices about keys that did not work. The store decides
 * whether the notice still belongs to the account and the TV in use.
 *
 * Created by the store, in its injection context.
 */
export class TvStoreNotices {
  private readonly telemetry = inject(ClientTelemetry);
  private readonly config = inject(TV_CONFIG);

  private readonly _current = signal<TvNotice | null>(null);
  readonly current = this._current.asReadonly();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Quando chegaram as teclas descartadas por idade da rajada de agora, e se a rajada já avisou. */
  private expiredKeys: number[] = [];
  private expiredWarned = false;

  show(kind: TvNotice['kind'], text: string): void {
    clearTimeout(this.timer);
    this._current.set({ kind, text });
    this.timer = setTimeout(() => this._current.set(null), this.config.noticeMs);
  }

  clear(): void {
    clearTimeout(this.timer);
    this._current.set(null);
  }

  /** A TV não tem a tecla: nada muda no que se sabe do agente, só o aviso do que fazer. */
  refuseKey(key: TvKey): void {
    this.telemetry.record({ kind: 'command-failure', module: 'tv', code: 'unsupported' });
    this.show('error', unsupportedKeyMessage(key));
  }

  /**
   * Uma tecla que o PC recebeu tarde e descartou (`expired`): sozinha não vira aviso (a pessoa já seguiu adiante). Várias em
   * poucos segundos querem dizer que o PC atrasou: o aviso sai uma vez por rajada (volta a valer depois de um respiro).
   */
  expiredKey(): void {
    const now = Date.now();
    this.expiredKeys = this.expiredKeys.filter((at) => now - at <= EXPIRED_KEYS_WINDOW_MS);
    if (this.expiredKeys.length === 0) this.expiredWarned = false;
    this.expiredKeys.push(now);
    if (this.expiredKeys.length < EXPIRED_KEYS_TO_WARN || this.expiredWarned) return;
    this.expiredWarned = true;
    this.show('error', $localize`:@@tv.error.keys-expired:Algumas teclas foram ignoradas.`);
  }
}
