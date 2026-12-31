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

const offText = () => $localize`:@@tv.switcher.state.off:Desligada`;

/** The state of a TV that can be controlled, in a word or two. A TV in standby is off for whoever looks at it. */
export function pickerState(tv: TvSummary): string {
  switch (tv.link) {
    case 'tv_off':
    case 'tv_standby':
      return offText();
    case 'tv_sleep':
      return $localize`:@@tv.switcher.state.sleep:Dormindo`;
    case 'unknown':
      return $localize`:@@tv.switcher.state.unknown:Estado desconhecido`;
    default:
      return $localize`:@@tv.switcher.state.ready:Pronta`;
  }
}

/** A TV without a PC: the phone that paired it tells how it is, and nobody else can. `pairs`: this one may pair with it. */
function withoutPcInfo(tv: TvSummary, pairs: boolean): TvHiddenInfo {
  if (!tv.link && pairs) {
    return {
      reason: 'tv-unreachable',
      title: $localize`:@@tv.switcher.hidden.pair:Falta conectar este celular`,
      fix: $localize`:@@tv.switcher.hidden.pair-fix:Escolha esta TV para conectar.`,
    };
  }
  return tv.link
    ? {
        reason: 'tv-unreachable',
        title: offText(),
        fix: $localize`:@@tv.switcher.hidden.phone-silent-fix:Ligue a TV e use o mesmo Wi-Fi.`,
      }
    : {
        reason: 'tv-unreachable',
        title: $localize`:@@tv.switcher.hidden.app-only:Só pelo app Android`,
        fix: $localize`:@@tv.switcher.hidden.app-only-fix:Abra no app, no mesmo Wi-Fi da TV.`,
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
      title: $localize`:@@tv.switcher.hidden.pc-silent:PC sem conexão`,
      fix: $localize`:@@tv.switcher.hidden.pc-silent-fix:Ligue o PC, confira a internet e abra o UniOver nele.`,
    };
  }
  if ((!tv.link || tv.link === 'unknown') && !tv.online) {
    return {
      reason: 'pc-off',
      title: $localize`:@@tv.switcher.hidden.pc-off:PC desligado`,
      fix: $localize`:@@tv.switcher.hidden.pc-off-fix:Ligue o PC e abra o UniOver nele.`,
    };
  }
  return {
    reason: 'tv-unreachable',
    title: $localize`:@@tv.switcher.hidden.tv-silent:A TV não responde`,
    fix: $localize`:@@tv.switcher.hidden.tv-unreachable-fix:Confira a tomada e o Wi-Fi da TV.`,
  };
}
