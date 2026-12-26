import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcPowerOutcome } from '../../../core/modules/pc-availability';
import { PcConfirmSheet } from '../ui/confirm-sheet';
import { type PendingPowerOff, PowerSchedule, clockTime } from '../../../shared/ui/power-schedule';
import { PowerFold, PowerRow, PowerWindow } from '../../../shared/ui/power-window';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { PcStore } from '../data/pc-store';
import { AccountScope } from '../../../core/session/account-scope';
import { PcCountdownState, type PcCountdown } from '../data/pc-countdown';
import type { PcFailure, PcFailureKind } from '../data/pc-failure';
import { PcPowerSchedules } from '../data/pc-power-schedule';
import {
  MAX_POWER_DELAY_SECONDS,
  MIN_POWER_DELAY_SECONDS,
  PC_POWER_SCHEDULE_CAPABILITY,
  type PcLidAction,
  type PcLidSide,
  type PcLidState,
  type PcPowerAction,
} from '../data/pc-types';
import { tick } from '../input/haptics';

/** As ações que pedem confirmação numa folha (e a API só aceita com ela): perdem trabalho ou derrubam a conexão. */
type Confirmed = 'SLEEP' | 'HIBERNATE' | 'SHUTDOWN' | 'RESTART' | 'LOGOFF';

/** As duas que abrem a contagem do agente, que dá para cancelar. */
type Countdown = 'SHUTDOWN' | 'RESTART';

/** Quanto tempo o botão de cancelar a contagem fica à vista (a contagem do PC é menor que isto). */
const CANCEL_WINDOW_MS = 5 * 60_000;

/** De quanto em quanto tempo a linha do agendamento relê o que espera no PC e renova o tempo que falta (como a da TV). */
const SCHEDULE_POLL_MS = 15_000;

/** As falhas em que o pedido pode ter chegado ao PC: a tela não afirma nem que agendou, nem que não. */
const UNCERTAIN: ReadonlySet<PcFailureKind> = new Set<PcFailureKind>([
  'network',
  'offline',
  'reconnecting',
  'timeout',
  'unknown',
]);

interface Action {
  readonly id: Exclude<PcPowerAction, 'CANCEL_SHUTDOWN'>;
  readonly label: string;
  readonly icon: string;
  /** Só existe com um agente que entende `pc.power.v2`; sem ele a janela nem mostra a linha. */
  readonly needsV2?: boolean;
  /** Só existe num PC com a hibernação ligada (o agente declara `pc.power.hibernate.v1`). */
  readonly needsHibernate?: boolean;
}

interface Sheet {
  readonly title: string;
  /** The question with the name of the PC it is about. */
  readonly named: (pc: string) => string;
  readonly text: string;
  readonly confirm: string;
}

interface LidOption {
  readonly value: PcLidAction;
  readonly label: string;
}

/**
 * O que o PC faz ao fechar a tampa, na tomada e na bateria. Mostra o que o Windows diz valer agora, e cada escolha vale na hora.
 * Um toque durante um pedido espera a vez dele: só o último de cada lado sai. Se a troca falha, a marca volta ao que vale.
 */
