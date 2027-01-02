import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppHandover } from '../../../core/native/app-handover/app-handover.service';
import { isAndroid } from '../../../core/pwa/install-env';
import { ANDROID_GUIDE } from '../../../core/pwa/install-guides';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { SessionState } from '../../../core/session/session-state';
import { AddFoundTv, PHONE_PC } from '../data/tv-add-api';
import { addNoListText, addScanText } from '../data/tv-add-failure';
import {
  ADD_KIND_ACCEPT,
  ADD_SCREENS,
  ADD_WAIT_MS,
  ALLOW_SECONDS,
  AddStep,
  TvAddFlowState,
} from '../data/tv-add-flow';
import { TvShareApi } from '../data/tv-share-api';
import { TvStore } from '../data/tv-store';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { AddScene, TvAddScene } from './tv-add-scene';
import { TvAddWay } from './tv-add-way';
import { TvCodeBoxes } from './tv-code-boxes';
import { FOUND_CARDS_MAX, FoundTvPick, TvFoundList } from './tv-found-list';
import { TvPeopleList } from './tv-people-list';

/** What the person sees: a step of the flow, with its phases and the ways it may stop told apart. */
type AddView =
  | 'search'
  | 'no-way'
  | 'found'
  | 'none'
  | 'all'
  | 'swap'
  | 'link'
  | 'allow'
  | 'code'
  | 'expired'
  | 'trouble'
  | 'done'
  | 'people';

/** The big TV of the drawing: its width, and where its middle is from the top of the scene. */
const BIG_TV_WIDTH = 262;
const BIG_TV_MIDDLE = 95;

/**
 * The way to the Android app, only on an Android device: the button opens the app where the browser can, and the install page
 * is what a browser without the app shows in its place.
 */
@Component({
  selector: 'app-tv-get-app',
  imports: [RouterLink],
  template: `
    @if (android) {
      @if (handover.supported) {
        <button type="button" class="ui-btn primary" (click)="open()" i18n="@@tv.get-app.open">
          Abrir ou baixar o app
        </button>
      } @else {
        <a class="ui-btn primary" routerLink="/instalar">{{ label }}</a>
      }
    }
  `,
  styles: ':host { display: contents; }',
})
export class TvGetApp {
  protected readonly handover = inject(AppHandover);
  protected readonly android = isAndroid(inject(INSTALL_ENV));
  protected readonly label = ANDROID_GUIDE.download.label;

  protected open(): void {
    this.handover.openScreen('/tv', '/instalar');
  }
}

/**
 * "Conectar nova TV" dentro do controle (vai num `TvPanel`), em três telas: abre já procurando, a pessoa toca na TV, aceita
 * nela e pronto. Só a tela: o passo a passo fica em `TvAddFlowState`, um por painel aberto. A cada passo novo o foco vai ao
 * título dele; dentro do passo, quando o que tinha o foco some (o botão tocado, o aviso que acabou), o foco vai ao que
 * entrou no lugar (`data-focus`) ou ao título. "Abrir o controle" espera a TV nova virar a do controle e avisa a página
 * (`finished`) para fechar o painel. Antes disso, com a TV já em uso, o administrador que tem outras pessoas pode dizer quem
 * mais a usa (`people`), ou pular com um toque; `dismissed` pede para fechar sem ter conectado nada.
 */
