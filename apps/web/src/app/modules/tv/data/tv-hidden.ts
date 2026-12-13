import { linkLabel } from './tv-status';
import { TvSummary } from './tv-types';

/**
 * Por que uma TV saiu da lista das controláveis: o PC dela está desligado (ou o conector parou) ou o PC está ligado mas a
 * TV não responde a ele (fora da tomada, em outra rede ou ainda sem pareamento).
 */
export type TvHiddenReason = 'pc-off' | 'tv-unreachable';

export interface TvHiddenInfo {
  readonly reason: TvHiddenReason;
  readonly title: string;
  readonly fix: string;
}

/** Para onde "Como conectar" leva: os passos de conectar a TV (a tela de conectar o computador não é esta). */
export const TV_CONNECT_ROUTE = '/tv/configurar';

/**
 * O motivo de uma TV indisponível, em uma linha, e o que fazer para ela voltar. O `link` da API vale mais que `online`:
 * ele só diz "PC fora" (`pc_offline`) quando o PC realmente calou; qualquer outro valor prova que o PC respondeu, então
 * nunca se diz "PC desligado" por causa de `online` falso (a lista pode estar um passo atrás do estado).
 */
export function hiddenInfo(tv: TvSummary): TvHiddenInfo {
  if (tv.link === 'pc_offline') {
    return {
      reason: 'pc-off',
      title: linkLabel('pc_offline'),
      fix: $localize`:@@tv.switcher.hidden.pc-silent-fix:Confira se o PC está ligado e com internet, e deixe o conector do UniOver aberto.`,
    };
  }
  if (!tv.link && !tv.online) {
    return {
      reason: 'pc-off',
      title: $localize`:@@tv.switcher.hidden.pc-off:O PC desta TV está desligado`,
      fix: $localize`:@@tv.switcher.hidden.pc-off-fix:Ligue o PC e deixe o conector do UniOver aberto.`,
    };
  }
  return {
    reason: 'tv-unreachable',
    title: linkLabel('tv_unresponsive'),
    fix: $localize`:@@tv.switcher.hidden.tv-unreachable-fix:Confira se a TV está na tomada, na mesma rede do PC e pareada.`,
  };
}
