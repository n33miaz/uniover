import { type Signal, computed } from '@angular/core';
import type { Countdown } from './power-page-actions';

export interface PowerCountdownTexts {
  /** A primeira linha: desligar ou, com a contagem correndo, cancelá-la. */
  readonly mainLabel: Signal<string>;
  /** O mesmo aviso, curto, embaixo do nome da linha. */
  readonly countingHint: Signal<string | null>;
  /** O aviso inteiro, para o leitor de tela. */
  readonly counting: Signal<string | null>;
}

/** O que a primeira linha da janela de energia diz, conforme a contagem que corre no PC (`null`: nenhuma). */
export function powerCountdownTexts(countdown: Signal<Countdown | null>): PowerCountdownTexts {
  const shutdownCounting = $localize`:@@pc.power.counting:O PC vai desligar. O aviso aparece na tela dele.`;
  const restartCounting = $localize`:@@pc.power.restart-counting:O PC vai reiniciar. O aviso aparece na tela dele.`;
  return {
    mainLabel: computed(() => {
      switch (countdown()) {
        case 'RESTART':
          return $localize`:@@pc.power.cancel-restart:Cancelar reinício`;
        case 'SHUTDOWN':
          return $localize`:@@pc.power.cancel:Cancelar desligamento`;
        default:
          return $localize`:@@pc.power.shutdown:Desligar`;
      }
    }),
    countingHint: computed(() => {
      const kind = countdown();
      if (kind === null) return null;
      return kind === 'RESTART'
        ? $localize`:@@pc.power.restart-counting-short:O PC vai reiniciar`
        : $localize`:@@pc.power.counting-short:O PC vai desligar`;
    }),
    counting: computed(() => {
      const kind = countdown();
      if (kind === null) return null;
      return kind === 'RESTART' ? restartCounting : shutdownCounting;
    }),
  };
}
