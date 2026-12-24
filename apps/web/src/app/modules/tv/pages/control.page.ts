import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { noticeLabel, phoneAloneDetail } from '../data/tv-notice-texts';
import { TvPrefs } from '../data/tv-prefs';
import { TvStore } from '../data/tv-store';
import { TvShortcut } from '../data/tv-types';
import { vibrate } from '../input/key-button';
import { StagePager } from '../input/stage-pager';
import { TouchpadSurface } from '../input/touchpad-surface';
import { BottomKeys } from '../ui/bottom-keys';
import { DirectionalRing } from '../ui/directional-ring';
import { NumberPad } from '../ui/number-pad';
import { ShortcutRow, TvPickRequest, TvSuggestionRequest } from '../ui/shortcut-row';

/** Uma página do palco central. */
export type StagePage = 'directions' | 'numbers' | 'touchpad';

/** Onde a página do palco fica guardada enquanto a aba do navegador existir (recarregar não volta ao começo). */
const PAGE_KEY = 'uniover.tv.stage-page';

/** Deslocamento do dedo (px) a partir do qual o gesto é arrasto, e não toque. */
const DRAG_SLOP_PX = 6;

/**
 * Controle principal (a tela única do módulo). Em cima, os atalhos favoritos da TV (azulejos quadrados que abrem o
 * app ao toque; o botão Apps fica no cabeçalho da tela); embaixo, as pílulas de volume e canal e os botões redondos. No meio fica o palco: direções com o OK
 * no centro e, se a pessoa ligou em Personalizar, o teclado numérico e o touchpad (que engole o deslize dentro dele,
 * então a volta é pela margem ou pelo teclado). Com mais de uma página o palco troca deslizando ou pelas setas do
 * teclado, sem pontos de página. O palco é um carrossel de rolagem com encaixe: o gesto é do próprio navegador e a
 * `StagePager` cuida do que ele não garante (página presa no meio, tamanho, abas, recarga). A rolagem horizontal da tela nunca
 * aparece. O Teclado não é tela: esta tela só avisa a página (`openKeyboard`) para abrir o painel flutuante. O que
 * Personalizar escolhe chega daqui: o tamanho dos botões de baixo (`--key-scale`), onde ficam as pílulas de volume e
 * canal (uma de cada lado dos botões redondos ou numa fileira acima deles), se as teclas de mídia e o canal aparecem
 * e com que página o palco abre.
 */
@Component({
  selector: 'app-tv-control',
  imports: [TouchpadSurface, DirectionalRing, NumberPad, ShortcutRow, BottomKeys],
  templateUrl: './control.page.html',
  styleUrl: './control.page.css',
})
export class ControlPage {
  protected readonly store = inject(TvStore);
  protected readonly prefs = inject(TvPrefs);
  protected readonly access = inject(TvAccess);
  /** Abrir apps pelos atalhos de cima é de quem tem `tv:launch` (esta tela só existe para quem tem `tv:control`). */
  protected readonly canLaunch = this.access.launch;
  private readonly pager = viewChild.required<ElementRef<HTMLElement>>('pager');

  /** Leva o botão tocado: o painel devolve o foco a ele ao fechar (o Safari não foca botão ao toque). */
  readonly openKeyboard = output<HTMLElement>();
  /** O painel do Teclado está aberto: a tecla dele fica destacada. */
  readonly keyboardOpen = input(false);
  /** Tocaram numa sugestão de atalho: a tela abre o painel dela. */
  readonly suggest = output<TvSuggestionRequest>();
  /** Pediu o seletor de apps (o azulejo de escolher apps da fileira). */
  readonly pick = output<TvPickRequest>();

  /**
   * As páginas do palco, nesta ordem: direções com o OK, números e, por último, o touchpad. As duas últimas só existem
   * quando a pessoa as liga em Personalizar; sem elas o palco é só o direcional e não há o que deslizar.
   */
  protected readonly pages = computed<readonly StagePage[]>(() => [
    'directions',
    ...(this.prefs.showNumbers() ? (['numbers'] as const) : []),
    ...(this.prefs.showTouchpad() ? (['touchpad'] as const) : []),
  ]);
  /** O nome do palco para o leitor de tela: só as páginas que existem. */
  protected readonly stageLabel = computed(() => {
    const names = this.pages().map((page) => PAGE_NAMES[page]());
    if (names.length === 1) return names[0];
    const last = names[names.length - 1];
    const rest = names.slice(0, -1).join(', ');
    return $localize`:@@tv.stage.label-list:${rest}:rest: e ${last}:last:`;
  });
  private readonly injector = inject(Injector);
  private readonly stage = new StagePager(
    {
      width: () => this.pager().nativeElement.clientWidth,
      left: () => this.pager().nativeElement.scrollLeft,
      scrollTo: (left, smooth) =>
        this.pager().nativeElement.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' }),
      reducedMotion: () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    },
    () => this.pages().length,
  );
  protected readonly page = this.stage.page;
  protected readonly progress = this.stage.progress;

  /** Só os atalhos ativos, na ordem da posição; o número do "Atalho n" é o da posição, que não muda. */
  protected readonly shortcuts = computed(() =>
    (this.store.shortcuts() ?? []).filter((shortcut) => shortcut.enabled),
  );