@Component({
  selector: 'app-pc-lid-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 id="pc-lid-title" i18n="@@pc.lid.title">Ao Fechar a Tampa</h2>
    @for (side of sides; track side.id) {
      <div class="side">
        <p [id]="'pc-lid-' + side.id">
          {{ side.label }}
          @if (state()?.[side.id] === 'shutdown') {
            <span class="now" i18n="@@pc.lid.shutdown">(agora: desligar)</span>
          }
        </p>
        <div
          class="options"
          role="radiogroup"
          [attr.aria-labelledby]="'pc-lid-title pc-lid-' + side.id"
        >
          @for (option of options(); track option.value) {
            <label>
              <input
                type="radio"
                [name]="'pc-lid-' + side.id"
                [value]="option.value"
                [checked]="shown(side.id) === option.value"
                [disabled]="state() === null || !store.canSend()"
                (change)="choose(side.id, option.value)"
              />
              <span>{{ option.label }}</span>
            </label>
          }
        </div>
      </div>
    }
    @if (message(); as text) {
      <p class="error ui-notice bad" role="alert">{{ text }}</p>
      @if (state() === null) {
        <button
          type="button"
          class="ui-btn"
          [disabled]="!store.canSend()"
          (click)="read()"
          i18n="@@pc.lid.retry"
        >
          Tentar de Novo
        </button>
      }
    }
    <p class="hint" i18n="@@pc.lid.hint">
      Com a tampa fechada, o controle só funciona se o PC continuar ligado.
    </p>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--space-3);
      min-width: 0;
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: var(--fs-body);
      font-weight: 650;
    }
    /* A coluna não cresce com o conteúdo: a caixa das escolhas nunca passa do cartão. */
    .side {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-1);
    }
    .side p,
    .hint {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    /* O que não cabe na linha desce e ocupa a largura toda. */
    .options {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
      padding: 4px;
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface-2);
    }
    label {
      position: relative;
      display: grid;
      flex: 1 1 auto;
      place-items: center;
      min-height: var(--tap);
      padding: 0 var(--space-1);
      border: 1px solid transparent;
      border-radius: calc(var(--radius) - 4px);
      font-size: var(--fs-small);
      font-weight: 650;
      text-align: center;
    }
    /* Com as três, a linha só quebra quando nem a palavra mais longa de cada uma cabe; a sobra é de "Continuar Ligado". */
    .options:has(label:nth-child(3)) label {
      flex-basis: min-content;
    }
    .options:has(label:nth-child(3)) label:first-child {
      flex-grow: 99999;
    }
    input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      cursor: pointer;
    }
    input:disabled {
      cursor: default;
    }
    label:has(input:disabled) {
      color: var(--a-ink3);
    }
    label:has(input:checked) {
      border-color: var(--a-accent);
      background: var(--a-accent-soft);
      color: var(--a-accent-ink);
    }
    label:has(input:focus-visible) {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
  `,
})
export class PcLidLine {
  protected readonly store = inject(PcStore);
  private readonly availability = inject(PcAvailability);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** O que o Windows disse valer; `null` antes da primeira leitura. */
  protected readonly state = signal<PcLidState | null>(null);
  protected readonly message = signal<string | null>(null);
  /** As escolhas tocadas que ainda não têm resposta. */
  private readonly picked = signal<Partial<Record<PcLidSide, PcLidAction>>>({});
  private waiting: Partial<Record<PcLidSide, PcLidAction>> = {};
  private sending = false;

  protected readonly sides: readonly { readonly id: PcLidSide; readonly label: string }[] = [
    { id: 'ac', label: $localize`:@@pc.lid.plugged:Na tomada` },
    { id: 'dc', label: $localize`:@@pc.lid.battery:Na bateria` },
  ];
  private readonly all: readonly LidOption[] = [
    { value: 'nothing', label: $localize`:@@pc.lid.nothing:Continuar Ligado` },
    { value: 'sleep', label: $localize`:@@pc.lid.sleep:Suspender` },
    { value: 'hibernate', label: $localize`:@@pc.lid.hibernate:Hibernar` },
  ];
  /** Hibernar só num PC com a hibernação ligada, como o botão, ou se é o que já vale. */
  protected readonly options = computed(() => {
    const state = this.state();
    const hibernates =
      this.store.supportsHibernate() || state?.ac === 'hibernate' || state?.dc === 'hibernate';
    return this.all.filter((option) => option.value !== 'hibernate' || hibernates);
  });

  constructor() {
    // O que se leu de um PC não vale para o próximo; e um PC que voltou pode ter mudado.
    effect(() => {
      this.availability.inUse();
      const ready = this.store.canSend();
      untracked(() => {
        this.state.set(null);
        this.message.set(null);
        this.picked.set({});
        this.waiting = {};
        if (ready) void this.read();
      });
    });
  }

  protected shown(side: PcLidSide): PcLidState[PcLidSide] | undefined {
    return this.picked()[side] ?? this.state()?.[side];
  }

  protected async read(): Promise<void> {
    this.message.set(null);
    const result = await this.store.lid();
    if (result.ok) this.state.set(result.value);
    else if (result.failure.kind !== 'cancelled') this.message.set(result.failure.message);
  }

  protected async choose(side: PcLidSide, value: PcLidAction): Promise<void> {
    tick();
    this.picked.update((picked) => ({ ...picked, [side]: value }));
    this.waiting = { ...this.waiting, [side]: value };
    if (this.sending) return;
    this.sending = true;
    this.message.set(null);
    while (Object.keys(this.waiting).length > 0) {
      const change = this.waiting;
      this.waiting = {};
      const result = await this.store.lid(change);
      if (result.ok) {
        this.state.set(result.value);
      } else if (result.failure.kind !== 'cancelled') {
        this.waiting = {};
        this.message.set(result.failure.message);
        // Sem resposta, ou com só parte aceita, o Windows pode ter mudado: a marca segue o que ele diz agora.
        if (result.failure.kind === 'failed' || result.failure.kind === 'timeout') {
          const now = await this.store.lid();
          if (now.ok) this.state.set(now.value);
        }
      }
    }
    this.picked.set({});
    this.sending = false;
    this.markWhatIsValid();
  }

  /** O navegador marcou a opção no toque: uma recusa que chega antes do próximo desenho não muda a ligação, e a marca ficaria. */
  private markWhatIsValid(): void {
    for (const input of this.host.querySelectorAll('input')) {
      input.checked = this.sides.some(
        ({ id }) => input.name === `pc-lid-${id}` && input.value === this.shown(id),
      );
    }
  }
}

/**
 * Energia do PC, na mesma janela da TV (`PowerWindow`): "Desligar" em destaque, "Agendar desligamento" (só para um PC que
 * declarou `pc.power.schedule.v1`: mostra o que espera no PC, e só isso), "Suspender" e "Mais opções", que abre no lugar.
 *
 * Desligar vale no primeiro toque quando o agente deixa cancelar a contagem (`pc.power.cancel.v1`): a janela é a
 * confirmação, e a primeira linha vira o cancelamento enquanto a contagem corre. O que derruba a conexão sem volta pelo
 * celular, ou pode fechar programas sem salvar, pergunta antes numa folha (e a API só aceita com a confirmação). Bloquear e
 * desligar o monitor valem na hora. Cada opção só aparece para um PC que declarou a capacidade. Se der certo e não houver
 * mais o que mostrar, a janela fecha, como a da TV.
 */
@Component({
  selector: 'app-pc-power-window',
  imports: [PcConfirmSheet, PcLidLine, PowerFold, PowerRow, PowerSchedule, PowerWindow, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-power-window [label]="label" [error]="message()" [busy]="busy()" (closed)="closed.emit()">
      <!-- A mesma linha nos dois estados: quem chegou nela pelo teclado continua nela. -->
      <app-power-row
        [name]="countdown() ? 'cancel' : 'now'"
        [fx]="'power'"
        [danger]="countdown() === null"
        [heading]="mainLabel()"
        [hint]="countingHint()"
        [disabled]="!store.canSend() || busy()"
        (chosen)="countdown() ? cancelCountdown() : choose('SHUTDOWN')"
      >
        <app-tv-icon [name]="countdown() ? 'close' : 'power'" />
      </app-power-row>
      <p class="ui-visually-hidden" role="status">{{ counting() }}</p>

      @if (schedulable() || waiting()) {
        <app-power-schedule
          [active]="waiting()"
          [canChoose]="schedulable()"
          [busy]="busy() || !store.canSend()"
          [now]="now()"
          [(chosen)]="chosen"
          (chosenChange)="message.set(null)"
          (requested)="askSchedule($event)"
          (cancelled)="cancelSchedule()"
        />
      }

      <app-power-row
        name="sleep"
        [fx]="'moon'"
        [heading]="sleepLabel"
        [disabled]="!store.canSend() || busy()"
        (chosen)="choose('SLEEP')"
      >
        <app-tv-icon name="moon" />
      </app-power-row>

      <app-power-fold name="more" [fx]="'more'" [heading]="moreLabel">
        <app-tv-icon name="more" />
        <ng-container body>
          @for (item of more(); track item.id) {
            <app-power-row
              [attr.data-action]="item.id"
              [heading]="item.label"
              [disabled]="!store.canSend() || busy()"
              (chosen)="choose(item.id)"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path [attr.d]="item.icon" />
              </svg>
            </app-power-row>
          }
          @if (store.supportsLid()) {
            <app-pc-lid-line />
          }
        </ng-container>
      </app-power-fold>
    </app-power-window>

    @if (pending(); as action) {
      <app-pc-confirm-sheet
        [heading]="sheetTitle(action)"
        [text]="sheetText(action)"
        [confirmLabel]="sheets[action].confirm"
        [busy]="busy()"
        [error]="sheetError()"
        (confirmed)="confirm(action)"
        (closed)="asked.set(null)"
      />
    }
    @if (pendingSchedule(); as due) {
      <app-pc-confirm-sheet
        [heading]="scheduleTitle(due)"
        [text]="scheduleText"
        [confirmLabel]="scheduleConfirm"
        [busy]="busy()"
        [error]="sheetError()"
        (confirmed)="confirmSchedule(due)"
        (closed)="askedSchedule.set(null)"
      />
    }
  `,
})
export class PcPowerWindow {
  readonly closed = output<void>();
  protected readonly store = inject(PcStore);
  private readonly availability = inject(PcAvailability);
  private readonly choice = inject(PcChoice);
  private readonly window = viewChild.required(PowerWindow);
  protected readonly asked = signal<{ action: Confirmed; pc: string | null } | null>(null);
  /** The open question. It is about one PC: when another one comes into use, it is gone at once. */
  protected readonly pending = computed<Confirmed | null>(() => {
    const asked = this.asked();
    return asked !== null && asked.pc === this.availability.inUse() ? asked.action : null;
  });
  protected readonly askedSchedule = signal<{ due: Date; pc: string | null } | null>(null);
  /** The hour the open question is about. Like the others, it is about one PC. */
  protected readonly pendingSchedule = computed<Date | null>(() => {
    const asked = this.askedSchedule();
    return asked !== null && asked.pc === this.availability.inUse() ? asked.due : null;
  });
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly sheetError = signal<string | null>(null);
  /** O desligamento ou o reinício foi pedido há pouco: mostra o botão que cancela a contagem. */
  private readonly held = inject(PcCountdownState);
  private readonly account = inject(AccountScope).id;
  protected readonly countdown = computed<Countdown | null>(
    () => this.held.current()?.kind ?? null,
  );

