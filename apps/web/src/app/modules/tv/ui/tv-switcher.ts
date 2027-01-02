import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { controllableTv, hiddenInfo, pickerState, TvHiddenInfo } from '../data/tv-hidden';
import { tvHardware, tvShortName } from '../data/tv-name';
import { deriveIndicator, indicatorPhase, TvPhase } from '../data/tv-status';
import { PhoneTvAccount } from '../data/transport/phone-tv-account';
import { PhoneTvs } from '../data/transport/phone-tvs';
import { oneOfEach, phoneRecord } from '../data/tv-same';
import { TvAccess } from '../data/tv-access';
import { TvOwnPcs } from '../data/tv-own-pcs';
import { TvStatus, TvStore } from '../data/tv-store';
import { TV_NAME_MAX, TvPrefs } from '../data/tv-prefs';
import { TvLinkState, TvSummary } from '../data/tv-types';
import { ReceivedFrom } from '../../../shared/ui/received-from';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TvIcon } from '../../../shared/ui/tv-icon';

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
 * linha por TV disponível (a que está em uso fica sempre): o nome e UMA linha curta embaixo, com o problema a resolver;
 * sem problema, o estado; e, na TV pronta que outra pessoa compartilhou, de quem é e até quando. O visto marca a TV em
 * uso. Tocar nela abre o resto: o que fazer, de quem é, o modelo, o nome padrão e o apelido. As indisponíveis ficam em
 * "Ocultas (N)", com o motivo, e também podem ser escolhidas. "Conectar" abre o passo a passo (`add`) e fica sempre à
 * vista. Ao abrir, a lista é renovada para os pontos refletirem o agora.
 */
@Component({
  selector: 'app-tv-switcher',
  imports: [NgTemplateOutlet, ReceivedFrom, StatusDot, TvIcon],
  host: { '(focusout)': 'onFocusOut($event)' },
  templateUrl: './tv-switcher.html',
  styleUrl: './tv-switcher.css',
})
export class TvSwitcher {
  private readonly store = inject(TvStore);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly session = inject(SessionState);
  private readonly access = inject(TvAccess);
  private readonly phones = inject(PhoneTvs);
  protected readonly prefs = inject(TvPrefs);
  private readonly injector = inject(Injector);
  protected readonly nameMax = TV_NAME_MAX;
  /** O campo do apelido da TV em uso está aberto. */
  protected readonly currentId = computed(() => this.store.selectedTv()?.id ?? null);
  /** O campo fecha quando a TV em uso muda (a lista renovada pode trocá-la). */
  protected readonly renaming = linkedSignal<string | null, boolean>({
    source: this.currentId,
    computation: () => false,
  });
  /** O texto do campo, sem aparar: o que a pessoa digita não é reescrito (o espaço no fim e o cursor ficam). */
  protected readonly draft = signal('');
  private destroyed = false;
  /** The list, with what this phone tells of the TVs it controls and their PC does not reach. */
  private readonly list = computed(() => {
    const reached = this.phones.reached();
    const all = oneOfEach(this.store.tvs() ?? [], (phone, pc) => this.usesPhone(phone, pc));
    return all.map((tv) =>
      controllableTv(tv) || tv.appOnly || !this.phones.controls(tv.id)
        ? tv
        : { ...tv, appOnly: true, ...reached[tv.id] },
    );
  });
  protected readonly tvs = computed(() =>
    this.list().filter((tv) => controllableTv(tv) || tv.id === this.currentId()),
  );
  /** As TVs indisponíveis (menos a que está em uso, que fica na lista de cima). */
  protected readonly hidden = computed(() =>
    this.list().filter((tv) => !controllableTv(tv) && tv.id !== this.currentId()),
  );
  protected readonly hiddenOpen = signal(false);
  protected readonly hardware = tvHardware;
  /** "Conectar" is here only where the step by step opens. */
  readonly connects = input(true);
  /** This account may connect a TV. */
  protected readonly entry = inject(TvOwnPcs).entry;
  /** O apelido do administrador vale para todos; o das outras contas, só para elas. */
  protected readonly owner = computed(() => this.session.role() === 'owner');

  /** Rastreia qual elemento tinha foco antes da atualização da lista. */
  private readonly lastFocused = signal<FocusTarget | null>(null);

  /** A pessoa escolheu uma TV (a página troca e fecha a folha). */
  readonly pick = output<string>();
  /** A pessoa quer conectar uma TV nova (a página abre o passo a passo). */
  readonly add = output<void>();

