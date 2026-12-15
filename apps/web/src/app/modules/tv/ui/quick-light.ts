import { InjectionToken } from '@angular/core';

/**
 * Os tempos da luz curta do controle, um só conjunto para as setas do anel e para as pílulas de volume e de canal: quanto
 * a cor leva para aparecer (`showMs`) e para crescer (`growMs`), quanto fica depois de soltar (`holdMs`) e quanto leva
 * para esmaecer (`fadeMs`). Nas pílulas valem também para o passar do mouse e o foco do teclado.
 */
export interface TvQuickLight {
  readonly showMs: number;
  readonly growMs: number;
  readonly holdMs: number;
  readonly fadeMs: number;
}

export const TV_QUICK_LIGHT = new InjectionToken<TvQuickLight>('TV_QUICK_LIGHT', {
  providedIn: 'root',
  factory: () => ({ showMs: 60, growMs: 120, holdMs: 60, fadeMs: 180 }),
});
