import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import { RoutineRepository } from '../data/routines/routine-repository';
import { SessionRepository } from '../data/sessions/session-repository';
import { TrainingSync } from '../data/sync/training-sync';
import { addDays, civilDateOf, deviceTimeZone, startOfDay } from '../domain/progress/calendar';
import {
  IllustrationPrefetcher,
  illustrationFiles,
} from '../illustrations/illustration-prefetcher';
import { programSummary } from '../routines/program-summary';
import type { RoutineEntry } from '../routines/routine-stats';
import { type TemplateCreated, TemplatesSheet } from '../routines/templates-sheet';
import { TrainingGlyph } from '../shell/training-glyph';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { TrainingSheet } from '../shell/training-sheet';
import { TRAINING_TOUR } from '../tour/training-tour';
import { ProgramSuggestion } from './program-suggestion';
import { RoutinePickerSheet } from './routine-picker-sheet';
import { TodayGlyph } from './today-glyph';
import { TodayStore } from './today-store';
import { ageLabel, shortDayLabel, routineSummary } from './today-text';
import { TodaySkeleton } from './today-skeleton';
import { WeekCalendar } from './week-calendar';

/**
 * A aba Hoje antes (e fora) do treino ao vivo, na versão "começar sem procurar": a semana com meta, sempre no alto,
 * o cartão da rotina do dia com a ação principal ("Iniciar Treino") e os três pontos da configuração no canto, e
 * dois atalhos (o programa da semana e o treino de ontem). Também é onde se continua um treino aberto, se configura a rotina (trocar de ficha, meta, ausência e
 * nota), se começa um treino livre e onde aparecem os avisos que importam (treino aberto em outro aparelho, treino
 * recusado pelo servidor).
 * Lê tudo do banco local: sem rede não há erro, só o que está guardado no aparelho.
 */