  private readonly schedules = inject(PcPowerSchedules);
  protected readonly schedulable = computed(() =>
    this.store.capabilities().includes(PC_POWER_SCHEDULE_CAPABILITY),
  );
  /** O desligamento que espera no PC, como a API o conta. */
  protected readonly waiting = computed<PendingPowerOff | null>(() => {
    const active = this.schedules.active();
    return active === null ? null : { at: active.at, cancellable: true };
  });
  protected readonly chosen = signal<Date | null>(null);
  protected readonly now = signal(Date.now());

  protected readonly label = $localize`:@@pc.power.sheet-title:Energia do PC`;
  protected readonly sleepLabel = $localize`:@@pc.power.sleep:Suspender`;
  protected readonly moreLabel = $localize`:@@pc.menu.title:Mais opções`;
  private readonly all: readonly Action[] = [
    {
      id: 'RESTART',
      label: $localize`:@@pc.power.restart:Reiniciar`,
      icon: 'M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5',
      needsV2: true,
    },
    {
      id: 'LOCK',
      label: $localize`:@@pc.power.lock:Bloquear`,
      icon: 'M8 11V8a4 4 0 0 1 8 0v3M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z',
    },
    {
      id: 'MONITOR_OFF',
      label: $localize`:@@pc.power.monitor-off:Desligar o Monitor`,
      icon: 'M3 5h18v11H3zM8 20h8M12 16v4M6 8l12 5',
      needsV2: true,
    },
    {
      id: 'HIBERNATE',
      label: $localize`:@@pc.power.hibernate:Hibernar`,
      icon: 'M12 3v10M8.5 9.5 12 13l3.5-3.5M5 17h14M7 21h10',
      needsV2: true,
      needsHibernate: true,
    },
    {
      id: 'LOGOFF',
      label: $localize`:@@pc.power.logoff:Encerrar Sessão`,
      icon: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9',
      needsV2: true,
    },
  ];
  /** O que fica dentro de "Mais opções". */
  protected readonly more = computed(() =>
    this.all.filter(
      (item) =>
        (!item.needsV2 || this.store.supportsPowerV2()) &&
        (!item.needsHibernate || this.store.supportsHibernate()),
    ),
  );

