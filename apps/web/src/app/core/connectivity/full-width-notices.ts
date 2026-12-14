import { InjectionToken } from '@angular/core';

/**
 * Quais avisos de largura total (faixas coladas nas bordas da tela) o app mostra. A faixa do topo da conexão ("O UniOver
 * está iniciando…" / "Sem conexão…") foi retirada de vez e não existe mais. Resta uma, que desliga sozinha:
 * - `tvReasonRow`: a linha de motivo logo abaixo do título da TV (PC desligado, sem rede, TV ligando…).
 *
 * Para retirar a linha depois da aprovação do dono, troque o valor para `false` em `DEFAULT_FULL_WIDTH_NOTICES` (ou
 * dê outro `useValue` ao token).
 */
export interface FullWidthNotices {
  readonly tvReasonRow: boolean;
}

export const DEFAULT_FULL_WIDTH_NOTICES: FullWidthNotices = {
  tvReasonRow: true,
};

export const FULL_WIDTH_NOTICES = new InjectionToken<FullWidthNotices>('FULL_WIDTH_NOTICES', {
  providedIn: 'root',
  factory: () => DEFAULT_FULL_WIDTH_NOTICES,
});
