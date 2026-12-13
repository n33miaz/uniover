import { InjectionToken } from '@angular/core';

/**
 * Quais avisos de largura total (faixas coladas nas bordas da tela) o app mostra. Todos ligados hoje; cada um desliga
 * sozinho, sem tocar no resto:
 * - `connectivityBanner`: a faixa do topo ("O UniOver está iniciando…" e "Sem conexão…"), em cima de tudo;
 * - `tvReasonRow`: a linha de motivo logo abaixo do título da TV (PC desligado, sem rede, TV ligando…).
 *
 * Para retirar uma faixa depois da aprovação do dono, troque o valor dela para `false` em `provideFullWidthNotices`
 * (ou no `useValue` do token no `app.config.ts`).
 */
export interface FullWidthNotices {
  readonly connectivityBanner: boolean;
  readonly tvReasonRow: boolean;
}

export const DEFAULT_FULL_WIDTH_NOTICES: FullWidthNotices = {
  connectivityBanner: true,
  tvReasonRow: true,
};

export const FULL_WIDTH_NOTICES = new InjectionToken<FullWidthNotices>('FULL_WIDTH_NOTICES', {
  providedIn: 'root',
  factory: () => DEFAULT_FULL_WIDTH_NOTICES,
});