  private readonly shutdownCounting = $localize`:@@pc.power.counting:O PC vai desligar. O aviso aparece na tela dele.`;
  private readonly restartCounting = $localize`:@@pc.power.restart-counting:O PC vai reiniciar. O aviso aparece na tela dele.`;
  /** A primeira linha: desligar ou, com a contagem correndo, cancelá-la. */
  protected readonly mainLabel = computed(() => {
    switch (this.countdown()) {
      case 'RESTART':
        return $localize`:@@pc.power.cancel-restart:Cancelar reinício`;
      case 'SHUTDOWN':
        return $localize`:@@pc.power.cancel:Cancelar desligamento`;
      default:
        return $localize`:@@pc.power.shutdown:Desligar`;
    }
  });
  /** O mesmo aviso, curto, embaixo do nome da linha. */
  protected readonly countingHint = computed(() => {
    const kind = this.countdown();
    if (kind === null) return null;
    return kind === 'RESTART'
      ? $localize`:@@pc.power.restart-counting-short:O PC vai reiniciar`
      : $localize`:@@pc.power.counting-short:O PC vai desligar`;
  });
  /** O aviso inteiro, para o leitor de tela. */
  protected readonly counting = computed(() => {
    const kind = this.countdown();
    if (kind === null) return null;
    return kind === 'RESTART' ? this.restartCounting : this.shutdownCounting;
  });

