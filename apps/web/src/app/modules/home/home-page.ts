import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  afterNextRender,
  effect,
  inject,
  Injector,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { canUseModule } from '../../core/auth/guest-home';
import { BrandState, brandStateOfTone } from '../../core/brand/brand-state';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { ModulePrefs, WidgetPref } from '../../core/modules/module-prefs';
import { ModuleDefinition, ModuleRegistry, ModuleStatus } from '../../core/modules/module-registry';
import { PcAvailability } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatusPort } from '../../core/status/home-status.port';
import { ClockService } from '../../core/time/clock.service';
import { BrandGear } from '../../shared/ui/brand-gear';
import { TvIcon } from '../../shared/ui/tv-icon';
import { BrandStateMark } from '../../shared/ui/brand-state-mark';
import { VersionLine } from '../../core/version/version-line';
import { HOME_CARD_CONTROLS } from './home-card-controls';
import { cardStateOf } from './home-card-state';
import { HomeCard, HomeDeck, OWN_GESTURES } from './home-deck';
import { devicesLabel } from './home-devices-label';
import { HomeEditSheet } from './home-edit-sheet';
import { HomeGlyph } from './home-glyph';
import { HomeHero } from './home-hero';
import { CardList, CardPlace, HomeLastCard, placeIn } from './home-last-card';
import { HomeBarItem, HomeBarOrder, HomeModuleBar } from './home-module-bar';
import { HomePcCard } from './home-pc-card';

type ChipTone = 'ok' | 'warn' | 'connecting';
type DayPart = 'morning' | 'afternoon' | 'evening';

interface InfoChip {
  readonly id: string;
  readonly label: string;
  readonly tone: ChipTone;
}

/** O cartão fixo que leva a conectar o primeiro PC; não faz parte da escolha da pessoa. */
const CONNECT_PC = 'connect-pc';
const CURRENT_ICON = 'app-home-module-bar [aria-current="true"]';

/** O que a Início sabe de um módulo agora; `pending` é o cartão do PC antes de a API (ou a lembrança da conta) dizer. */
type CardState = ModuleStatus | 'pending';

/** Parte do dia: manhã até 11h59, tarde até 17h59, noite no resto (a mesma régua da saudação). */
export function dayPartFor(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  return 'evening';
}

/** Só o primeiro nome, para a saudação ("Neemias Cormino Manso" vira "Neemias"); `null` se não há nome. */
export function firstNameOf(name: string | null): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

/** Saudação pela hora do dia: manhã até 11h59, tarde até 17h59, noite no resto. */
export function greetingFor(hour: number): string {
  switch (dayPartFor(hour)) {
    case 'morning':
      return $localize`:@@home.greeting.morning:Bom dia`;
    case 'afternoon':
      return $localize`:@@home.greeting.afternoon:Boa tarde`;
    default:
      return $localize`:@@home.greeting.evening:Boa noite`;
  }
}

/**
 * Início: saudação com a data, estado discreto do agente, um cartão grande por vez e, embaixo, a barra com todos os
 * módulos. A barra, o gesto no cartão e as setas trocam o cartão; segurar um ícone e arrastar muda a ordem, e "Ordenar"
 * abre a folha que também mostra e esconde.
 */
@Component({
  selector: 'app-home-page',
  imports: [
    VersionLine,
    RouterLink,
    BrandGear,
    TvIcon,
    BrandStateMark,
    HomeDeck,
    HomeGlyph,
    HomeHero,
    HomeEditSheet,
    HomeModuleBar,
  ],
  templateUrl: './home-page.html',
  styleUrl: './home-page.css',
  host: { '(document:keydown)': 'key($event)' },
})
export class HomePage {
  private readonly clock = inject(ClockService);
  private readonly statusPort = inject(HomeStatusPort);
  private readonly status = this.statusPort.status;
  protected readonly loading = this.statusPort.loading;
  private readonly prefs = inject(ModulePrefs);
  private readonly session = inject(SessionState);
  private readonly pcCard = inject(HomePcCard);
  private readonly pc = inject(PcAvailability);
  private readonly connectivity = inject(ConnectivityService);
  private readonly climate = inject(ClimateAvailability);
  private readonly lastCard = inject(HomeLastCard);
  private readonly controls = inject(HOME_CARD_CONTROLS);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly registry = inject(ModuleRegistry);