@Component({
  selector: 'app-tv-add-flow',
  imports: [
    RouterLink,
    TvAddScene,
    TvAddWay,
    TvCodeBoxes,
    TvFoundList,
    TvGetApp,
    TvIcon,
    TvPeopleList,
  ],
  providers: [TvAddFlowState],
  templateUrl: './tv-add-flow.html',
  styleUrls: ['../../../shared/ui/tv-drawing.css', './tv-cards.css', './tv-add-flow.css'],
  host: { '[class.many]': 'many()' },
})
export class TvAddFlow implements OnInit {
  protected readonly flow = inject(TvAddFlowState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly session = inject(SessionState);
  private readonly share = inject(TvShareApi);
  private readonly store = inject(TvStore);
  private readonly drawing = viewChild.required(TvAddScene, { read: ElementRef });

  /** Quantos segundos o "Permitir" da Samsung espera (os testes encurtam). */
  readonly allowSeconds = input(ALLOW_SECONDS);
  /** Quanto cada pedido do passo a passo espera antes de desistir (os testes encurtam). */
  readonly stepWaitMs = input(ADD_WAIT_MS);
  /** The TV to choose again: the search starts by its PC. */
  readonly forTv = input<string>();
  readonly finished = output<void>();
  readonly dismissed = output<void>();

  protected readonly screens = Array.from({ length: ADD_SCREENS }, (_, at) => at + 1);
  protected readonly names = [
    $localize`:@@tv.add.done.name-living:Sala`,
    $localize`:@@tv.add.done.name-bedroom:Quarto`,
    $localize`:@@tv.add.done.name-kitchen:Cozinha`,
  ];
  /** "Abrir o controle" já foi tocado: o botão fica desligado até o painel sair (a saída anima, e um segundo toque não repete). */
  protected readonly finishing = signal(false);
  /** "Abrir o controle" não guardou o apelido digitado: o passo segue aberto, com o texto e o mesmo botão. */
  protected readonly nameFailed = signal(false);
  /** The new TV, while the last step asks who else uses it. */
  protected readonly peopleOf = signal<string | null>(null);
  /** Somebody else has an account. Read while the TV gets its name; until the answer comes the step is skipped. */
  private readonly hasPeople = signal(false);
  /** The TV of the control when the flow opened: the last step is only about another one. */
  private readonly oldTv = this.store.selectedTv()?.id;
  /** Where the big TV grows from: the place of the one that was touched. */
  protected readonly from = signal<string | null>(null);

  protected readonly view = computed<AddView>(() => {
    const flow = this.flow;
    if (this.peopleOf()) return 'people';
    switch (flow.step()) {
      case 'scan':
        if (flow.noWay()) return 'no-way';
        return flow.pcsFailed() || (flow.scanStatus() ?? 'ok') !== 'ok' ? 'trouble' : 'search';
      case 'found':
        return flow.allConnected() ? 'all' : flow.found().length > 0 ? 'found' : 'none';
      case 'accept':
        return this.acceptView();
      default:
        return flow.step() as 'swap' | 'done';
    }
  });

  /** The found TVs. Within one search, those already shown keep their place and a late one goes to the end. */
  protected readonly found = linkedSignal<
    { searching: boolean; list: readonly AddFoundTv[] },
    readonly AddFoundTv[]
  >({
    source: () => ({ searching: this.flow.step() === 'scan', list: this.flow.found() }),
    computation: ({ searching, list }, before) => {
      if (searching) return [];
      const shown = (before?.value ?? []).flatMap(
        (old) => list.find((tv) => tv.id === old.id) ?? [],
      );
      return [...shown, ...list.filter((tv) => !shown.includes(tv))];
    },
  });
  /** More TVs than fit side by side: a list. */
  protected readonly many = computed(
    () => this.view() === 'found' && this.found().length > FOUND_CARDS_MAX,
  );
  /** The list took the place of the cards of the same search. */
  protected readonly fromCards = signal(false);

  /** Why the flow stopped, and what the main button does about it. */
  protected readonly trouble = computed(() => {
    const flow = this.flow;
    if (flow.step() === 'scan') {
      if (flow.pcsFailed()) return { ...addNoListText(), go: 'open' as const };
      const text = addScanText(flow.scanStatus() ?? 'failed', flow.byPhone());
      return { ...text, go: 'scan' as const };
    }
    const failure = flow.failure();
    const go =
      failure === 'permission'
        ? ('leave' as const)
        : failure === 'taken'
          ? ('back' as const)
          : failure === 'gone'
            ? ('scan' as const)
            : ('accept' as const);
    return { ...flow.failureText(), go };
  });

  /** The other way to offer when the search failed or the PC cannot take the TV. */
  protected readonly other = computed(() => {
    const { go } = this.trouble();
    return this.flow.step() === 'scan' || go === 'back' ? this.flow.otherWay() : null;
  });
  protected readonly otherIsPhone = computed(() => this.other()?.slug === PHONE_PC);

  /** A PC shared with the account that already controls a TV: named when no way is left. */
  protected readonly usedPc = computed(() =>
    (this.flow.pcs() ?? []).find((pc) => pc.shared && this.flow.pcState(pc) === 'taken'),
  );

  protected readonly scene = computed<AddScene>(() => {
    const view = this.view();
    switch (view) {
      case 'no-way':
        return 'search';
      case 'none':
      case 'expired':
        return 'off';
      case 'trouble':
        return this.troubleScene();
      case 'people':
        // Sem desenho: o lugar é da lista.
        return 'done';
      default:
        return view;
    }
  });
  /** Something is under way, with no button to press. */
  protected readonly waits = computed(() => {
    const view = this.view();
    return (
      ['search', 'link', 'allow'].includes(view) ||
      (view === 'code' && this.flow.phase() === 'asking')
    );
  });
  /** The drawing of who searches: this phone, or the phone the app would run on. */
  protected readonly drawsPhone = computed(() =>
    this.view() === 'no-way' ? this.flow.android : this.flow.byPhone(),
  );
  protected readonly left = computed(() =>
    this.flow.phase() === 'waiting' ? this.flow.left() / this.allowSeconds() : 1,
  );

  constructor() {
    effect(() => (this.flow.allowSeconds = this.allowSeconds()));
    effect(() => (this.flow.waitMs = this.stepWaitMs()));
    effect(() => {
      if (this.flow.step() === 'done' && this.session.role() === 'owner') {
        this.share.hasPeople().then(
          (has) => this.hasPeople.set(has),
          () => undefined,
        );
      }
    });
    effect(() => {
      const many = this.many();
      if (this.view() !== 'found') this.fromCards.set(false);
      else if (!many) this.fromCards.set(true);
      this.found();
      // Runs before the screen changes: the card with the focus is still there, in the place its row will have.
      const at = many ? this.buttons('.card').findIndex((card) => card.matches(':focus')) : -1;
      if (at < 0) return;
      afterNextRender(() => this.buttons('app-tv-found-list li button')[at]?.focus(), {
        injector: this.injector,
      });
    });
    // O primeiro passo fica com o foco que o painel deu ao abrir; os seguintes levam o foco ao próprio título.
    let shown: AddStep | null = null;
    effect(() => {
      const step = this.flow.step();
      this.view();
      this.flow.phase();
      this.flow.scanStatus();
      this.flow.canConfirm();
      this.nameFailed();
      const first = shown === null;
      const newStep = step !== shown;
      shown = step;
      if (first) return;
      afterNextRender(() => (newStep ? this.focusTitle() : this.keepFocus()), {
        injector: this.injector,
      });
    });
  }

  /** The search starts once the inputs are set. */
  ngOnInit(): void {
    this.flow.forTv = this.forTv();
    void this.flow.open();
  }

  private acceptView(): AddView {
    const flow = this.flow;
    const how = ADD_KIND_ACCEPT[flow.tv()?.kind ?? 'samsung'];
    switch (flow.phase()) {
      case 'failed':
        return 'trouble';
      case 'expired':
      case 'confirm':
        return 'expired';
      case 'code':
        return 'code';
      case 'waiting':
        return how === 'none' ? 'link' : 'allow';
      case 'asking':
        return how === 'none' || flow.codeOk() ? 'link' : how;
      default:
        return 'link';
    }
  }

  private troubleScene(): AddScene {
    const flow = this.flow;
    if (flow.step() === 'scan') return flow.byPhone() ? 'off' : 'quiet';
    switch (flow.failure()) {
      case 'permission':
        return 'locked';
      case 'taken':
      case 'offline':
      case 'switch':
      case 'unsupported':
        return 'quiet';
      case 'gone':
      case 'standby':
        return 'off';
      default:
        return 'refused';
    }
  }

  /** A TV of the list was touched: it grows from its place while the flow connects it. */
  protected choose(event: Event, tv: AddFoundTv): void {
    const card = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('.tv');
    const small = card?.getBoundingClientRect();
    const scene = (this.drawing() as ElementRef<HTMLElement>).nativeElement.getBoundingClientRect();
    if (card && small) {
      const x = small.left + small.width / 2 - scene.left - scene.width / 2;
      const y = small.top + small.height / 2 - scene.top - BIG_TV_MIDDLE;
      const scale = (card.offsetWidth / BIG_TV_WIDTH).toFixed(2);
      this.from.set(`translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${scale})`);
    }
    void this.flow.choose(tv);
  }

  protected chooseRow({ event, tv }: FoundTvPick): void {
    this.choose(event, tv);
  }

  /** O código completo já segue sozinho para a TV. */
  protected typeCode(event: Event): void {
    const field = event.target as HTMLInputElement;
    field.value = this.flow.typeCode(field.value);
    if (!this.flow.codeOk()) return;
    // The field may still be the same one, never drawn with the code that the flow has just cleared.
    void this.flow.pair(true).then(() => (field.value = this.flow.code()));
  }

  protected typeNickname(event: Event): void {
    this.flow.nickname.set((event.target as HTMLInputElement).value);
  }

  /** The main button of a screen that stopped. */
  protected solve(): void {
    switch (this.trouble().go) {
      case 'open':
        return void this.flow.open();
      case 'accept':
        return void this.flow.accept();
      case 'back':
        return this.flow.back();
      case 'leave':
        return this.dismissed.emit();
      case 'scan':
        // From the accept, the TV left the network of the PC: back to the list and search again.
        if (this.flow.step() === 'accept') this.flow.back();
        return void this.flow.scan();
    }
  }

  /**
   * "Abrir o controle": a TV nova vira a do controle (e leva o apelido) e o painel fecha. Um segundo toque não repete, nem
   * durante a saída do painel; a TV já existe, então uma releitura que falhou também fecha (a lista se acerta na próxima),
   * a não ser que haja um apelido digitado: aí o passo fica aberto para tentar de novo.
   */
  protected async finish(): Promise<void> {
    if (this.finishing()) return;
    this.finishing.set(true);
    this.nameFailed.set(false);
    if (await this.flow.finish().catch(() => true)) {
      const tv = this.store.selectedTv();
      // A API de antes não diz de quem é a TV, só o computador, e só ao dono.
      const own = tv !== null && tv.id !== this.oldTv && (tv.isOwner ?? tv.agentSlug !== null);
      if (own && this.hasPeople()) this.peopleOf.set(tv.id);
      else this.finished.emit();
      return;
    }
    this.nameFailed.set(true);
    this.finishing.set(false);
  }

  private buttons(selector: string): HTMLElement[] {
    return [...this.host.nativeElement.querySelectorAll<HTMLElement>(selector)];
  }

  private focusTitle(): void {
    // Who is choosing another way keeps the menu while the search ends behind it.
    if (this.host.nativeElement.querySelector('[role="menu"]')) return;
    this.host.nativeElement.querySelector<HTMLElement>('.step-title')?.focus();
  }

  /**
   * Dentro do mesmo passo o foco só se mexe se o que o tinha saiu da tela (ou se ele está no título, posto ali por esta
   * tela): vai ao que pede o foco na fase nova (`data-focus`) ou, sem isso, ao título.
   */
  private keepFocus(): void {
    const root = this.host.nativeElement;
    const active = root.ownerDocument.activeElement;
    const lost =
      !active ||
      !active.isConnected ||
      active === root.ownerDocument.body ||
      active.tagName === 'DIALOG' ||
      (root.contains(active) && active.matches('.step-title'));
    if (!lost) return;
    const target = root.querySelector<HTMLElement>('[data-focus]');
    if (target) target.focus();
    else this.focusTitle();
  }
}
