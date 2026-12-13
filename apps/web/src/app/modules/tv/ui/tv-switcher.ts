import { Component, computed, inject, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { hiddenInfo } from '../data/tv-hidden';
import { tvHardware, tvShortName } from '../data/tv-name';
import {
  deriveIndicator,
  indicatorPhase,
  linkLabel,
  statusLabel,
  TvPhase,
} from '../data/tv-status';
import { TvStatus, TvStore } from '../data/tv-store';
import { availableTv, TvLinkState, TvSummary } from '../data/tv-types';
import { StatusDot } from './status-dot';
import { TvIcon } from './tv-icon';

const LINK_STATUS: Record<TvLinkState, TvStatus> = {
  pc_offline: 'pc-off',
  tv_off: 'hibernating',
  tv_standby: 'hibernating',
  tv_sleep: 'hibernating',
  tv_unresponsive: 'tv-unreachable',
  ready: 'hot',
  unknown: 'loading',
};

/**
 * Conteúdo da folha que troca de TV (vai dentro de um `TvPanel`, que cuida do fundo, do Esc, da saída e do foco). Uma
 * linha por TV disponível que a conta vê (a que está em uso fica sempre), com o nome curto em negrito, marca e modelo, o
 * nome padrão quando ele diz algo a mais e o estado; a que está em uso traz o visto e `aria-current`. As indisponíveis
 * não somem: ficam na seção recolhida "Ocultas (N)", cada uma com o motivo e o que fazer, e também podem ser escolhidas
 * (o controle mostra o estado dela). Escolher a mesma TV só fecha a folha. No fim, "Conectar nova TV" leva ao guia de
 * conectar (`/conectar`). Ao abrir, a lista é renovada para os pontos refletirem o agora.
 */
@Component({
  selector: 'app-tv-switcher',
  imports: [StatusDot, TvIcon, RouterLink],
  templateUrl: './tv-switcher.html',
  styleUrl: './tv-switcher.css',
})
export class TvSwitcher {
  private readonly store = inject(TvStore);
  protected readonly currentId = computed(() => this.store.selectedTv()?.id ?? null);
  protected readonly tvs = computed(() =>
    (this.store.tvs() ?? []).filter((tv) => availableTv(tv) || tv.id === this.currentId()),
  );
  /** As TVs indisponíveis (menos a que está em uso, que fica na lista de cima). */
  protected readonly hidden = computed(() =>
    (this.store.tvs() ?? []).filter((tv) => !availableTv(tv) && tv.id !== this.currentId()),
  );
  protected readonly hiddenOpen = signal(false);
  protected readonly hardware = tvHardware;
  protected readonly hiddenInfo = hiddenInfo;

  /** A pessoa escolheu uma TV (a página troca e fecha a folha). */
  readonly pick = output<string>();

  constructor() {
    void this.store.refreshTvs();
  }

  protected label(tv: TvSummary): string {
    return tvShortName(tv, this.store.tvs() ?? []);
  }

  /** O nome padrão só aparece quando acrescenta algo ao nome curto e à marca (`TCL 2`, ou a TV tem apelido). */
  protected standardName(tv: TvSummary): string | null {
    const standard = tv.standardName?.trim();
    if (!standard) return null;
    const shown = [this.label(tv), tv.brand, this.hardware(tv)].map((part) =>
      part?.trim().toLowerCase(),
    );
    return shown.includes(standard.toLowerCase()) ? null : standard;
  }

  protected phase(tv: TvSummary): TvPhase {
    const status = tv.link ? LINK_STATUS[tv.link] : tv.online ? 'hot' : 'agent-off';
    return indicatorPhase(deriveIndicator(status, null));
  }

  /** O estado em palavras, para o leitor de tela (o ponto é só desenho). */
  protected stateText(tv: TvSummary): string {
    if (tv.link) return linkLabel(tv.link);
    return statusLabel(tv.online ? 'hot' : 'agent-off');
  }
}