  private readonly editButton = viewChild<ElementRef<HTMLButtonElement>>('editButton');

  constructor() {
    // O estado da casa só é consultado enquanto a Início está na tela: o acompanhamento acaba com o componente.
    inject(DestroyRef).onDestroy(this.statusPort.watch());
    // O cartão do Controle do PC só deixa de ser "Em Breve" quando a casa tem um computador com o controle ligado. Só quem
    // pode usar o módulo pergunta: para as outras contas a API recusaria, e o cartão segue como planejado. Quem ganha a
    // permissão depois (a lista chega com a sessão) também pergunta, na hora.
    effect(() => {
      if (this.canUsePc()) untracked(() => void this.pcCard.refresh());
      else untracked(() => this.pcCard.forget());
    });
    // O cartão do Ar só existe com o módulo ligado na API; a resposta vale o dia todo, então quase toda abertura não pergunta.
    effect(() => {
      const account = this.session.accountId();
      if (account && this.session.isAuthenticated() && this.canUse('climate'))
        untracked(() => void this.climate.ask());
    });
    // A card may go away by itself, with the focus in it: the card that comes to the front takes it. Runs before the cards
    // are drawn again, while the focus is still there.
    effect(() => {
      const ids = new Set(this.cards().map((card) => card.id));
      untracked(() => {
        const active = this.host.ownerDocument.activeElement;
        const card = active?.closest<HTMLElement>('article[data-module]');
        if (!card || !this.host.contains(card) || ids.has(card.dataset['module']!)) return;
        afterNextRender(() => this.focusFirst(['article.current .card-link', CURRENT_ICON]), {
          injector: this.injector,
        });
      });
    });
  }

  protected readonly editing = signal(false);
  private readonly canUsePc = computed(() => this.canUse('pc'));
  /**
   * Os módulos da Início: os que já funcionam primeiro (cada grupo na ordem que a pessoa escolheu) e, depois, só os "em breve"
   * que o administrador liberou para a Início. Quem ainda não se sabe como está (o PC, antes da primeira resposta) fica de
   * fora: assim o cartão nunca nasce com uma cara e muda para outra.
   *
   * Quando a conta pode usar o Controle do PC mas ainda não tem computador, o cartão "Conectar o PC" aparece no topo,
   * antes dos demais módulos.
   */
  protected readonly widgets = computed(() => {
    const visible = this.prefs
      .visible()
      .filter((widget) => this.canSeeModule(widget.definition.id));
    const active = visible.filter((widget) => this.stateOf(widget.definition) === 'available');
    const modules = [...active, ...visible.filter((widget) => !active.includes(widget))];

    if (this.showConnectPcCard()) {
      const connectPcWidget = {
        definition: {
          id: CONNECT_PC,
          title: $localize`:@@home.connect-pc.title:Conectar o PC`,
          description: $localize`:@@home.connect-pc.description:Primeiro passo para usar o PC`,
          actionLabel: $localize`:@@home.connect-pc.action:Abrir Guia`,
          icon: 'desktop' as const,
          // A mesma página de conexão que o botão "Conectar o PC" da aba PC abre (passos e download do conector).
          route: '/conectar',
          status: 'available' as const,
          defaultSize: 'small' as const,
        } satisfies ModuleDefinition,
        size: 'small' as const,
      };
      return [connectPcWidget, ...modules];
    }
    return modules;
  });

