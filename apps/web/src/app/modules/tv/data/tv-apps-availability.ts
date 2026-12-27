import { isPhoneTv } from './transport/phone-tvs';
import {
  type AdbPermission,
  TV_CAPABILITY,
  type TvShortcut,
  type TvState,
  type TvSummary,
} from './tv-types';

/**
 * Por que a lista de apps da TV não está à vista, do jeito que a tela consegue saber:
 * - `ready`: há apps instalados na lista;
 * - `loading`: a lista ainda não chegou (o esqueleto do store cuida disso);
 * - `pc-off`: o computador que controla a TV está fora do ar;
 * - `no-adb`: o computador conectou, mas não declarou o ADB (`tv.adb`), que é quem lista os apps de uma Android TV;
 * - `adb-permission`: o agente conta que a TV ainda não liberou o ADB (`missing`);
 * - `adb-pending`: o aviso de liberar está na tela da TV, esperando o aceite;
 * - `unlisted`: o celular controla a TV e ninguém trouxe a lista (quem a traria é o computador, que não faz falta para mais nada);
 * - `tv-off`: a TV não responde (desligada, ou o agente não tem sessão com ela);
 * - `empty`: nada disso, e a lista veio vazia (a TV ainda não informou os apps).
 */
export type AppsAvailability =
  | 'ready'
  | 'loading'
  | 'pc-off'
  | 'no-adb'
  | 'adb-permission'
  | 'adb-pending'
  | 'unlisted'
  | 'tv-off'
  | 'empty';

export interface AppsAvailabilityInput {
  readonly shortcuts: readonly TvShortcut[] | null;
  readonly state: TvState | null;
  readonly tv: TvSummary | null;
  /** O que a TV liberou a este celular, quando é ele que leva a TV; `null` quando não há o que pedir. */
  readonly phone?: AdbPermission | null;
  /** The phone controls the TV (`TvStore.byPhone`). */
  readonly byPhone?: boolean;
  /** The status of the TV is off (`TvStore.status`). */
  readonly off?: boolean;
}

/**
 * O motivo mais útil para a pessoa, do mais fundo ao mais raso: sem computador nada adianta; sem ADB no computador,
 * pedir permissão à TV não adianta; sem permissão, pedir a lista não adianta. Uma lista com apps instalados vale
 * sempre (`ready`), mesmo com a TV desligada agora: são os apps que ela informou da última vez.
 */
export function appsAvailability({
  shortcuts,
  state,
  tv,
  phone = null,
  byPhone = false,
  off = false,
}: AppsAvailabilityInput): AppsAvailability {
  if (shortcuts?.some((item) => item.installed)) return 'ready';
  if (off) return 'tv-off';
  if (phone) {
    // O celular leva a TV: a permissão que falta é a dele, com ou sem computador.
    if (shortcuts === null) return 'loading';
    if (phone === 'pending') return 'adb-pending';
    if (phone === 'missing') return 'adb-permission';
    if (isPhoneTv(tv?.id)) return 'empty';
  }
  if (!byPhone && state && !state.agentOnline) return 'pc-off';
  if (shortcuts === null) return 'loading';
  if (byPhone && !isPhoneTv(tv?.id) && !state?.agentOnline) return 'unlisted';
  // Só a Android TV lista apps pelo ADB; sem a lista de capacidades (agente fora, servidor antigo) não se presume falta.
  if (tv?.kind === 'android' && tv.online && tv.capabilities.length > 0) {
    if (!tv.capabilities.includes(TV_CAPABILITY.adb)) return byPhone ? 'unlisted' : 'no-adb';
  }
  if (state?.adbPermission === 'pending') return 'adb-pending';
  if (state?.adbPermission === 'missing') return 'adb-permission';
  if (state && (state.power === 'off' || state.connection === 'disconnected')) return 'tv-off';
  return 'empty';
}
