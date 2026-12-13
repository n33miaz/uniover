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

/**
 * The causes where the phone never reached the PC (no route between them): away from home this is what happens, so the
 * notice says where the screen works.
 */
export const UNREACHABLE_CAUSES: ReadonlySet<DirectOpenCause> = new Set<DirectOpenCause>([
  'open-timeout',
  'connection-failed',
]);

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
    return (
      refusalText(this.sources.directBlock()) ??
      this.directOpenText() ??
      $localize`:@@pc.screen.waitDirect:Aguardando o canal direto do PC na rede local.`
    );
  });

  readonly notice = computed(() => {
    const phase = this.sources.phase();
    // While the page retries on its own, the attempts in between keep the same notice instead of flashing "Abrindo".
    if (this.sources.autoResume() && (phase === 'connecting' || phase === 'live')) {
      return this.lockedText();
    }
    switch (phase) {
      case 'connecting':
        return $localize`:@@pc.screen.connecting:Abrindo a tela do PC…`;
      case 'failed':
        return this.failureText(this.sources.failure());
      case 'paused':
        return $localize`:@@pc.screen.paused:A tela parou porque a página ficou oculta.`;
      case 'locked':
        return this.lockedText();
      case 'stopped':
        return this.stoppedText();
    }
    if (phase !== 'live') return null;
    const state = this.sources.state();
    if (state === 'locked') return this.lockedText();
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
    const headline = $localize`:@@pc.screen.direct-failed:Não foi possível abrir o canal direto com o PC.`;
    const text = `${headline} ${directOpenDetail(cause)}`;
    return UNREACHABLE_CAUSES.has(cause)
      ? `${text} ${$localize`:@@pc.screen.same-network:A tela só abre com o celular na mesma rede do PC.`}`
      : text;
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

  private lockedText(): string {
    const reason = $localize`:@@pc.screen.locked:O Windows abriu uma tela protegida no PC (senha, permissão de administrador ou tela de bloqueio). Ela só aceita o mouse e o teclado do próprio PC: responda lá.`;
    const next = this.sources.autoResume()
      ? $localize`:@@pc.screen.locked-resume:A imagem volta aqui sozinha quando ela fechar.`
      : $localize`:@@pc.screen.locked-manual:Quando ela fechar, toque em "Ver a tela".`;
    return `${reason} ${next}`;
  }

  private stoppedText(): string {
    return $localize`:@@pc.screen.stopped:O compartilhamento da tela foi encerrado no PC. Toque em "Ver a tela" para pedir de novo.`;
  }
}