  /** O que cada cartão desenha. O estado só entra quando o app o sabe de verdade (ver `cardStateOf`). */
  protected readonly cards = computed<readonly HomeCard[]>(() => {
    const status = this.status();
    return this.widgets().map(({ definition }) => {
      const connect = definition.id === CONNECT_PC;
      const path = this.pathOf(definition);
      // Sem rede ninguém sabe do PC agora: os controles do cartão dele dizem isso, e a linha do estado não os contradiz.
      const told = path && (definition.id !== 'pc' || this.connectivity.online());
      return {
        id: definition.id,
        title: definition.title,
        icon: definition.icon,
        path,
        openLabel:
          (connect && definition.actionLabel) ||
          $localize`:@@home.open-module:Abrir ${definition.title}:title:`,
        soon: this.stateOf(definition) === 'soon',
        note: connect ? this.nearbyNote() : null,
        state: told ? cardStateOf(definition.id, status, this.pc.status()) : null,
        // The controls that live in another module say how it is; the ones of the PC are of the home, which says it for them.
        stateInControls: definition.id !== 'pc',
        about: connect ? null : definition.description,
        controls: (path && this.controls[definition.id]) || null,
      };
    });
  });

  /** Os ícones da barra. Os prontos vêm sempre antes dos "em breve", então cada um só troca de lugar dentro do grupo. */
  protected readonly barItems = computed<readonly HomeBarItem[]>(() => {
    const items = this.cards().map(({ id, title, icon, path, state }) => ({
      id,
      title,
      icon,
      planned: !path,
      state,
      group: id === CONNECT_PC ? null : this.isActive(id) ? 'active' : 'planned',
    }));
    // The PC before its first answer: no icon yet, but its place is kept, so the others do not move when it comes.
    const visible = this.prefs.visible().map(({ definition }) => definition);
    const at = visible.findIndex((module) => this.stateOf(module) === 'pending');
    if (at < 0) return items;
    const { id, title, icon } = visible[at];
    const before = new Set(visible.slice(0, at).map((module) => module.id));
    const place = items.filter((item) => item.group === 'active' && before.has(item.id)).length;
    const room = { id, title, icon, planned: false, state: null, group: 'active', waiting: true };
    return [...items.slice(0, place), room, ...items.slice(place)];
  });

  /**
   * A dica de segurar um ícone: só com dois módulos que podem trocar de lugar e enquanto a ordem é a do catálogo. Quem já tem
   * uma ordem sua sabe mudar, e a linha fica só com "Ordenar".
   */
  protected readonly teachesOrder = computed(() => {
    const catalogue = this.registry.modules.map(({ id }) => id).join();
    if (
      this.prefs
        .widgets()
        .map(({ id }) => id)
        .join() !== catalogue
    )
      return false;
    const groups = this.barItems().flatMap(({ group }) => group ?? []);
    return new Set(groups).size < groups.length;
  });

  /** O cartão atual: o usado por último neste aparelho; se ele saiu da lista, o que vinha depois dele. */
  private readonly place = linkedSignal<CardList, CardPlace>({
    source: () => ({
      account: this.session.accountId(),
      ids: this.widgets().map(({ definition }) => definition.id),
    }),
    computation: (list, before) => placeIn(list, before, this.lastCard.read(list.account)),
  });
  protected readonly current = computed(() => this.place().id);

  /** O que o leitor de tela ouve: o cartão que chegou ou o lugar novo de um módulo. */
  protected readonly said = signal('');

  /** A folha de edição também não revela nem altera módulos fora do acesso da conta. */
  protected readonly allWidgets = computed(() => {
    const widgets = this.prefs.widgets().filter((widget) => this.canSeeModule(widget.id));
    const active = widgets.filter((widget) => this.isActive(widget.id));
    return [...active, ...widgets.filter((widget) => !active.includes(widget))];
  });
  /** Os módulos da folha que ainda são "em breve" (o ícone fica cinza, como no cartão). */
  protected readonly plannedIds = computed(
    () =>
      new Set(
        this.registry.modules
          .filter((module) => this.stateOf(module) !== 'available')
          .map((module) => module.id),
      ),
  );

  protected readonly dayPart = computed(() => dayPartFor(this.clock.now().getHours()));

