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

/**
 * A TV entra na lista de cima (as que dá para controlar) ou fica em "Ocultas"? O `link` da API vale mais que `online`:
 * quando ele diz que o PC respondeu (TV ligada, em standby, dormindo, desligada ou pronta) a TV é escolhível, mesmo com
 * `online` falso (a lista pode estar um passo atrás); só `pc_offline` e `tv_unresponsive` a escondem. Sem `link` (ou
 * `unknown`) vale o `online`. A conta, o papel e a tela não mudam isso: é a mesma regra para todo mundo.
 */
export function controllableTv(tv: TvSummary): boolean {
  switch (tv.link) {
    case 'pc_offline':
    case 'tv_unresponsive':
      return false;
    case 'ready':
    case 'tv_off':
    case 'tv_standby':
    case 'tv_sleep':
      return true;
    default:
      return tv.online;
  }
}

/** A TV without a PC: the phone that paired it tells how it is, and nobody else can. `pairs`: this one may pair with it. */
function withoutPcInfo(tv: TvSummary, pairs: boolean): TvHiddenInfo {
  if (!tv.link && pairs) {
    return {
      reason: 'tv-unreachable',
      title: $localize`:@@tv.app-only.pair-title:Falta parear`,
      fix: $localize`:@@tv.switcher.hidden.pair-fix:Escolha esta TV para parear este celular.`,
    };
  }
  return tv.link
    ? {
        reason: 'tv-unreachable',
        title: $localize`:@@tv.switcher.hidden.phone-silent:A TV não responde ao celular`,
        fix: $localize`:@@tv.switcher.hidden.phone-silent-fix:Confira se a TV está ligada e na mesma rede do celular.`,
      }
    : {
        reason: 'tv-unreachable',
        title: $localize`:@@tv.switcher.hidden.app-only:Só pelo app Android`,
        fix: $localize`:@@tv.switcher.hidden.app-only-fix:Abra esta TV no app, num celular na mesma rede que ela.`,
      };
}

/**
 * O motivo de uma TV indisponível, em uma linha, e o que fazer para ela voltar. O `link` da API vale mais que `online`:
 * ele só diz "PC fora" (`pc_offline`) quando o PC realmente calou; os valores que provam que o PC respondeu nunca
 * levam a "PC desligado" por causa de `online` falso (a lista pode estar um passo atrás do estado). `unknown` e a falta de
 * `link` não confirmam nada: aí `online` decide.
 */
export function hiddenInfo(tv: TvSummary, pairs = false): TvHiddenInfo {
  if (tv.appOnly) return withoutPcInfo(tv, pairs);
  if (tv.link === 'pc_offline') {
    return {
      reason: 'pc-off',
      title: linkLabel('pc_offline'),
      fix: $localize`:@@tv.switcher.hidden.pc-silent-fix:Confira se o PC está ligado e com internet, e deixe o conector do UniOver aberto.`,
    };
  }
  if ((!tv.link || tv.link === 'unknown') && !tv.online) {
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
