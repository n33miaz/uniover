import { computed, type Signal } from '@angular/core';
import type { DirectOfferRefusal, DirectOpenCause } from '../../../core/direct/direct-channel';
import type { ScreenPhase } from '../data/screen-connection-state';
import {
  type ScreenFailureCause,
  directOpenDetail,
  screenFailureDetail,
} from '../data/screen-failure';
import type { ScreenViewState } from '../data/screen-viewer';
import { refusalText } from './screen-page-helpers';

/** Estado de que os avisos da tela dependem; cada item é lido na hora, sem cópia. */
export interface ScreenNoticeSources {
  readonly phase: Signal<ScreenPhase>;
  readonly state: Signal<ScreenViewState>;
  readonly failure: Signal<ScreenFailureCause | null>;
  readonly directBlock: Signal<DirectOfferRefusal | null>;
  readonly canOpen: Signal<boolean>;
  /** Causa da última tentativa de abrir o canal direto (`DirectChannel.pcOpenFailure`). */
  readonly openFailure: Signal<DirectOpenCause | null>;
  /** The page is reopening the screen by itself after `locked` (see `ScreenConnectionState.autoResume`). */
  readonly autoResume: Signal<boolean>;
}

/** Os textos de aviso da página da tela do PC, derivados da fase, da falha e da recusa do canal direto. */
export class ScreenPageNotices {
  /** A tela falhou, parou ou bloqueou e a reabertura do canal direto foi recusada por falta de aprovação: dá para pedi-la de novo. */
  readonly reopenBlock = computed(() => {
    const phase = this.sources.phase();
    if (
      (phase !== 'failed' && phase !== 'stopped' && phase !== 'locked') ||
      this.sources.canOpen()
    ) {
      return null;
    }
    const block = this.sources.directBlock();
    return block === 'device-pending' || block === 'device-unknown' ? block : null;
  });

  /** Sem o canal direto a tela não abre: o aviso diz o que falta ou por que ele não abriu. */
  readonly idleNotice = computed(() => {
    if (this.sources.canOpen() || this.sources.phase() !== 'idle') return null;
    return refusalText(this.sources.directBlock()) ?? this.directOpenText();
  });

  readonly notice = computed(() => {
    const phase = this.sources.phase();
    // A locked PC is not a problem the person has to read about: the page reopens on its own and the loading light stays on.
    if (this.sources.autoResume() && (phase === 'connecting' || phase === 'live')) return null;
    // The reopen waits for the approval on the PC: that is what the person has to do, in every reopening phase (the Windows
    // lock itself still gets no notice).
    const approval = refusalText(this.reopenBlock());
    if (approval !== null) return approval;
    switch (phase) {
      // The loading area says it already ("Abrindo a tela do PC"): a second line under it only repeats it.
      case 'connecting':
        return null;
      case 'failed':
        return this.failureText(this.sources.failure());
      case 'paused':
        return $localize`:@@pc.screen.paused:A tela parou porque a página ficou oculta.`;
      case 'locked':
        return null;
      case 'stopped':
        return this.stoppedText();
    }
    if (phase !== 'live') return null;
    const state = this.sources.state();
    if (state === 'locked') return null;
    if (state === 'elevated') {
      return $localize`:@@pc.screen.elevated:Há uma janela de administrador na tela: o Windows não deixa controlá-la daqui.`;
    }
    return null;
  });

  constructor(private readonly sources: ScreenNoticeSources) {}

  private directOpenText(): string | null {
    const cause = this.sources.openFailure();
    // A recusa que ainda vale chega por `directBlock`; uma que só restou aqui já foi retirada (a tela fechou desde então).
    if (
      cause === null ||
      cause === 'forbidden' ||
      cause === 'device-pending' ||
      cause === 'device-denied' ||
      cause === 'device-unknown'
    ) {
      return null;
    }
    // The phone that never reached the PC (`open-timeout`, `connection-failed`) gets no network talk: the page keeps trying.
    if (cause === 'open-timeout' || cause === 'connection-failed') return null;
    const headline = $localize`:@@pc.screen.direct-failed:Não foi possível abrir o canal direto com o PC.`;
    return `${headline} ${directOpenDetail(cause)}`;
  }

  private failureText(cause: ScreenFailureCause | null): string {
    const refused = refusalText(this.reopenBlock() ?? cause);
    if (refused !== null) return refused;
    // O canal caiu com a tela aberta e não volta: a causa da última tentativa diz mais que a queda.
    const reopening = cause === 'direct-lost' ? this.directOpenText() : null;
    if (reopening !== null) return reopening;
    const generic = $localize`:@@pc.screen.failed:Não foi possível mostrar a tela do PC.`;
    return cause === null ? generic : `${generic} ${screenFailureDetail(cause)}`;
  }

  private stoppedText(): string {
    return $localize`:@@pc.screen.stopped:O compartilhamento da tela foi encerrado no PC. Toque em "Ver a tela" para pedir de novo.`;
  }
}