  /** Mostra o cartão "Conectar o PC" no topo quando a conta pode usar o módulo mas ainda não tem computador pareado. */
  protected readonly showConnectPcCard = computed(() => {
    if (!this.canUsePc()) return false;
    const available = this.pcCard.available();
    // Só aparece quando a leitura terminou e disse que NÃO há computador (false).
    // Enquanto a leitura está em andamento (null) ou já há computador (true), não mostra.
    return available === false;
  });

  /**
   * Sem PC próprio, mas com o PC de outra conta na mesma rede (a segunda pessoa da casa): o cartão "Conectar o PC" diz de quem é o
   * PC e o que fazer, em vez de só levar ao guia de instalação (que serve para conectar um PC dela). `null` sem PC por perto.
   */
  protected readonly nearbyNote = computed<string | null>(() => {
    const [first] = this.pcCard.nearby();
    return first
      ? $localize`:@@home.connect-pc.nearby:${first}:name: está nesta rede, mas é de outra conta. Peça a quem o conectou para liberar o acesso, ou conecte um PC seu.`
      : null;
  });

  protected readonly greeting = computed(() => {
    const base = greetingFor(this.clock.now().getHours());
    const name = firstNameOf(this.status().userName);
    return name ? `${base}, ${name}` : base;
  });

  protected readonly dateLabel = computed(() =>
    new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(
      this.clock.now(),
    ),
  );

  /**
   * Estado curto dos PCs e TVs DESTA conta: sem nenhum não há ponto (nem reserva de espaço que sugira um computador
   * pareado). Enquanto não se sabe (leitura em andamento, sessão a confirmar) ele fica no lugar, com a cara de "conectando".
   */
  protected readonly agentIndicator = computed<InfoChip | null>(() => {
    const status = this.status();
    if (status.agentLinked === false) return null;
    const waiting = status.agent === 'unknown' && (this.loading() || !status.serviceDown);
    const tone = status.agent === 'online' ? 'ok' : waiting ? 'connecting' : 'warn';
    return { id: 'agent', label: devicesLabel(status), tone };
  });

  /** Sem resposta do serviço, o app segue tentando sozinho: setas vermelhas girando, e não o selo vermelho parado. */
  protected readonly agentState = computed<BrandState>(() => {
    const { agent, serviceDown } = this.status();
    return serviceDown && agent !== 'online'
      ? 'reconnecting'
      : brandStateOfTone(this.agentIndicator()?.tone);
  });

  /** The icon is for who uses the TVs or a PC, owner or guest: it only tells about what that account can use. */
  protected readonly canSeeAgent = computed(
    () => this.canSeeModule('tv') || this.canSeeModule('pc'),
  );

  /** O cartão passa a ser o atual e o aparelho lembra dele. */
  protected use(id: string): void {
    this.place.set({ id, used: true });
    this.lastCard.write(this.session.accountId(), id);
  }

  protected bring(id: string): void {
    if (id === this.current()) return;
    const focused = this.focusPlace();
    this.use(id);
    const at = this.cards().findIndex((card) => card.id === id);
    const title = this.cards()[at]?.title;
    this.said.set(
      $localize`:@@home.said.card:${title}:title:, ${at + 1}:place: de ${this.cards().length}:total:`,
    );
    // O cartão que sai fica inerte e a seta pode sumir na ponta: o foco acompanha o cartão novo.
    if (focused) {
      afterNextRender(() => this.focusFirst(focused), {
        injector: this.injector,
      });
    }
  }

  /** Setas do teclado: o cartão do lado, em qualquer ponto da Início que não use as setas. */
  protected key(event: KeyboardEvent): void {
    if (event.defaultPrevented || this.editing()) return;
    if ((event.target as Element).closest?.(OWN_GESTURES)) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const target = event.target as Node;
    if (!delta || (target !== this.host.ownerDocument.body && !this.host.contains(target))) return;
    const ids = this.cards().map((card) => card.id);
    const next = ids[ids.indexOf(this.current() ?? '') + delta];
    if (next === undefined) return;
    event.preventDefault();
    this.bring(next);
  }