  protected openShortcut(shortcut: TvShortcut): void {
    if (!this.store.canSend() || !this.canLaunch()) return;
    vibrate(this.prefs.vibration());
    void this.store.launch(shortcut);
  }

  protected pageLabel(index: number): string {
    const number = index + 1;
    const total = this.pages().length;
    return $localize`:@@tv.pager.page:Página ${number}:number: de ${total}:total:`;
  }

  /** Acompanha a rolagem (gesto, inércia, encaixe ou pedido) para saber a página à vista. */
  protected onScroll(): void {
    this.stage.scrolled();
  }

  protected goTo(index: number): void {
    this.stage.goTo(index);
  }

  /** Setas, Início e Fim com o foco no próprio palco trocam a página; com o foco num botão ou no touchpad, não. */
  protected onKey(event: KeyboardEvent): void {
    if (event.target !== event.currentTarget) return;
    const page = this.page();
    const target =
      event.key === 'ArrowRight'
        ? page + 1
        : event.key === 'ArrowLeft'
          ? page - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? this.pages().length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    this.goTo(target);
  }

  constructor() {
    // Without the server the remote is only ready when the phone itself reaches the TV.
    inject(TvNoticeBoard).claim('phone-alone', () =>
      this.store.link() !== 'ok' && this.store.status() === 'hot'
        ? { level: 'info', label: noticeLabel('offline'), detail: phoneAloneDetail() }
        : null,
    );

    const restored = this.startPage();
    effect(() => writeSavedPage(this.pages()[this.page()] ?? 'directions'));

    // Personalizar ligou ou desligou uma página com o controle aberto: a página à vista continua à vista se ainda
    // existe; se saiu, o palco volta às direções. A posição só é posta depois que as páginas novas estão no DOM.
    let shown: readonly StagePage[] | null = null;
    effect(() => {
      const pages = this.pages();
      untracked(() => {
        const before = shown;
        shown = pages;
        if (!before || before.join() === pages.join()) return;
        const current = before[this.page()] ?? 'directions';
        const index = Math.max(0, pages.indexOf(current));
        afterNextRender(() => this.stage.goTo(index, true), { injector: this.injector });
      });
    });

    afterNextRender(() => {
      const element = this.pager().nativeElement;
      if (restored > 0) this.stage.restore(restored);

      // Ouvintes passivos: um ouvinte de toque que pudesse bloquear seguraria a rolagem do carrossel.
      let startX = 0;
      const down = (event: TouchEvent) => {
        startX = event.touches[0]?.clientX ?? 0;
        this.stage.touchStart(startX, event.timeStamp);
      };
      const move = (event: TouchEvent) => {
        const x = event.touches[0]?.clientX ?? startX;
        if (Math.abs(x - startX) > DRAG_SLOP_PX) this.stage.touchDragged(x, event.timeStamp);
      };
      const up = (event: TouchEvent) => this.stage.touchEnd(event.timeStamp);
      const options = { passive: true } as const;
      element.addEventListener('touchstart', down, options);
      element.addEventListener('touchmove', move, options);
      element.addEventListener('touchend', up, options);
      element.addEventListener('touchcancel', up, options);

      // A página escolhida tem de continuar à vista depois de girar a tela, redimensionar e voltar de outra aba.
      const realign = () => this.stage.realign();
      const onVisible = () => {
        if (document.visibilityState === 'visible') realign();
      };
      const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(realign) : null;
      observer?.observe(element);
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('pageshow', realign);

      this.cleanup = () => {
        element.removeEventListener('touchstart', down);
        element.removeEventListener('touchmove', move);
        element.removeEventListener('touchend', up);
        element.removeEventListener('touchcancel', up);
        observer?.disconnect();
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('pageshow', realign);
      };
    });

    inject(DestroyRef).onDestroy(() => {
      this.cleanup();
      this.stage.destroy();
    });
  }

  private cleanup: () => void = () => undefined;

  /**
   * A página com que o palco abre: a escolhida em Personalizar ou, em "última usada", a que ficou nesta aba. Uma página
   * desligada em Personalizar não abre: o palco fica nas direções.
   */
  private startPage(): number {
    const start = this.prefs.startPage();
    const page = start === 'last' ? readSavedPage() : start;
    return Math.max(0, this.pages().indexOf(page));
  }
}

const PAGE_NAMES: Readonly<Record<StagePage, () => string>> = {
  directions: () => $localize`:@@tv.stage.directions:Direções`,
  numbers: () => $localize`:@@tv.stage.numbers:Números`,
  touchpad: () => $localize`:@@tv.stage.touchpad:Touchpad`,
};

/** A página guardada nesta aba, pelo nome (o índice muda conforme as páginas ligadas). */
function readSavedPage(): StagePage {
  try {
    const saved = sessionStorage.getItem(PAGE_KEY);
    return saved === 'numbers' || saved === 'touchpad' ? saved : 'directions';
  } catch {
    return 'directions';
  }
}

function writeSavedPage(page: StagePage): void {
  try {
    sessionStorage.setItem(PAGE_KEY, page);
  } catch {
    // sem armazenamento (modo privado, bloqueado): a página só não é lembrada
  }
}