  protected readonly sheets: Readonly<Record<Confirmed, Sheet>> = {
    SLEEP: {
      title: $localize`:@@pc.power.sleep-title:Suspender o PC?`,
      named: (pc) => $localize`:@@pc.power.sleep-title-named:Suspender ${pc}:pc:?`,
      text: $localize`:@@pc.power.sleep-text:A conexão cai e o PC só volta mexendo nele.`,
      confirm: $localize`:@@pc.power.sleep-confirm:Suspender`,
    },
    HIBERNATE: {
      title: $localize`:@@pc.power.hibernate-title:Hibernar o PC?`,
      named: (pc) => $localize`:@@pc.power.hibernate-title-named:Hibernar ${pc}:pc:?`,
      text: $localize`:@@pc.power.hibernate-text:O Windows guarda o que está aberto e desliga. A conexão cai e o PC só volta ligando o botão dele.`,
      confirm: $localize`:@@pc.power.hibernate-confirm:Hibernar`,
    },
    SHUTDOWN: {
      title: $localize`:@@pc.power.shutdown-title:Desligar o PC?`,
      named: (pc) => $localize`:@@pc.power.shutdown-title-named:Desligar ${pc}:pc:?`,
      text: $localize`:@@pc.power.shutdown-text:O agente espera alguns segundos antes de pedir ao Windows. Dá para cancelar aqui antes do fim.`,
      confirm: $localize`:@@pc.power.shutdown-confirm:Desligar`,
    },
    RESTART: {
      title: $localize`:@@pc.power.restart-title:Reiniciar o PC?`,
      named: (pc) => $localize`:@@pc.power.restart-title-named:Reiniciar ${pc}:pc:?`,
      text: $localize`:@@pc.power.restart-text:O agente espera alguns segundos antes de pedir ao Windows. Dá para cancelar aqui antes do fim. O Windows pode pedir para salvar o trabalho aberto. O controle volta quando o Windows abrir de novo.`,
      confirm: $localize`:@@pc.power.restart-confirm:Reiniciar`,
    },
    LOGOFF: {
      title: $localize`:@@pc.power.logoff-title:Encerrar a sessão do Windows?`,
      named: (pc) =>
        $localize`:@@pc.power.logoff-title-named:Encerrar a sessão do Windows em ${pc}:pc:?`,
      text: $localize`:@@pc.power.logoff-text:O Windows pode pedir para salvar o trabalho aberto. O controle só volta depois que alguém entrar no Windows de novo.`,
      confirm: $localize`:@@pc.power.logoff-confirm:Encerrar Sessão`,
    },
  };

