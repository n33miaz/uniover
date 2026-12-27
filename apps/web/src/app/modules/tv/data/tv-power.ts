import { TvPowerOffOutcome } from './tv-types';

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