  /** A ordem nova da barra, com a mesma gravação da folha; o cartão atual continua o atual. */
  protected order({ ids, moved }: HomeBarOrder): void {
    this.keepCurrent();
    const known = new Map(this.prefs.widgets().map((pref) => [pref.id, pref]));
    this.applyEdit(ids.flatMap((id) => known.get(id) ?? []));
    const title = this.cards().find((card) => card.id === moved)?.title;
    const place = ids.indexOf(moved) + 1;
    this.said.set(
      $localize`:@@home.said.order:${title}:title:, posição ${place}:place: de ${ids.length}:total:`,
    );
  }

  protected openEditor(): void {
    this.keepCurrent();
    this.editing.set(true);
  }

  protected applyEdit(next: readonly WidgetPref[]): void {
    // A folha só traz parte dos módulos: os demais ficam no lugar e como estavam, porque `apply` troca a lista inteira.
    const listed = new Set(next.map((pref) => pref.id));
    let taken = 0;
    this.prefs.apply(
      this.prefs.widgets().map((pref) => (listed.has(pref.id) ? next[taken++] : pref)),
    );
  }

  protected closeEditor(): void {
    this.editing.set(false);
    // O diálogo some do DOM; devolve o foco para quem o abriu.
    queueMicrotask(() => this.editButton()?.nativeElement.focus());
  }

  /** O estado do cartão: o do catálogo, exceto o do PC, que depende da conta (ver `HomePcCard`). */
  protected stateOf(module: ModuleDefinition): CardState {
    if (module.liveWith !== 'pc-agent') return this.registry.statusOf(module);
    if (!this.canUsePc()) return 'soon';
    const available = this.pcCard.available();
    return available === null ? 'pending' : available ? 'available' : 'soon';
  }

  /** Caminho do cartão, ou `null` quando ele não abre nada (planejado) ou ainda não se sabe. */
  protected pathOf(module: ModuleDefinition): string | null {
    if (this.stateOf(module) !== 'available') return null;
    return module.route ?? (module.slug ? `/${module.slug}` : null);
  }

  /** Mudar a ordem não troca o cartão que está na tela, mesmo que ninguém o tenha escolhido ainda. */
  private keepCurrent(): void {
    const id = this.current();
    if (id !== null) this.place.set({ id, used: true });
  }

  /** De onde o foco vai sair com a troca do cartão, e para onde ele vai; `null` quando ele pode ficar onde está. */
  private focusPlace(): readonly string[] | null {
    const active = this.host.ownerDocument.activeElement;
    if (!active || !this.host.contains(active)) return null;
    if (active.closest('app-home-module-bar')) return [CURRENT_ICON];
    if (active.closest('app-home-deck')) {
      const arrow = active.closest('.arrow');
      if (!arrow) return ['article.current .card-link', CURRENT_ICON];
      return [arrow.classList.contains('next') ? '.arrow.next' : '.arrow.previous', '.arrow'];
    }
    return null;
  }

  private focusFirst(places: readonly string[]): void {
    for (const place of places) {
      const element = this.host.querySelector<HTMLElement>(place);
      if (element) return element.focus();
    }
  }

  private canUse(id: string): boolean {
    return canUseModule(this.session.role(), this.session.knownPermissions(), id);
  }

  private isActive(id: string): boolean {
    const module = this.registry.find(id);
    return module !== undefined && this.stateOf(module) === 'available';
  }

  /**
   * O que a conta vê: o módulo ainda sem estado conhecido, ou desligado na API, nunca; o "em breve" só quando o
   * administrador o liberou; o que já funciona, para o dono sempre e para o convidado quando as permissões dele trazem o módulo.
   */
  private canSeeModule(id: string): boolean {
    const module = this.registry.find(id);
    if (!module) return false;
    const state = this.stateOf(module);
    if (state === 'pending' || state === 'off') return false;
    if (state === 'soon') return this.prefs.soonVisible().includes(id);
    if (!this.session.isGuest()) return true;
    const permissions = this.session.knownPermissions();
    return permissions !== null && canUseModule('guest', permissions, id);
  }
}
