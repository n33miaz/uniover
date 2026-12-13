import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionState } from '../../../core/session/session-state';
import { hiddenInfo, TV_CONNECT_ROUTE, TvHiddenInfo } from '../data/tv-hidden';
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

type FocusTarget = { type: 'tv'; id: string } | { type: 'hidden-toggle' } | { type: 'connect' };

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
 * (o controle mostra o estado dela). Escolher a mesma TV só fecha a folha. No fim, "Conectar nova TV": o administrador
 * abre o passo a passo (`add`); as outras contas vão ao guia de conectar. Ao abrir, a lista é renovada para os pontos
 * refletirem o agora.
 */
@Component({
  selector: 'app-tv-switcher',
  imports: [StatusDot, TvIcon, RouterLink],
  host: { '(focusout)': 'onFocusOut($event)' },
  templateUrl: './tv-switcher.html',
  styleUrl: './tv-switcher.css',
})
export class TvSwitcher {
  private readonly store = inject(TvStore);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly session = inject(SessionState);
  private destroyed = false;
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
  protected readonly connectRoute = TV_CONNECT_ROUTE;
  /** O administrador conecta a TV nova sem sair do controle. */
  protected readonly owner = computed(() => this.session.role() === 'owner');

  /** Rastreia qual elemento tinha foco antes da atualização da lista. */
  private readonly lastFocused = signal<FocusTarget | null>(null);

  /** A pessoa escolheu uma TV (a página troca e fecha a folha). */
  readonly pick = output<string>();
  /** O administrador quer conectar uma TV nova (a página abre o passo a passo). */
  readonly add = output<void>();

  constructor() {
    void this.store.refreshTvs();
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));

    // Restaura o foco após a lista de TVs (disponíveis ou ocultas) ser atualizada.
    effect(() => {
      this.tvs();
      this.hidden();
      this.hiddenOpen();
      queueMicrotask(() => {
        if (!this.destroyed) this.restoreFocus();
      });
    });
  }

  /** Captura o alvo de foco quando um elemento recebe foco. */
  protected onFocus(target: FocusTarget): void {
    this.lastFocused.set(target);
  }

  /** Esquece o alvo quando o foco vai de propósito para fora da folha (ex.: botão Fechar do painel). */
  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && !this.elementRef.nativeElement.contains(next)) {
      this.lastFocused.set(null);
    }
  }

  /** O controle focado já não vale? A TV que trocou de lista ou a seção que fechou (mesmo em animação de saída). */
  private isStale(el: Element): boolean {
    if (el.closest('.leaving')) return true;
    const id = el.getAttribute('data-tv-id');
    if (id !== null) {
      return el.closest('.hid-list')
        ? !(this.hiddenOpen() && this.hidden().some((tv) => tv.id === id))
        : !this.tvs().some((tv) => tv.id === id);
    }
    if (el.matches('button.hid-toggle')) return this.hidden().length === 0;
    return false;
  }

  /** Restaura o foco para o elemento previamente focado (ou o que o substitui) quando ele saiu de cena. */
  private restoreFocus(): void {
    const target = this.lastFocused();
    if (!target) return;

    const root: HTMLElement = this.elementRef.nativeElement;
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    // Foco em outro controle fora da folha (ex.: Fechar): não é perda, não se mexe.
    if (!lost && !root.contains(active)) return;
    // Foco ainda num controle vivo da folha: um que está de saída (animação) não conta como vivo.
    if (!lost && !this.isStale(active)) return;

    const find = (selector: string): HTMLElement | null =>
      [...root.querySelectorAll<HTMLElement>(selector)].find((el) => !el.closest('.leaving')) ??
      null;
    let element: HTMLElement | null = null;

    switch (target.type) {
      case 'tv':
        element =
          [...root.querySelectorAll<HTMLElement>('button.ui-row[data-tv-id]')].find(
            (el) => el.dataset['tvId'] === target.id && !el.closest('.leaving'),
          ) ?? null;
        break;
      case 'hidden-toggle':
        // Sem TVs ocultas o botão está de saída (a animação da seção o segura na página): não serve de destino.
        element = this.hidden().length > 0 ? find('button.hid-toggle') : null;
        break;
      case 'connect':
        element = find('.ui-btn.add');
        break;
    }

    // A seção sumiu (por exemplo, a última TV oculta voltou): vai para um controle que ficou.
    (element ?? find('.ui-btn.add'))?.focus();
  }

  protected label(tv: TvSummary): string {
    return tvShortName(tv, this.store.tvs() ?? []);
  }

  /**
   * A linha de detalhe da TV: marca e modelo, sem repetir o que o nome já diz (só o modelo quando o nome já traz a marca;
   * nada quando não sobra nada além do nome).
   */
  protected detail(tv: TvSummary): string | null {
    const label = this.label(tv).trim().toLowerCase();
    const brand = tv.brand?.trim() ?? '';
    const model = tv.model?.trim() ?? '';
    const shown = brand && label.includes(brand.toLowerCase()) && model ? model : this.hardware(tv);
    if (!shown || shown.toLowerCase() === label || label.includes(shown.toLowerCase())) return null;
    return shown;
  }

  /** O que aconteceu e o que fazer, para a TV em uso que não está disponível (nulo quando está tudo certo). */
  protected problem(tv: TvSummary): TvHiddenInfo | null {
    return availableTv(tv) ? null : hiddenInfo(tv);
  }

  /** Há TV com problema à vista (em uso ou oculta): as ações de corrigir aparecem. */
  protected readonly needsFix = computed(
    () => this.hidden().length > 0 || this.tvs().some((tv) => !availableTv(tv)),
  );

  /** Renova a lista (o "Tentar de novo" ao lado do problema). */
  protected retry(): void {
    void this.store.refreshTvs();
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