  /**
   * Sem `pc.power.cancel.v1` (0.77.0) o agente pode ser um de antes da 0.74.2, que agenda `shutdown /t`, e prazo maior que zero
   * implica `/f`: os programas fecham sem pedir para salvar. O caminho sem `/f` veio na 0.74.2 sem capacidade própria, então a
   * ausência é evidência conservadora, não certeza. O cancelamento segue valendo (`shutdown /a`).
   */
  private readonly forcedTexts: Readonly<Record<Countdown, string>> = {
    SHUTDOWN: $localize`:@@pc.power.shutdown-text-forced:Os apps abertos podem fechar sem pedir para salvar. Dá para cancelar aqui antes do fim.`,
    RESTART: $localize`:@@pc.power.restart-text-forced:Os apps abertos podem fechar sem pedir para salvar. Dá para cancelar aqui antes do fim. O controle volta quando o Windows abrir de novo.`,
  };

  protected readonly scheduleText = $localize`:@@pc.power.schedule-text:O aviso aparece na tela do PC no fim da espera, e dá para cancelar nele ou aqui. Se o PC acordar mais de 10 minutos depois da hora, ele não desliga.`;
  protected readonly scheduleConfirm = $localize`:@@pc.power.schedule-confirm:Agendar`;

  private pcName(): string | undefined {
    return this.availability.status()?.name ?? this.choice.current()?.name;
  }

  protected scheduleTitle(due: Date): string {
    const pc = this.pcName();
    const time = clockTime(due);
    return pc
      ? $localize`:@@pc.power.schedule-title-named:Desligar ${pc}:pc: às ${time}:time:?`
      : $localize`:@@pc.power.schedule-title:Desligar o PC às ${time}:time:?`;
  }

  protected sheetTitle(action: Confirmed): string {
    const pc = this.pcName();
    return pc ? this.sheets[action].named(pc) : this.sheets[action].title;
  }

  /** O texto da folha: o de desligar e reiniciar ressalva o fechamento forçado quando o agente não prova que pede sem forçar. */
  protected sheetText(action: Confirmed): string {
    if ((action === 'SHUTDOWN' || action === 'RESTART') && !this.store.supportsPowerCancel()) {
      return this.forcedTexts[action];
    }
    return this.sheets[action].text;
  }

  private readonly sheet = viewChild(PcConfirmSheet);

  /**
   * A contagem que esta tela mostra, como a API a devolveu: o cancelamento só atinge ela, e só o desfecho dela fecha o botão. Uma
   * API anterior não a devolve, e aí vale o desfecho que não estava lá quando a contagem começou. Reaberta a folha durante a
   * contagem, o botão volta; a janela dele fecha no horário original (`PcCountdownState` cuida do prazo).
   */
  constructor() {
    // What was said about one PC does not stay on screen for the next, and "Desligar" may leave at the first tap: the window
    // itself goes when another PC comes into use.
    let before: string | null = null;
    effect(() => {
      const pc = this.availability.inUse();
      untracked(() => {
        if (before !== null && pc !== before) this.window().leave();
        before = pc;
        this.asked.set(null);
        this.askedSchedule.set(null);
        this.chosen.set(null);
        this.message.set(null);
        this.sheetError.set(null);
      });
    });
    this.followSchedule();
    // A contagem não terminou no pedido (o Windows recusou, ou o agente reiniciou no meio dela): não há mais o que cancelar, e a
    // tela diz o que houve em vez de seguir oferecendo o botão.
    effect(() => {
      const outcome = this.store.powerOutcome();
      const running = this.held.current();
      if (outcome === null || running === null) return;
      if (
        running.countdownId !== null
          ? outcome.countdownId !== running.countdownId
          : outcome.countdownId === running.seenOutcome
      ) {
        return;
      }
      untracked(() => this.countdownEnded(running, outcome));
    });
  }

