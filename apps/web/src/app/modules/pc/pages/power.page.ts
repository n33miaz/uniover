import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcPowerOutcome } from '../../../core/modules/pc-availability';
import { PcConfirmSheet } from '../ui/confirm-sheet';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcStore } from '../data/pc-store';
import { AccountScope } from '../../../core/session/account-scope';
import { PcCountdownState, type PcCountdown } from '../data/pc-countdown';
import type { PcFailure } from '../data/pc-failure';
import type { PcLidAction, PcLidSide, PcLidState, PcPowerAction } from '../data/pc-types';
import { tick } from '../input/haptics';

/** As ações que pedem confirmação numa folha (e a API só aceita com ela): perdem trabalho ou derrubam a conexão. */
type Confirmed = 'SLEEP' | 'HIBERNATE' | 'SHUTDOWN' | 'RESTART' | 'LOGOFF';

/** As duas que abrem a contagem do agente, que dá para cancelar. */
type Countdown = 'SHUTDOWN' | 'RESTART';

/** Quanto tempo o botão de cancelar a contagem fica à vista (a contagem do PC é menor que isto). */
const CANCEL_WINDOW_MS = 5 * 60_000;

interface Action {
  readonly id: Exclude<PcPowerAction, 'CANCEL_SHUTDOWN'>;
  readonly label: string;
  /** O caminho do desenho do ícone (24 x 24, só traço). */
  readonly icon: string;
  /** Vermelho: a ação apaga o que está aberto ou desliga o PC. */
  readonly danger?: boolean;
  /** Só existe com um agente que entende `pc.power.v2`; sem ele a tela nem mostra o botão. */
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
    .side {
      display: grid;
      gap: var(--space-1);
    }
    .side p,
    .hint {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    .options {
      display: flex;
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
      padding: 0 var(--space-2);
      border: 1px solid transparent;
      border-radius: calc(var(--radius) - 4px);
      font-size: var(--fs-small);
      font-weight: 650;
      text-align: center;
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
 * Energia do PC: bloquear e desligar o monitor valem na hora; suspender, hibernar, desligar, reiniciar e encerrar a sessão
 * pedem confirmação numa folha (e a API só aceita com a confirmação). Desligar e reiniciar usam a contagem do agente,
 * com aviso na tela do PC, e o botão de cancelar fica à vista logo depois, porque essas ações derrubam a conexão e
 * não há como desfazer de outro jeito. Reiniciar, encerrar a sessão, hibernar e desligar o monitor só aparecem para um PC
 * que declarou a capacidade (um agente anterior recusaria o pedido); hibernar, só num PC com a hibernação ligada.
 */
@Component({
  selector: 'app-pc-power-page',
  imports: [PcConfirmSheet, PcLidLine, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="actions" [class.tiles]="actions().length > 3" [class.compact]="compact()">
      @for (item of actions(); track item.id) {
        <button
          type="button"
          class="action"
          [appPressFx]="'pop'"
          [class.danger]="item.danger"
          [attr.data-action]="item.id"
          [attr.aria-label]="compact() ? item.label : null"
          [attr.title]="compact() ? item.label : null"
          [disabled]="!store.canSend() || busy()"
          (click)="choose(item.id)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="item.icon" />
          </svg>
          @if (!compact()) {
            <span>{{ item.label }}</span>
          }
        </button>
      }
    </div>

    @if (countdown(); as kind) {
      <div class="cancel ui-collapse" role="status" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="ui-notice warn">
            <span>{{ kind === 'RESTART' ? restartCounting : shutdownCounting }}</span>
            <button
              type="button"
              class="ui-btn block"
              [disabled]="!store.canSend() || busy()"
              (click)="cancelCountdown()"
            >
              {{ kind === 'RESTART' ? cancelRestartLabel : cancelShutdownLabel }}
            </button>
          </div>
        </div>
      </div>
    }
    @if (message(); as text) {
      <p class="error ui-notice bad" role="alert">{{ text }}</p>
    }

    @if (store.supportsLid()) {
      <app-pc-lid-line />
    }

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
  `,
  styleUrl: './power.page.css',
})
export class PowerPage {
  /** Inside the header's power sheet: round keys with icons only, like the TV power sheet (the name is the aria-label). */
  readonly compact = input(false);
  /** This page shows its own failures: the shell does not repeat them. */
  readonly tellsFailures = true;
  protected readonly store = inject(PcStore);
  private readonly availability = inject(PcAvailability);
  private readonly choice = inject(PcChoice);
  protected readonly asked = signal<{ action: Confirmed; pc: string | null } | null>(null);
  /** The open question. It is about one PC: when another one comes into use, it is gone at once. */
  protected readonly pending = computed<Confirmed | null>(() => {
    const asked = this.asked();
    return asked !== null && asked.pc === this.availability.inUse() ? asked.action : null;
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

  private readonly all: readonly Action[] = [
    {
      id: 'LOCK',
      label: $localize`:@@pc.power.lock:Bloquear`,
      icon: 'M8 11V8a4 4 0 0 1 8 0v3M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z',
    },
    {
      id: 'SLEEP',
      label: $localize`:@@pc.power.sleep:Suspender`,
      icon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
    },
    {
      id: 'SHUTDOWN',
      label: $localize`:@@pc.power.shutdown:Desligar`,
      icon: 'M12 3v8M6.4 6.6a8 8 0 1 0 11.2 0',
      danger: true,
    },
    {
      id: 'HIBERNATE',
      label: $localize`:@@pc.power.hibernate:Hibernar`,
      icon: 'M12 3v10M8.5 9.5 12 13l3.5-3.5M5 17h14M7 21h10',
      needsV2: true,
      needsHibernate: true,
    },
    {
      id: 'MONITOR_OFF',
      label: $localize`:@@pc.power.monitor-off:Desligar o Monitor`,
      icon: 'M3 5h18v11H3zM8 20h8M12 16v4M6 8l12 5',
      needsV2: true,
    },
    {
      id: 'RESTART',
      label: $localize`:@@pc.power.restart:Reiniciar`,
      icon: 'M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5',
      danger: true,
      needsV2: true,
    },
    {
      id: 'LOGOFF',
      label: $localize`:@@pc.power.logoff:Encerrar Sessão`,
      icon: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9',
      danger: true,
      needsV2: true,
    },
  ];
  protected readonly actions = computed(() =>
    this.all.filter(
      (item) =>
        (!item.needsV2 || this.store.supportsPowerV2()) &&
        (!item.needsHibernate || this.store.supportsHibernate()),
    ),
  );

  protected readonly shutdownCounting = $localize`:@@pc.power.counting:O PC vai desligar. O aviso aparece na tela dele.`;
  protected readonly restartCounting = $localize`:@@pc.power.restart-counting:O PC vai reiniciar. O aviso aparece na tela dele.`;
  protected readonly cancelShutdownLabel = $localize`:@@pc.power.cancel:Cancelar Desligamento`;
  protected readonly cancelRestartLabel = $localize`:@@pc.power.cancel-restart:Cancelar Reinício`;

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

  protected sheetTitle(action: Confirmed): string {
    const pc = this.availability.status()?.name ?? this.choice.current()?.name;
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
    // What was said about one PC does not stay on screen for the next.
    effect(() => {
      this.availability.inUse();
      untracked(() => {
        this.asked.set(null);
        this.message.set(null);
        this.sheetError.set(null);
      });
    });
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

  /** Bloquear e apagar o monitor valem na hora; o resto abre a folha de confirmação. */
  protected async choose(id: Action['id']): Promise<void> {
    tick();
    if (id === 'LOCK' || id === 'MONITOR_OFF') {
      await this.run(id);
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
      const account = this.account();
      const pc = this.availability.inUse();
      let countdownId: string | null = null;
      const started = await this.send(async () => {
        const result = await this.store.startCountdown(action);
        countdownId = result.countdownId;
        return result.failure;
      });
      if (!started) return;
      this.sheet()?.close();
      this.showCancel(account, pc, action, countdownId);
      return;
    }
    if (!(await this.run(action, true))) return;
    this.sheet()?.close();
  }

  protected async cancelCountdown(): Promise<void> {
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
      if (this.pending()) this.sheetError.set(failure.message);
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