@Component({
  selector: 'app-today-home',
  imports: [
    RouterLink,
    TrainingGlyph,
    TodayGlyph,
    RoutinePickerSheet,
    ProgramSuggestion,
    TodaySkeleton,
    TemplatesSheet,
    TrainingSheet,
    WeekCalendar,
  ],
  templateUrl: './today-home.html',
  styleUrls: ['../shell/empty-card.css', './today-home.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // O app instalado volta do segundo plano sem recarregar: ao voltar, a ficha do dia é calculada de novo. Com a tela aberta
  // e visível na virada, quem relê é o temporizador da meia-noite (ver `scheduleDayTurn`).
  host: {
    '[attr.data-day]': 'day()',
    '(document:visibilitychange)': 'refreshDay()',
    '(window:focus)': 'refreshDay()',
    '(window:pageshow)': 'refreshDay()',
  },
})
export class TodayHome {
  protected readonly store = inject(TodayStore);
  private readonly calendar = viewChild(WeekCalendar);
  private readonly sessions = inject(SessionRepository);
  private readonly routines = inject(RoutineRepository);
  private readonly catalog = inject(CatalogRepository);
  private readonly sync = inject(TrainingSync);
  private readonly prefetcher = inject(IllustrationPrefetcher);
  private readonly router = inject(Router);
  protected readonly online = inject(ConnectivityService).online;
  private readonly runtime = inject(QUEUE_RUNTIME);
  private readonly tours = inject(TourService);
  private readonly headerActions = inject(TrainingHeaderActions);
  /** O temporizador da próxima meia-noite local; um só por vez, e some com a tela. */
  private dayTimer: unknown;

  /** O treino abriu (ou já estava aberto): a página mostra o treino ao vivo. */
  readonly started = output<void>();

  /** O conjunto de exercícios cujas figuras já estão todas guardadas no aparelho. */
  private warmedKey = '';
  /**
   * Os conjuntos sendo aquecidos agora (evita duas buscas iguais ao mesmo tempo), cada um com a marca de que foi pedido
   * de novo enquanto a busca corria.
   */
  private readonly warming = new Map<string, boolean>();

  protected readonly pickerOpen = signal(false);
  protected readonly programChoiceOpen = signal(false);
  /** "Comparar Modelos": o programa ativo se compara com os outros e se troca sem sair de Hoje. */
  protected readonly templatesOpen = signal(false);
  private readonly pendingRoutineId = signal<string | null>(null);
  protected readonly starting = signal(false);
  protected readonly confirmingClose = signal(false);
  protected readonly message = signal<{
    readonly text: string;
    readonly tone: 'ok' | 'warn';
  } | null>(null);

  protected readonly freeName = $localize`:@@training.today.free-name:Treino Livre`;
  protected readonly programHeading = $localize`:@@training.today.program-heading:Programa Semanal`;
  protected readonly programSkipLabel = $localize`:@@training.today.program-skip:Seguir sem Programa`;
  protected readonly confirmLabel = $localize`:@@training.today.forgotten-label:Confirmar o encerramento do treino do outro aparelho`;

  protected readonly entry = this.store.selected;
  protected readonly summary = computed(() => {
    const entry = this.entry();
    return entry === undefined ? '' : routineSummary(entry);
  });
  protected readonly catalogMissing = computed(() => this.store.catalogCount() === 0);
  /**
   * The card of the day once it is settled and may start something: a routine, a rest day or no routine yet. `null` while
   * the device or the catalogue is still loading, and with a workout open here or on another device.
   */
  protected readonly day = computed<'routine' | 'rest' | 'empty' | null>(() => {
    const store = this.store;
    if (!store.ready() || !store.homeReady() || store.pullUnknown() || store.firstPullPending())
      return null;
    if (store.active() || store.otherDevice() || !store.catalogCount()) return null;
    if (this.entry()) return 'routine';
    return store.resting() ? 'rest' : 'empty';
  });
  /**
   * Os atalhos aparecem quando a tela já leu o banco local. O programa e o histórico moram no aparelho: só iniciar um
   * treino depende do catálogo, então estes atalhos não esperam por ele.
   */
  protected readonly showLinks = computed(
    () =>
      this.store.ready() &&
      this.store.homeReady() &&
      (this.programRow() !== null || this.previousRow() !== null),
  );
  /** "Treino Livre" e o glossário: só com a rotina do dia na tela, como antes (o descanso e o vazio têm os seus botões). */
  protected readonly showFree = computed(
    () =>
      this.store.ready() &&
      this.store.homeReady() &&
      this.store.active() === undefined &&
      this.store.otherDevice() === undefined &&
      this.entry() !== undefined,
  );
  /**
   * O resumo do programa ativo ("Seg Peito · Ter Costas ..."), o mesmo texto da escolha do programa; `null` sem programa
   * (a sugestão no topo já cobre esse caso) e vazio quando as fichas dele foram apagadas.
   */
  protected readonly programRow = computed<string | null>(() => {
    const programId = this.store.programId();
    if (programId === null) return null;
    const routines = this.store
      .entries()
      .flatMap((entry) =>
        entry.routine.programId === programId
          ? [{ name: entry.routine.name, weekdays: entry.routine.weekdays ?? [] }]
          : [],
      );
    return routines.length === 0 ? '' : programSummary(routines);
  });
  protected readonly previousRow = computed(() => {
    const previous = this.store.previousWorkout();
    if (previous === null) return null;
    return previous.yesterday
      ? {
          title: $localize`:@@training.today.yesterday:Treino de Ontem`,
          sub: $localize`:@@training.today.view-summary:Ver Resumo`,
        }
      : {
          title: $localize`:@@training.today.last-workout:Último Treino`,
          sub: shortDayLabel(new Date(`${previous.dayKey}T12:00:00`).getTime()),
        };
  });
  protected readonly progressText = computed(() => {
    const progress = this.store.activeProgress();
    if (progress === null) return '';
    const done = progress.done;
    const planned = progress.planned;
    return planned > 0
      ? $localize`:@@training.today.running-progress:${done}:done: de ${planned}:planned: séries`
      : done === 1
        ? $localize`:@@training.today.running-one:1 série feita`
        : $localize`:@@training.today.running-many:${done}:done: séries feitas`;
  });
  protected readonly awaitingText = computed(() => {
    const count = this.store.awaitingSets();
    if (count === 0) return '';
    return count === 1
      ? $localize`:@@training.today.awaiting-one:1 série aguardando envio`
      : $localize`:@@training.today.awaiting-many:${count}:count: séries aguardando envio`;
  });
  protected readonly otherAge = computed(() => {
    const other = this.store.otherDevice();
    return other === undefined ? '' : ageLabel(other.ageMs);
  });

  constructor() {
    this.scheduleDayTurn();
    const homeReads = this.store.homeReadRequested.subscribe(() => {
      this.scheduleDayTurn();
      this.calendar()?.refreshDay();
    });
    inject(DestroyRef).onDestroy(() => {
      homeReads.unsubscribe();
      this.runtime.clearTimeout(this.dayTimer);
    });
    // The tour explains this card and what is around it: its line is in the menu while they are drawn.
    afterRenderEffect((onCleanup) => {
      if (this.day() === null) return;
      untracked(() => {
        if (!this.tours.available(TRAINING_TOUR)) return;
        onCleanup(
          this.headerActions.register({
            id: 'tour',
            label: $localize`:@@training.menu.tour:Ver o Tour`,
            onScreen: true,
            unseen: () => this.tours.unfinished(TRAINING_TOUR),
            run: () => this.tours.request(TRAINING_TOUR),
          }),
        );
      });
    });
    // Relê ao abrir e a cada gravação (o fim de um treino muda a rotina do dia e o resumo da semana).
    effect(() => {
      this.sessions.revision();
      this.routines.revision();
      untracked(() => void this.store.loadHome());
    });
    // Com rede, as ilustrações das rotinas ativas vão para o cache: na academia, sem sinal, elas aparecem do mesmo jeito.
    // A rede voltando também dispara: uma busca que caiu no meio é refeita, em vez de ficar esquecida.
    effect(() => {
      const entries = this.store.entries();
      this.online();
      untracked(() => void this.warmIllustrations(entries));
    });
  }

  /**
   * Rearma o temporizador da meia-noite no fuso atual. Só relê as rotinas e a ficha do dia quando a tela está visível.
   */
  protected refreshDay(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.scheduleDayTurn();
      return;
    }
    void this.store.loadHome();
  }

  /**
   * Agenda a releitura para a próxima meia-noite no fuso do aparelho. Sem isto, com Hoje aberta e visível na virada, a
   * ficha de ontem ficaria na tela até um foco, uma gravação ou o primeiro toque em Iniciar.
   */
  private scheduleDayTurn(): void {
    this.runtime.clearTimeout(this.dayTimer);
    const now = this.runtime.now();
    const zone = deviceTimeZone();
    const tomorrow = addDays(civilDateOf(now, zone), 1);
    this.dayTimer = this.runtime.setTimeout(
      () => this.refreshDay(),
      Math.max(1, startOfDay(tomorrow, zone) - now),
    );
  }

  protected async start(routineId: string | null, shownDay?: string): Promise<void> {
    if (this.starting()) return;
    this.starting.set(true);
    this.message.set(null);
    try {
      const outcome = await this.store.start(routineId, shownDay);
      if (outcome === 'started' || outcome === 'resumed') {
        // A página só abre o treino ao vivo com o treino já lido: sem isto ela voltaria a Hoje por um instante.
        await this.store.loadCore();
        this.started.emit();
      } else if (outcome === 'day-changed') {
        this.calendar()?.refreshDay();
        this.message.set({
          tone: 'ok',
          text: $localize`:@@training.today.day-changed:O dia mudou. Confira o treino de hoje.`,
        });
      } else if (outcome === 'blocked') {
        await this.store.loadCore();
      } else if (outcome === 'program-choice') {
        this.pendingRoutineId.set(routineId);
        this.programChoiceOpen.set(true);
      } else {
        this.message.set({
          tone: 'warn',
          text: $localize`:@@training.today.storage-full:O aparelho está sem espaço: o treino não foi aberto.`,
        });
      }
    } finally {
      this.starting.set(false);
    }
  }

  /** O resumo reutiliza a página que já edita e apaga séries, sempre a partir do banco local (como no calendário). */
  protected openPrevious(): void {
    const previous = this.store.previousWorkout();
    if (previous === null) return;
    void this.router.navigate(['/treino'], {
      queryParams: { resumo: previous.sessionId, historico: '1' },
    });
  }

  /** Um modelo virou o programa da semana: Hoje relê as fichas e volta à ficha do dia do novo programa. */
  protected onTemplateChosen(event: TemplateCreated): void {
    const name = event.name;
    this.store.chosenRoutineId.set(null);
    void this.store.loadHome();
    if (!event.program) return;
    this.message.set({
      tone: 'ok',
      text: $localize`:@@training.today.program-chosen:Modelo ${name}:name: escolhido. Hoje abre no treino do dia.`,
    });
  }

  protected async chooseProgram(): Promise<void> {
    this.programChoiceOpen.set(false);
    await this.store.loadHome();
    await this.start(this.entry()?.routine.id ?? null);
  }

  protected async continueWithoutProgram(): Promise<void> {
    const routineId = this.pendingRoutineId();
    this.store.dismissProgramBeforeStart();
    this.programChoiceOpen.set(false);
    await this.start(routineId);
  }

  protected async closeForgotten(): Promise<void> {
    const other = this.store.otherDevice();
    if (other === undefined) return;
    this.confirmingClose.set(false);
    const closed = await this.store.closeForgotten(other.session.id);
    this.message.set(
      closed
        ? {
            tone: 'ok',
            text: $localize`:@@training.today.closed-forgotten:Treino esquecido encerrado. Agora você pode começar o de hoje.`,
          }
        : {
            tone: 'warn',
            text: $localize`:@@training.today.close-failed:Não foi possível encerrar o treino do outro aparelho.`,
          },
    );
  }

  protected async resend(): Promise<void> {
    const sent = await this.store.resendFailed();
    this.message.set(
      sent
        ? {
            tone: 'ok',
            text: $localize`:@@training.today.resent:Reenviamos o treino. Se o servidor recusar de novo, o aviso volta.`,
          }
        : {
            tone: 'warn',
            text: $localize`:@@training.today.resend-failed:Não foi possível reenviar agora. O treino continua guardado no aparelho.`,
          },
    );
  }

  protected retryDownload(): void {
    void this.sync.pullNow();
  }

  private async warmIllustrations(entries: readonly RoutineEntry[]): Promise<void> {
    try {
      await this.warm(entries);
    } catch {
      // Aquecer o cache é só uma gentileza: sem banco local ou sem rede, nada a fazer.
    }
  }

  private async warm(entries: readonly RoutineEntry[]): Promise<void> {
    if (!this.online() || entries.length === 0) return;
    const slugs: string[] = [];
    for (const entry of entries) {
      for (const item of entry.routine.items) {
        const exercise = await this.catalog.get(item.exerciseId);
        if (exercise) slugs.push(exercise.slug);
      }
    }
    // A mesma lista não é buscada de novo a cada gravação: o aquecimento é uma vez por conjunto de exercícios, e só
    // vale como feito quando todos os arquivos estão guardados. Rede que cai no meio, ou um arquivo recusado, deixa o
    // conjunto por fazer: a próxima gravação, a volta da rede ou a próxima abertura da tela tenta de novo. Um pedido que
    // chega com a busca ainda correndo vale uma nova tentativa quando ela acabar.
    const files = illustrationFiles(slugs);
    const key = [...files].sort().join('|');
    if (!this.online() || key === this.warmedKey) return;
    if (this.warming.has(key)) {
      this.warming.set(key, true);
      return;
    }
    this.warming.set(key, false);
    try {
      const stored = await this.prefetcher.warm(slugs);
      if (stored >= files.length) this.warmedKey = key;
    } finally {
      const askedAgain = this.warming.get(key);
      this.warming.delete(key);
      // A nova tentativa passa pelas mesmas condições: só busca com rede e com o conjunto ainda incompleto.
      if (askedAgain) void this.warmIllustrations(entries);
    }
  }
}