  /** A linha do agendamento segue o que a API conta, enquanto está à vista; o desfecho dele explica por que o PC não desligou. */
  private followSchedule(): void {
    effect(() => {
      this.schedules.scope();
      if (this.schedulable()) untracked(() => void this.schedules.refresh());
    });
    const poll = window.setInterval(() => {
      this.now.set(Date.now());
      if (document.visibilityState !== 'hidden' && (this.schedulable() || this.waiting())) {
        void this.schedules.refresh();
      }
    }, SCHEDULE_POLL_MS);
    inject(DestroyRef).onDestroy(() => window.clearInterval(poll));
    effect(() => {
      const outcome = this.store.powerOutcome();
      if (outcome === null || outcome.countdownId !== this.schedules.lastSeen()) return;
      untracked(() => {
        this.schedules.ended(outcome.countdownId);
        this.message.set(
          outcome.outcome === 'lost'
            ? $localize`:@@pc.power.schedule-lost:O PC passou da hora suspenso ou com o agente parado. Ele não vai desligar.`
            : this.outcomeText(outcome),
        );
      });
    });
  }

  private countdownEnded(running: PcCountdown, outcome: PcPowerOutcome): void {
    this.held.end(running);
    this.message.set(this.outcomeText(outcome));
  }

  private outcomeText(outcome: PcPowerOutcome): string {
    const restart = outcome.action === 'RESTART';
    if (outcome.outcome === 'cancelled') {
      return restart
        ? $localize`:@@pc.power.restart-cancelled-on-pc:O reinício foi cancelado na tela do PC.`
        : $localize`:@@pc.power.shutdown-cancelled-on-pc:O desligamento foi cancelado na tela do PC.`;
    }
    if (outcome.outcome === 'refused') {
      return restart
        ? $localize`:@@pc.power.restart-refused:O Windows recusou reiniciar. O PC segue ligado.`
        : $localize`:@@pc.power.shutdown-refused:O Windows recusou desligar. O PC segue ligado.`;
    }
    return restart
      ? $localize`:@@pc.power.restart-lost:O agente do PC reiniciou no meio da contagem. O PC não vai reiniciar.`
      : $localize`:@@pc.power.shutdown-lost:O agente do PC reiniciou no meio da contagem. O PC não vai desligar.`;
  }

  /**
   * Bloquear e apagar o monitor valem na hora, e desligar também quando dá para cancelar a contagem; o resto abre a folha de
   * confirmação.
   */
  protected async choose(id: Action['id']): Promise<void> {
    if (this.busy() || this.window().leaving) return;
    tick();
    if (id === 'LOCK' || id === 'MONITOR_OFF') {
      if (await this.run(id)) this.window().leave();
      return;
    }
    if (id === 'SHUTDOWN' && this.store.supportsPowerCancel()) {
      await this.count(id);
      return;
    }
    this.message.set(null);
    this.sheetError.set(null);
    this.asked.set({ action: id, pc: this.availability.inUse() });
  }

  protected async confirm(action: Confirmed): Promise<void> {
    // The tap may land before the question leaves the screen: it was about the previous PC.
    if (this.busy() || this.pending() !== action) return;
    if (action === 'SHUTDOWN' || action === 'RESTART') {
      if (await this.count(action)) this.sheet()?.close();
      return;
    }
    if (!(await this.run(action, true))) return;
    this.sheet()?.close();
    this.window().leave();
  }

  /** Pede a contagem do agente; aceita, a primeira linha passa a cancelá-la. */
  private async count(action: Countdown): Promise<boolean> {
    const account = this.account();
    const pc = this.availability.inUse();
    let countdownId: string | null = null;
    const started = await this.send(async () => {
      const result = await this.store.startCountdown(action);
      countdownId = result.countdownId;
      return result.failure;
    });
    if (!started) return false;
    this.showCancel(account, pc, action, countdownId);
    // No PC, desligar ou reiniciar já tomou o lugar do agendamento que esperava.
    const replaced = this.schedules.active();
    if (replaced && pc === this.availability.inUse()) this.schedules.ended(replaced.countdownId);
    return true;
  }

  protected askSchedule(due: Date): void {
    tick();
    this.message.set(null);
    this.sheetError.set(null);
    if (due.getTime() <= Date.now()) {
      this.chosen.set(null);
      this.message.set($localize`:@@pc.power.schedule-passed:Essa hora já passou. Escolha outra.`);
      return;
    }
    this.askedSchedule.set({ due, pc: this.availability.inUse() });
  }

