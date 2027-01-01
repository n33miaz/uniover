import type { UniOverTvStatus } from '../../../core/native/native-plugins';
import { TvSummary } from './tv-types';

/**
 * Por que uma TV saiu da lista das controláveis: o PC dela está sem conexão (desligado, sem rede ou com o conector parado) ou o PC está ligado mas a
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

/** What the phone that paired a TV without a PC knows of it. */
type PhoneReading = Pick<UniOverTvStatus, 'needsPairing' | 'needsPermission' | 'power' | 'mode'>;

/**
 * Off takes a reading: what the link says, or the standby the TV reported to the phone. A failed contact says nothing of
 * the power: an "off" the phone only inferred from silence may be the TV without its Wi-Fi.
 */
export function readAsOff(
  tvLink: TvSummary['link'],
  phone?: Pick<UniOverTvStatus, 'mode'>,
): boolean {
  return tvLink === 'tv_off' || tvLink === 'tv_standby' || phone?.mode === 'standby';
}

/** What to do about a TV that does not answer the phone. */
export function silentTvFix(): string {
  return $localize`:@@tv.switcher.hidden.phone-silent-fix:Ligue a TV e use o mesmo Wi-Fi.`;
}

/** A TV without a PC: the phone that paired it tells how it is, and nobody else can. `pairs`: this one may pair with it. */
function withoutPcInfo(tv: TvSummary, pairs: boolean, phone?: PhoneReading): TvHiddenInfo {
  const reason = 'tv-unreachable';
  if (pairs && (!tv.link || phone?.needsPairing)) {
    return {
      reason,
      title: $localize`:@@tv.switcher.hidden.pair:Falta conectar este celular`,
      fix: $localize`:@@tv.switcher.hidden.pair-fix:Escolha esta TV para conectar.`,
    };
  }
  if (!tv.link && tv.away) {
    return {
      reason,
      title: $localize`:@@tv.switcher.hidden.away:PC em outra TV`,
      fix: tv.isOwner
        ? $localize`:@@tv.switcher.hidden.away-fix:Escolha esta TV para trazer o PC.`
        : $localize`:@@tv.switcher.hidden.away-fix-guest:Só o dono da TV pode trazer o PC.`,
    };
  }
  if (!tv.link) {
    return {
      reason,
      title: $localize`:@@tv.switcher.hidden.app-only:Só pelo app Android`,
      fix: $localize`:@@tv.switcher.hidden.app-only-fix:Abra no app, no mesmo Wi-Fi da TV.`,
    };
  }
  if (phone?.needsPermission) {
    return {
      reason,
      title: $localize`:@@tv.switcher.hidden.phone-permission:Falta a permissão de rede`,
      fix: $localize`:@@tv.switcher.hidden.phone-permission-fix:Permita que o app acesse a rede local nas configurações do Android.`,
    };
  }
  return {
    reason,
    title: readAsOff(tv.link, phone)
      ? offText()
      : $localize`:@@tv.switcher.hidden.phone-silent:Sem resposta`,
    fix: silentTvFix(),
  };
}

/**
 * O motivo de uma TV indisponível, em uma linha, e o que fazer para ela voltar. O `link` da API vale mais que `online`:
 * ele só diz "PC fora" (`pc_offline`) quando o PC realmente calou; os valores que provam que o PC respondeu nunca
 * levam a "PC sem conexão" por causa de `online` falso (a lista pode estar um passo atrás do estado). `unknown` e a falta de
 * `link` não confirmam nada: aí `online` decide.
 */
export function hiddenInfo(tv: TvSummary, pairs = false, phone?: PhoneReading): TvHiddenInfo {
  if (tv.appOnly) return withoutPcInfo(tv, pairs, phone);
  // Calar não prova que o PC desligou: ligado e sem rede, ele cai aqui do mesmo jeito.
  const unconfirmed = !tv.link || tv.link === 'unknown';
  if (tv.link === 'pc_offline' || (unconfirmed && !tv.online)) {
    return {
      reason: 'pc-off',
      title: $localize`:@@tv.switcher.hidden.pc-silent:PC sem conexão`,
      fix: $localize`:@@tv.switcher.hidden.pc-silent-fix:Ligue o PC, confira a internet e abra o UniOver nele.`,
    };
  }
  return {
    reason: 'tv-unreachable',
    title: $localize`:@@tv.switcher.hidden.tv-silent:A TV não responde`,
    fix: $localize`:@@tv.switcher.hidden.tv-unreachable-fix:Confira a tomada e o Wi-Fi da TV.`,
  };
}
