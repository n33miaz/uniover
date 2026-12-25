import { computed, type Signal } from '@angular/core';
import type { DirectOfferRefusal } from '../../../core/direct/direct-channel';
import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenViewState } from '../data/screen-viewer';
import { refusalText } from './screen-page-helpers';

/** Estado de que os avisos da tela dependem; cada item é lido na hora, sem cópia. */
export interface ScreenNoticeSources {
  readonly phase: Signal<ScreenPhase>;
  readonly state: Signal<ScreenViewState>;
  readonly failure: Signal<ScreenFailureCause | null>;
  readonly directBlock: Signal<DirectOfferRefusal | null>;
  readonly canOpen: Signal<boolean>;
  readonly hasFrame: Signal<boolean>;
}

/**
 * Os textos embaixo da área da imagem. Uma imagem que não abriu não escreve nada (o ícone já diz): só a recusa que a pessoa
 * precisa resolver, e a janela de administrador por cima de uma imagem aberta.
 */
export class ScreenPageNotices {
  /** What the server or the PC refused and the person must act on; `null` with an image, or with nothing refused. */
  readonly refusal = computed(() => {
    const { phase, failure, directBlock, canOpen, hasFrame } = this.sources;
    if (hasFrame()) return null;
    const block = canOpen() ? null : directBlock();
    const cause = block ?? (phase() === 'failed' ? failure() : null);
    return refusalText(cause === 'offer-forbidden' ? 'forbidden' : cause);
  });

  readonly notice = computed(() => {
    const { phase, state, hasFrame } = this.sources;
    if (hasFrame() && phase() === 'live' && state() === 'elevated') {
      return $localize`:@@pc.screen.elevated:Há uma janela de administrador na tela: o Windows não deixa controlá-la daqui.`;
    }
    return this.refusal();
  });

  constructor(private readonly sources: ScreenNoticeSources) {}
}
