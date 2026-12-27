import { signal } from '@angular/core';
import { powerCountdownTexts } from './power-countdown-texts';
import type { Countdown } from './power-page-actions';

describe('powerCountdownTexts', () => {
  it('follows the countdown that runs on the PC', () => {
    const countdown = signal<Countdown | null>(null);
    const texts = powerCountdownTexts(countdown);
    const shown = () => [texts.mainLabel(), texts.countingHint(), texts.counting()];

    expect(shown()).toEqual(['Desligar', null, null]);

    countdown.set('SHUTDOWN');
    expect(shown()).toEqual([
      'Cancelar desligamento',
      'O PC vai desligar',
      'O PC vai desligar. O aviso aparece na tela dele.',
    ]);

    countdown.set('RESTART');
    expect(shown()).toEqual([
      'Cancelar reinício',
      'O PC vai reiniciar',
      'O PC vai reiniciar. O aviso aparece na tela dele.',
    ]);

    countdown.set(null);
    expect(shown()).toEqual(['Desligar', null, null]);
  });
});