  constructor() {
    // Antes da lista: é ela que faz a pergunta que a pessoa tinha fechado voltar.
    const listClosed = inject(PhoneTvAccount).listOpened();
    void this.store.refreshTvs();
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      listClosed();
      // A folha fechou com o apelido ainda esperando a digitação parar: ele vai agora.
      this.prefs.flush();
    });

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
    (element ?? find('.ui-btn.add') ?? find('button.ui-row'))?.focus();
  }

  /** Of two records of the same TV, the one in use; otherwise the phone goes first, unless only the PC reaches the TV. */
  private usesPhone(phone: TvSummary, pc: TvSummary): boolean {
    const current = this.currentId();
    if (current === phone.id || current === pc.id) return current === phone.id;
    const paired = this.phones.find(phone.id);
    return !!paired && (!paired.tried || paired.status.reachable || !controllableTv(pc));
  }

  /** The name is the one of the record of the phone: what is typed here would not show. */
  protected named(tv: TvSummary): boolean {
    return phoneRecord(tv, this.store.tvs() ?? []) !== undefined;
  }

  protected label(tv: TvSummary): string {
    // A regra do topo do controle em todas as linhas: o apelido de agora na TV em uso; nas outras, o guardado delas.
    const inUse = tv.id === this.currentId() && !this.named(tv);
    const nickname = inUse ? this.prefs.name() : this.prefs.nameOf(tv);
    const all = this.store.tvs() ?? [];
    const short = nickname || tvShortName(tv, all);
    // The short name only tells apart the TVs that can be controlled: two equal ones here use the standard name.
    const same = all.some(
      (other) =>
        other.id !== tv.id && tvShortName(other, all).toLowerCase() === short.toLowerCase(),
    );
    return same && !nickname && tv.id !== this.currentId()
      ? tv.standardName?.trim() || short
      : short;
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

  protected hiddenInfo(tv: TvSummary): TvHiddenInfo {
    const pairs = this.access.control() && this.phones.pairs(tv.kind);
    return hiddenInfo(tv, pairs, this.phones.find(tv.id)?.status);
  }

  /** O que aconteceu e o que fazer, para a TV em uso que não está disponível (nulo quando está tudo certo). */
  protected problem(tv: TvSummary): TvHiddenInfo | null {
    return controllableTv(tv) ? null : this.hiddenInfo(tv);
  }

  /** Tocar na TV em uso abre o apelido logo abaixo dela; tocar em outra troca para ela. */
  protected tap(tv: TvSummary): void {
    if (tv.id !== this.currentId()) {
      this.pick.emit(tv.id);
      return;
    }
    const opening = !this.renaming();
    if (opening) this.draft.set(this.prefs.rawName());
    else this.prefs.flush();
    this.renaming.set(opening);
    if (opening)
      afterNextRender(
        () => {
          const root = this.elementRef.nativeElement;
          // The field is still inside a strip that grows: scrolling now would shift what the strip cuts.
          root.querySelector<HTMLElement>('#tv-switcher-name')?.focus({ preventScroll: true });
          this.reveal(root.querySelector('.about'));
        },
        { injector: this.injector },
      );
  }

  /** Scrolls the area that opened into view once it has its full height. */
  private reveal(area: Element | null): void {
    const moving = area?.closest('.ui-collapse')?.getAnimations?.() ?? [];
    void Promise.allSettled(moving.map((animation) => animation.finished)).then(() =>
      area?.scrollIntoView?.({ block: 'nearest', behavior: moving.length ? 'smooth' : 'auto' }),
    );
  }

  /** Enter fecha o campo e devolve o foco à linha da TV (o campo some e o foco não pode cair no fundo). */
  protected closeRename(event: Event): void {
    // The same key would press the row that gets the focus, and open the field again.
    event.preventDefault();
    this.elementRef.nativeElement
      .querySelector<HTMLElement>('button.ui-row[aria-current="true"]')
      ?.focus();
    this.renaming.set(false);
    this.prefs.flush();
  }

  /** Guarda o apelido (o administrador muda o de todos, a conta convidada só o dela; vazio volta ao nome padrão). */
  protected rename(text: string): void {
    this.draft.set(text);
    this.prefs.set({ name: text });
  }

  protected resetName(field: HTMLInputElement): void {
    this.prefs.set({ name: '' });
    this.draft.set('');
    field.value = '';
    field.focus();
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

  /** The state in words: the dot is only a drawing. */
  protected readonly stateText = pickerState;

  /** Another TV, ready: the line tells who shared it and until when. For the TV in use that is in the area it opens. */
  protected tellsOwner(tv: TvSummary): boolean {
    return (
      !!tv.sharedBy &&
      tv.id !== this.currentId() &&
      controllableTv(tv) &&
      this.phase(tv) === 'connected'
    );
  }
}
