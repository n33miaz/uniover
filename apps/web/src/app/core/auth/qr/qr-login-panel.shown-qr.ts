import { QrLoginStarted } from '../auth-api';
import type { QrPanelConfig } from './qr-login-panel';

/** Um QR na tela: o link que ele leva, o segredo de consulta e os instantes (relógio deste navegador) que o regem. */
export interface ShownQr {
  readonly code: string;
  readonly link: string;
  readonly secret: string;
  readonly shownAt: number;
  readonly renewAt: number;
  readonly expiresAt: number;
}

type LifetimeConfig = Pick<QrPanelConfig, 'renewLeadMs' | 'fallbackLifetimeMs'>;

/** O QR que a API acabou de devolver, posto na tela agora. */
export function shownQr(started: QrLoginStarted, origin: string, config: LifetimeConfig): ShownQr {
  const now = Date.now();
  const expiresAt = now + lifetimeMs(started, config);
  // A margem nunca come mais que um quarto da validade: um QR curto ainda fica um tempo útil na tela.
  const lead = Math.min(config.renewLeadMs, (expiresAt - now) / 4);
  return {
    code: started.code,
    link: `${origin}/entrar/qr?codigo=${encodeURIComponent(started.code)}`,
    secret: started.pollSecret,
    shownAt: now,
    renewAt: expiresAt - lead,
    expiresAt,
  };
}

/** Validade do QR em ms: a duração que a API manda; senão o horário de vencimento; senão o valor de reserva. */
function lifetimeMs(started: QrLoginStarted, config: LifetimeConfig): number {
  const seconds = Number(started.expiresIn);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1_000;
  const until = Date.parse(started.expiresAt) - Date.now();
  if (Number.isFinite(until) && until > 0) return until;
  return config.fallbackLifetimeMs;
}

/** O QR na tela ainda pode ser escaneado (não venceu de verdade, mesmo que já passe da hora da troca). */
export function canStillScan(qr: ShownQr | null): boolean {
  return !!qr && Date.now() < qr.expiresAt;
}

/** Quanto falta para a troca do QR, de 100 (acabou de chegar) a 0 (vai ser trocado). */
export function remainingPercent(qr: ShownQr | null, now: number): number {
  if (!qr) return 0;
  const span = qr.renewAt - qr.shownAt;
  if (span <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, (qr.renewAt - now) / span)) * 100);
}

/** Os segundos inteiros que faltam para a troca do QR. */
export function remainingSeconds(qr: ShownQr | null, now: number): number {
  return qr ? Math.max(0, Math.ceil((qr.renewAt - now) / 1_000)) : 0;
}
