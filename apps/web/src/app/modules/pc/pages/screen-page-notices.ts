import { computed, effect, type Signal, type WritableSignal } from '@angular/core';
import type { DirectOfferRefusal } from '../../../core/direct/direct-channel';
import type { ScreenPhase } from '../data/screen-connection-state';
import type { ScreenFailureCause } from '../data/screen-failure';
import type { ScreenViewState } from '../data/screen-viewer';
import { refusalText } from './screen-page-helpers';

/** How long (ms) the answer to a touch stays: the same as on the Mouse. */
export const TOUCH_NOTICE_MS = 4_000;

/** Estado de que os avisos da tela dependem; cada item é lido na hora, sem cópia. */
export interface ScreenNoticeSources {
  readonly phase: Signal<ScreenPhase>;
  readonly state: Signal<ScreenViewState>;
  readonly failure: Signal<ScreenFailureCause | null>;
  readonly directBlock: Signal<DirectOfferRefusal | null>;
  readonly canOpen: Signal<boolean>;
  readonly hasFrame: Signal<boolean>;
  /** What the last touch, or saving the image, got as an answer. */
  readonly touch: WritableSignal<string | null>;
  /** A failure of the module is on show over the page: one notice at a time, and that one is the newest. */
  readonly toldElsewhere: Signal<boolean>;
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

  /** The one line under the area. */
  readonly shown = computed(() =>
    this.sources.toldElsewhere() ? null : (this.sources.touch() ?? this.notice()),
  );

  constructor(private readonly sources: ScreenNoticeSources) {}

  /** The answer to a touch goes away by itself. Call it from an injection context. */
  watchTouch(): void {
    effect((onCleanup) => {
      if (this.sources.touch() === null) return;
      const timer = setTimeout(() => this.sources.touch.set(null), TOUCH_NOTICE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