  protected async confirmSchedule(due: Date): Promise<void> {
    if (this.busy() || this.pendingSchedule() !== due) return;
    const scope = this.schedules.scope();
    const before = this.schedules.active()?.countdownId;
    const seconds = Math.round((due.getTime() - Date.now()) / 1000);
    const delay = Math.min(MAX_POWER_DELAY_SECONDS, Math.max(MIN_POWER_DELAY_SECONDS, seconds));
    const accepted = await this.sendSchedule(async () => {
      const { failure, schedule } = await this.store.schedulePowerOff(delay);
      if (schedule) this.schedules.accepted(schedule, scope);
      return failure;
    });
    // Sem resposta, o PC pode ter aceitado: vale o que ele contou à API.
    const active = this.schedules.active();
    if (
      scope !== this.schedules.scope() ||
      (!accepted && (!active || active.countdownId === before))
    )
      return;
    this.chosen.set(null);
    this.sheetError.set(null);
    this.sheet()?.close();
  }

  protected async cancelSchedule(): Promise<void> {
    const active = this.schedules.active();
    if (active === null || this.busy()) return;
    tick();
    await this.sendSchedule(async () => {
      const failure = await this.store.power('CANCEL_SHUTDOWN', false, active.countdownId);
      if (failure === null || failure.kind === 'countdown-gone') {
        this.schedules.ended(active.countdownId);
      }
      return failure;
    });
  }

  /** Um pedido sobre o agendamento: a falha diz também o que houve com ele, e a tela relê o que o PC conta. */
  private sendSchedule(call: () => Promise<PcFailure | null>): Promise<boolean> {
    return this.send(async () => {
      const failure = await call();
      if (failure === null) return null;
      await this.schedules.refresh();
      return { ...failure, message: scheduleFailure(failure) };
    });
  }

  protected async cancelCountdown(): Promise<void> {
    if (this.busy() || this.window().leaving) return;
    tick();
    const running = this.held.current();
    const shown = running?.countdownId ?? null;
    let gone = false;
    const cancelled = await this.send(async () => {
      const failure = await (shown === null
        ? this.store.power('CANCEL_SHUTDOWN', false)
        : this.store.power('CANCEL_SHUTDOWN', false, shown));
      gone = failure?.kind === 'countdown-gone';
      return failure;
    });
    // A contagem desta tela já acabou: não há mais o que cancelar (a mensagem diz que nada foi cancelado).
    // Só ela: uma resposta atrasada não apaga a contagem que começou depois (nesta conta ou em outra).
    if ((cancelled || gone) && running !== null) this.held.end(running);
  }

  private run(action: PcPowerAction, confirmed = false): Promise<boolean> {
    return this.send(() => this.store.power(action, confirmed));
  }

  private async send(call: () => Promise<PcFailure | null>): Promise<boolean> {
    this.busy.set(true);
    this.message.set(null);
    this.sheetError.set(null);
    const failure = await call();
    this.busy.set(false);
    if (failure) {
      // A falha aparece onde a pessoa está olhando: dentro da folha, se ela estiver aberta.
      if (this.pending() || this.pendingSchedule()) this.sheetError.set(failure.message);
      else this.message.set(failure.message);
      return false;
    }
    return true;
  }

  private showCancel(
    account: string | null,
    pc: string | null,
    kind: Countdown,
    countdownId: string | null,
  ): void {
    this.held.begin({
      account,
      pc,
      kind,
      countdownId,
      seenOutcome: untracked(() => this.store.powerOutcome())?.countdownId ?? null,
      expiresAt: Date.now() + CANCEL_WINDOW_MS,
    });
  }
}

function scheduleFailure({ kind, message }: PcFailure): string {
  if (kind === 'cancelled' || kind === 'countdown-gone') return message;
  return UNCERTAIN.has(kind)
    ? $localize`:@@pc.power.schedule-uncertain:${message}:reason: Não deu para confirmar o agendamento: vale o que aparecer aqui.`
    : $localize`:@@pc.power.schedule-unchanged:${message}:reason: Nada mudou no agendamento.`;
}
