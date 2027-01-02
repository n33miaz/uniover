import type { PhoneTurnOn } from './transport/phone-tvs';
import type { TvKind, TvPowerOffOutcome } from './tv-types';

/**
 * O aviso do que o pedido de desligar fez. `off` e `already_off` vêm de um agente que confirma o que aconteceu; `sent` é
 * o agente que só entrega a tecla, e por isso o texto diz que ela "deve" desligar, sem prometer que a TV desligou.
 */
export function powerOffNotice(outcome: TvPowerOffOutcome): string {
  switch (outcome) {
    case 'off':
      return $localize`:@@tv.power.off:TV desligada. Se o app não a ligar, use o controle original.`;
    case 'already_off':
      return $localize`:@@tv.power.already-off:A TV já estava desligada.`;
    case 'sent':
      return $localize`:@@tv.power.sent:A TV deve desligar. Se o app não a ligar, use o controle original.`;
  }
}

/** O pedido de ligar foi feito, e a TV não disse se está ligada, antes ou depois dele. */
export function powerOnUncertainText(): string {
  return $localize`:@@tv.power.on-uncertain:A TV não respondeu se está ligada.`;
}

/** The time to obey a power tap ended without a change in the TV. */
export function powerSilentText(): string {
  return $localize`:@@tv.power.silent:A TV não respondeu. O controle dela funciona.`;
}

/**
 * The PC sent the signal to a TV it does not control now, and the TV did not turn on. Only a Samsung tells that PC whether it
 * is on: the text for the others claims nothing.
 */
export function parkedSilentText(kind: TvKind | null | undefined): string {
  return kind === 'samsung'
    ? $localize`:@@tv.power.parked-silent:A TV não ligou. Ligue-a uma vez pelo controle dela e confira se ela está no mesmo Wi-Fi.`
    : $localize`:@@tv.power.parked-unread:Se a TV não ligou, ligue-a uma vez pelo controle dela e confira se ela está no mesmo Wi-Fi.`;
}

/** The TV itself said that it is on: nothing less than that leads here. */
export function poweredOnText(): string {
  return $localize`:@@tv.power.on:TV ligada`;
}

/** Where the setting that lets the network turn the TV on usually is. The names change with the maker and the year. */
function wakeSettingText(kind: TvKind): string {
  switch (kind) {
    case 'samsung':
      return $localize`:@@tv.power.setting.samsung:Configurações > Geral > Rede, a opção de ligar a TV pelo celular.`;
    case 'roku':
      return $localize`:@@tv.power.setting.roku:Configurações > Sistema > Energia, a opção de início rápido.`;
    case 'android':
      return $localize`:@@tv.power.setting.android:Configurações > Sistema > Energia, a opção de manter a rede ligada em espera.`;
  }
}

/**
 * What to tell the person when the phone tried to turn the TV on and it did not say that it is; `null` when there is nothing
 * to add to the screen. `again`: the setting of this TV was already shown. The PC has no part in it, so no text names it.
 */
export function powerOnAdvice({ kind, result }: PhoneTurnOn, again: boolean): string | null {
  switch (result) {
    case 'unknown':
      return $localize`:@@tv.power.on-check:A TV respondeu. Veja se a tela acendeu.`;
    case 'still_off':
      return $localize`:@@tv.power.on-still-off:A TV respondeu, mas continua desligada. Ligue pelo controle.`;
    case 'unreachable':
      return again
        ? $localize`:@@tv.power.on-silent:A TV não respondeu. Ligue pelo controle.`
        : $localize`:@@tv.power.on-silent-setting:A TV não respondeu. Ligue pelo controle uma vez e confira este ajuste: ${wakeSettingText(kind)}:setting:`;
    case 'no_address':
      return $localize`:@@tv.power.on-no-address:Ligue a TV pelo controle uma vez, com o app aberto, para o app aprender a ligá-la.`;
    case 'no_network':
      return $localize`:@@tv.power.on-no-network:O celular está fora do Wi-Fi. Conecte à mesma rede da TV e tente de novo.`;
    // The screen itself says what is missing, or the app is too old to tell.
    case 'on':
    case 'not_paired':
    case 'permission':
    case null:
      return null;
    default:
      return powerOnUncertainText();
  }
}

/** The step a request to turn a TV on reached before it ended with this result. */
function powerOnStep(result: string): 'start' | 'wake' | 'confirm' {
  if (result === 'still_off' || result === 'unknown') return 'confirm';
  return result === 'unreachable' || result === 'uncertain' ? 'wake' : 'start';
}

/** The failure for the telemetry: family, step and reason, and nothing about whose TV it is. `null` when none happened. */
export function powerOnFailureCode({ kind, result }: PhoneTurnOn): string | null {
  if (result === null || result === 'on') return null;
  return `tv-on:${kind}:${powerOnStep(result)}:${result}`;
}
