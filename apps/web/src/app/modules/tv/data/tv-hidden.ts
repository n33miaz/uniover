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

/** O motivo de uma TV indisponível, em palavras da pessoa, e o que fazer para ela voltar. */
export function hiddenInfo(tv: TvSummary): TvHiddenInfo {
  if (tv.link === 'pc_offline') {
    return {
      reason: 'pc-off',
      title: linkLabel('pc_offline'),
      fix: $localize`:@@tv.switcher.hidden.pc-silent-fix:Confira se o PC está ligado e com internet, e deixe o conector do UniOver aberto.`,
    };
  }
  if (!tv.online) {
    return {
      reason: 'pc-off',
      title: $localize`:@@tv.switcher.hidden.pc-off:O PC desta TV está desligado`,
      fix: $localize`:@@tv.switcher.hidden.pc-off-fix:Ligue o PC e deixe o conector do UniOver aberto.`,
    };
  }
  return {
    reason: 'tv-unreachable',
    title: $localize`:@@tv.switcher.hidden.tv-unreachable:A TV não responde ao PC`,
    fix: $localize`:@@tv.switcher.hidden.tv-unreachable-fix:Confira se a TV está na tomada, na mesma rede do PC e pareada.`,
  };
}
