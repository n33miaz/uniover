import {
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { noticeButton } from '../data/tv-notice-texts';
import { TvPowerSchedules } from '../data/tv-power-schedule';
import { TvRetry } from '../data/tv-retry';
import { turnOnText } from '../data/tv-status';
import { TvStore } from '../data/tv-store';
import { TvLivreApi } from '../livre/data/livre-api';
import { describeLivreFailure } from '../livre/data/livre-errors';
import { tvNeedsSleepAgentUpdate } from '../livre/data/livre-types';
import { SessionState } from '../../../core/session/session-state';
import { type PendingPowerOff, PowerSchedule } from '../../../shared/ui/power-schedule';
import { PowerRow, PowerWindow } from '../../../shared/ui/power-window';
import { TvIcon } from '../../../shared/ui/tv-icon';

/**
 * A janela de energia da TV (`PowerWindow`), com até três opções do mesmo formato. "Desligar" (destaque, no topo) é a única
 * ação perigosa do controle: sem o emissor infravermelho a TV só volta com o controle original. Por decisão do dono a
 * confirmação é só esta janela (sem passkey). "Agendar Desligamento" abre os tempos prontos (15 min, 30 min, 1 h, 2 h) e
 * "Escolher horário"; com um agendamento valendo mostra "Desliga às HH:MM", o tempo que falta, e permite cancelá-lo; uma
 * linha diz quem desliga a TV na hora, o computador ou este celular. "Modo Dormir" segue as regras de sempre (não na
 * Samsung; o convidado precisa do agente atualizado). Se um pedido falhar, o motivo aparece aqui dentro e a janela continua
 * aberta; se der certo, ela fecha e o aviso fica na tela.
 *
 * Com a TV desligada ou sem resposta, "Ligar" (verde) entra no lugar de "Desligar": é o mesmo pedido do aviso da tela, que
 * também conta como ele terminou.
 */
@Component({
  selector: 'app-power-sheet',
  imports: [PowerRow, PowerSchedule, PowerWindow, TvIcon],
  template: `
    <app-power-window
      [label]="dialogLabel()"
      [error]="error()"
      [busy]="busy()"
      (closed)="closed.emit()"
    >
      @if (turnsOn()) {
        <app-power-row
          class="turn-on"
          name="on"
          [fx]="'power'"
          [heading]="onLabel"
          [disabled]="busy()"
          (chosen)="turnOn()"
        >
          <app-tv-icon name="power" />
        </app-power-row>
      } @else if (canPower()) {
        <app-power-row
          name="now"
          [fx]="'power'"
          [danger]="true"
          [heading]="offLabel"
          [disabled]="busy() || !store.canSend()"
          (chosen)="confirm()"
        >
          <app-tv-icon name="power" />
        </app-power-row>
      }

      @if (canPower()) {
        @if (schedules.keeper() || schedules.active() || schedules.missing()) {
          <app-power-schedule
            [active]="active()"
            [canChoose]="schedules.keeper() !== null"
            [busy]="busy()"
            [now]="now()"
            [(chosen)]="chosen"
            (chosenChange)="error.set(null)"
            (requested)="saveSchedule($event)"
            (cancelled)="cancelSchedule()"
          >
            @if (keeperNote(); as note) {
              <p class="schedule-keeper">{{ note }}</p>
            }
            @if (schedules.last(); as last) {
              @if (
                last.status === 'completed' ||
                (last.status === 'cancelled' && last.reason !== 'requested')
              ) {
                <p class="schedule-result" i18n="@@tv.power.schedule.last-result">
                  Último agendamento: {{ lastResult(last.reason ?? last.result) }}
                </p>
              }
            }
          </app-power-schedule>
        }
      }

      @if (showSleep()) {
        <!--
          Está sempre aqui numa TV Android: sem o TV Livre na TV, o computador o instala antes. Para o convidado com um agente
          antigo fica desligado, e só então uma linha diz o que fazer.
        -->
        <app-power-row
          name="sleep"
          [fx]="'moon'"
          [heading]="sleepLabel"
          [hint]="sleepNeedsUpdate() ? sleepUpdateHint : null"
          [disabled]="busy() || !store.canSend() || sleepNeedsUpdate()"
          [working]="sleeping()"
          (chosen)="blackOut()"
        >
          <app-tv-icon name="moon" />
        </app-power-row>
      }
    </app-power-window>
  `,
  // The card and what is inside it swap the accent and its ink, as the red one does with its own colors.
  styles: `
    :host {
      --turn-on: var(--a-accent);
    }
    .turn-on {
      --a-accent: var(--a-on-accent);
      --a-ink: var(--a-on-accent);
      --a-elev: color-mix(in srgb, var(--a-on-accent) 20%, transparent);
      border-color: var(--turn-on);
      background: var(--turn-on);
      color: var(--a-on-accent);
      box-shadow: var(--shadow-1);
    }
  `,
})
export class PowerSheet {
  protected readonly store = inject(TvStore);
  /** O agendamento da TV, esteja ele no servidor ou neste celular. */
  protected readonly schedules = inject(TvPowerSchedules);
  /** Desligar e agendar são de quem tem a permissão de desligar; quem só controla a TV vê apenas "Apagar a Tela". */
  private readonly access = inject(TvAccess);
  protected readonly canPower = this.access.power;
  private readonly tries = inject(TvRetry);
  private readonly livre = inject(TvLivreApi);
  private readonly destroy = inject(DestroyRef);
  private readonly window = viewChild.required(PowerWindow);

  readonly closed = output<void>();

  protected readonly onLabel = noticeButton('turn-on');
  protected readonly offLabel = $localize`:@@tv.power.confirm:Desligar`;
  protected readonly sleepLabel = $localize`:@@tv.power.black-out:Modo Dormir`;
  protected readonly busy = signal(false);
  /** A TV está desligada ou calada, e o pedido de ligar tem por onde sair. */
  protected readonly turnsOn = computed(() => offersTurnOn(this.store, this.access));
  /** O nome da janela para o leitor de tela: sem título visível, ele diz o que ela faz. */
  protected readonly dialogLabel = computed(() => {
    if (this.turnsOn()) return turnOnText();
    return this.canPower()
      ? $localize`:@@tv.power.title:Desligar a TV`
      : $localize`:@@tv.power.title-sleep:Apagar a tela`;
  });
  /**
   * O Modo Dormir está sempre na folha de uma TV Android: ele nunca some. Não depende de o TV Livre já estar na TV, porque
   * o computador o instala no próprio pedido quando falta; se algo impedir, o motivo aparece aqui dentro. Só a Samsung,
   * que não roda o TV Livre, fica sem ele.
   */
  protected readonly showSleep = computed(() => showsSleep(this.store.selectedTv()?.kind));
  private readonly isGuest = inject(SessionState).isGuest;
  /**
   * O convidado com um agente anterior ao dormir sem instalação: a API recusaria o pedido, então o botão fica desligado e
   * a dica vira o aviso. Só quando se sabe (convidado, agente online, capacidades conhecidas); o dono não passa por aqui.
   */
  protected readonly sleepNeedsUpdate = computed(
    () => this.isGuest() && tvNeedsSleepAgentUpdate(this.store.selectedTv()),
  );
  protected readonly sleepUpdateHint = $localize`:@@tv.power.black-out-update:Peça para atualizar o agente do PC.`;
  /** O pedido de dormir está em curso (pode incluir a instalação do TV Livre): o botão se anuncia ocupado. */
  protected readonly sleeping = signal(false);
  protected readonly error = signal<string | null>(null);
  /** A request has no answer yet, or a failure is on show: whoever opened the window leaves it there. */
  readonly holding = computed(() => this.busy() || this.error() !== null);
  protected readonly chosen = signal<Date | null>(null);
  /** O agendamento que vale, para a linha "Agendar Desligamento". */
  protected readonly active = computed<PendingPowerOff | null>(() => {
    const active = this.schedules.active();
    if (!active) return null;
    const { dueAtUtc: at, timeZone, status } = active;
    return { at, timeZone, cancellable: status === 'pending' };
  });
  /** O relógio da folha: o "em 25 min" se renova com a leitura periódica do agendamento. */
  protected readonly now = signal(Date.now());
  protected readonly zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** The TV the window was opened for; `null` until there is one. */
  private openedFor = this.store.selectedTv()?.id ?? null;

  constructor() {
    effect(() => {
      if (this.moved()) untracked(() => this.closed.emit());
    });
    afterNextRender(() => {
      void this.schedules.refresh();
      // A folha pode ficar aberta no disparo; a leitura periódica traz o desfecho sem reenviar comando.
      const poll = window.setInterval(() => {
        this.now.set(Date.now());
        if (this.schedules.active()) void this.schedules.refresh();
      }, 15_000);
      this.destroy.onDestroy(() => window.clearInterval(poll));
    });
  }

  /** Another TV took its place: nothing asked here may reach it. */
  private moved(): boolean {
    const now = this.store.selectedTv()?.id ?? null;
    this.openedFor ??= now;
    return now !== this.openedFor;
  }

  /** A janela sai na hora: quem conta como o pedido terminou é o aviso da tela. */
  protected turnOn(): void {
    if (this.busy() || this.window().leaving || this.moved()) return;
    this.tries.press();
    this.window().leave();
  }

  protected async confirm(): Promise<void> {
    if (this.busy() || this.window().leaving || this.moved()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.store.powerOff();
      if (failure) {
        this.error.set(failure.message);
        return;
      }
      this.window().leave();
    } finally {
      // Na saída os botões seguem travados: a folha está sumindo e não pode pedir de novo.
      if (!this.window().leaving) this.busy.set(false);
    }
  }

  /**
   * "Modo Dormir" (apagar a tela): abre o Modo Dormir do TV Livre (tela preta; qualquer botão acorda). É a saída mais curta para quem
   * quer a TV escura sem desligá-la. Sem o TV Livre na TV, o computador o instala antes no pedido do dono (leva alguns
   * segundos, com o botão ocupado); o de um convidado volta pedindo que o dono prepare a TV. Como o desligamento, fecha a folha se der certo e explica aqui dentro se não der.
   */
  protected async blackOut(): Promise<void> {
    if (this.busy() || this.window().leaving || this.moved() || this.sleepNeedsUpdate()) return;
    this.busy.set(true);
    this.sleeping.set(true);
    this.error.set(null);
    try {
      await this.livre.sleep();
      this.window().leave();
    } catch (failure) {
      this.error.set(describeLivreFailure(failure).message);
    } finally {
      this.sleeping.set(false);
      if (!this.window().leaving) this.busy.set(false);
    }
  }

  /** Quem desliga a TV na hora: o do agendamento que vale ou, com outro horário escolhido, o do próximo. */
  protected readonly keeperNote = computed<string | null>(() => {
    const next = this.schedules.keeper();
    const keeper = this.chosen() ? next : (this.schedules.activeKeeper() ?? next);
    if (keeper === 'phone')
      return $localize`:@@tv.power.schedule.by-phone:Este celular desliga a TV: deixe-o ligado e nesta rede`;
    if (keeper === 'computer')
      return $localize`:@@tv.power.schedule.by-computer:O computador desliga a TV: deixe-o ligado`;
    switch (this.schedules.missing()) {
      case 'update':
        return $localize`:@@tv.power.schedule.needs-update:Atualize o app para este celular desligar a TV`;
      case 'computer':
        return $localize`:@@tv.power.schedule.needs-computer:Ligue o computador da TV para agendar`;
      default:
        return null;
    }
  });

  protected localTime(date: Date | string, timeZone = this.zone): string {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone,
    }).format(new Date(date));
  }

  protected lastResult(result: string | null): string {
    switch (result) {
      case 'off':
        return $localize`:@@tv.power.schedule.result-off:TV desligada`;
      case 'already_off':
        return $localize`:@@tv.power.schedule.result-already-off:TV já desligada`;
      case 'offline':
        return $localize`:@@tv.power.schedule.result-offline:Computador desligado`;
      case 'unsupported':
        return $localize`:@@tv.power.schedule.result-unsupported:Computador desatualizado`;
      case 'uncertain':
        return $localize`:@@tv.power.schedule.result-uncertain:Estado incerto`;
      case 'missed':
        return $localize`:@@tv.power.schedule.result-missed:Horário perdido: a TV não foi desligada`;
      case 'failed':
        return $localize`:@@tv.power.schedule.result-failed:Falha ao desligar`;
      case 'tv_changed':
        return $localize`:@@tv.power.schedule.result-tv-changed:Cancelado: a TV mudou de computador`;
      case 'permission_removed':
        return $localize`:@@tv.power.schedule.result-permission:Cancelado: acesso retirado`;
      case 'agent_revoked':
        return $localize`:@@tv.power.schedule.result-agent-revoked:Cancelado: computador removido`;
      case 'cancelled':
        return $localize`:@@tv.power.schedule.result-cancelled:Agendamento cancelado`;
      // A newer server may end it in a way this version does not know: only that it ended is certain.
      default:
        return $localize`:@@tv.power.schedule.result-ended:Agendamento encerrado`;
    }
  }

  protected async saveSchedule(chosen: Date): Promise<void> {
    if (this.busy() || this.window().leaving || this.moved()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.schedules.save(chosen.toISOString(), this.zone);
      if (failure) this.error.set(failure.message);
      else this.chosen.set(null);
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancelSchedule(): Promise<void> {
    if (this.busy() || this.window().leaving || this.moved()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.schedules.cancel();
      if (failure) this.error.set(failure.message);
    } finally {
      this.busy.set(false);
    }
  }
}

/**
 * This account may turn the TV on, the TV needs it and the request has a way out. The notice line, the power key and its
 * sheet all ask here, so they never disagree.
 */
export function offersTurnOn(store: TvStore, access: TvAccess): boolean {
  return store.turnsOn() && access.control();
}

/** O Modo Dormir vale para toda TV que roda o TV Livre (não a Samsung nem o Roku). */
export function showsSleep(kind: string | null | undefined): boolean {
  return kind !== 'samsung' && kind !== 'roku';
}
