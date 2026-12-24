import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { TvPowerSchedule } from '../data/tv-api';
import { TvAccess } from '../data/tv-access';
import { TvPowerSchedules } from '../data/tv-power-schedule';
import { TvStore } from '../data/tv-store';
import { TvLivreApi } from '../livre/data/livre-api';
import { describeLivreFailure } from '../livre/data/livre-errors';
import { tvNeedsSleepAgentUpdate } from '../livre/data/livre-types';
import { SessionState } from '../../../core/session/session-state';
import {
  closeDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import { PressFx } from '../../../shared/ui/press-fx';
import { leaveSheet } from './sheet-motion';
import { TvIcon } from '../../../shared/ui/tv-icon';

/**
 * Janela de desligar: abre no centro, sem título visível nem botão de fechar (a saída é tocar fora ou Esc), com até
 * três opções do mesmo formato. "Desligar" (destaque, no topo) é a única ação perigosa do controle: sem o emissor
 * infravermelho a TV só volta com o controle original. Por decisão do dono a confirmação é só esta janela (sem
 * passkey). "Agendar desligamento" abre os tempos prontos (15 min, 30 min, 1 h, 2 h) e "Escolher horário"; com um
 * agendamento valendo mostra "Desliga às HH:MM", o tempo que falta, e permite cancelá-lo; uma linha diz quem desliga a
 * TV na hora, o computador ou este celular. "Modo dormir" segue as regras
 * de sempre (não na Samsung; o convidado precisa do agente atualizado). O foco começa na própria janela, nunca na ação
 * destrutiva. Se um pedido falhar, o motivo aparece aqui dentro e a janela continua aberta; se der certo, ela fecha e o
 * aviso fica na tela. A entrada e a saída são suaves (CSS); o `closed` só sai depois da saída, para a página não
 * desmontar a janela no meio dela.
 */
@Component({
  selector: 'app-power-sheet',
  imports: [PressFx, TvIcon],
  templateUrl: './power-sheet.html',
  styleUrl: './power-sheet.css',
})
export class PowerSheet {
  protected readonly store = inject(TvStore);
  /** O agendamento da TV, esteja ele no servidor ou neste celular. */
  protected readonly schedules = inject(TvPowerSchedules);
  /** Desligar e agendar são de quem tem a permissão de desligar; quem só controla a TV vê apenas "Apagar a Tela". */
  protected readonly canPower = inject(TvAccess).power;
  private readonly livre = inject(TvLivreApi);
  private readonly destroy = inject(DestroyRef);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  readonly closed = output<void>();

  protected readonly busy = signal(false);
  /** A opção Agendar desligamento aberta (os tempos, o horário e o agendamento que vale). Começa fechada. */
  protected readonly scheduleOpen = signal(false);
  /** O nome da janela para o leitor de tela: sem título visível, ele diz o que ela faz. */
  protected readonly dialogLabel = computed(() =>
    this.canPower()
      ? $localize`:@@tv.power.title:Desligar a TV`
      : $localize`:@@tv.power.title-sleep:Apagar a tela`,
  );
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
  protected readonly chosen = signal<Date | null>(null);
  /** O tempo pronto escolhido (em minutos), ou "personalizar" (o horário do dia), ou nada. */
  protected readonly selected = signal<number | 'custom' | null>(null);
  /** Os tempos prontos do agendamento. */
  protected readonly chips: readonly { readonly minutes: number; readonly label: string }[] = [
    { minutes: 15, label: $localize`:@@tv.power.schedule.quarter-hour:15 min` },
    { minutes: 30, label: $localize`:@@tv.power.schedule.half-hour:30 min` },
    { minutes: 60, label: $localize`:@@tv.power.schedule.one-hour:1 h` },
    { minutes: 120, label: $localize`:@@tv.power.schedule.two-hours:2 h` },
  ];
  /** O relógio da folha: o "em 25 min" se renova com a leitura periódica do agendamento. */
  private readonly now = signal(Date.now());
  protected readonly dayTime = signal('22:00');
  protected readonly zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** A saída já começou: nem um segundo toque nem um segundo pedido valem mais. */
  private leaving = false;

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na janela, deixa o resto inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // A primeira opção é destrutiva: o foco entra na própria janela, e o Tab leva às opções.
      dialog.focus({ preventScroll: true });
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.cancel());
      void this.schedules.refresh();
      // A folha pode ficar aberta no disparo; a leitura periódica traz o desfecho sem reenviar comando.
      const poll = window.setInterval(() => {
        this.now.set(Date.now());
        if (this.schedules.active()) void this.schedules.refresh();
      }, 15_000);
      this.destroy.onDestroy(() => window.clearInterval(poll));
    });
  }

  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    if (!this.busy()) this.leave();
  }

  protected async confirm(): Promise<void> {
    if (this.busy() || this.leaving) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.store.powerOff();
      if (failure) {
        this.error.set(failure.message);
        return;
      }
      this.leave();
    } finally {
      // Na saída os botões seguem travados: a folha está sumindo e não pode pedir de novo.
      if (!this.leaving) this.busy.set(false);
    }
  }

  /**
   * "Modo Dormir" (apagar a tela): abre o Modo Dormir do TV Livre (tela preta; qualquer botão acorda). É a saída mais curta para quem
   * quer a TV escura sem desligá-la. Sem o TV Livre na TV, o computador o instala antes no pedido do dono (leva alguns
   * segundos, com o botão ocupado); o de um convidado volta pedindo que o dono prepare a TV. Como o desligamento, fecha a folha se der certo e explica aqui dentro se não der.
   */
  protected async blackOut(): Promise<void> {
    if (this.busy() || this.leaving || this.sleepNeedsUpdate()) return;
    this.busy.set(true);
    this.sleeping.set(true);
    this.error.set(null);
    try {
      await this.livre.sleep();
      this.leave();
    } catch (failure) {
      this.error.set(describeLivreFailure(failure).message);
    } finally {
      this.sleeping.set(false);
      if (!this.leaving) this.busy.set(false);
    }
  }

  protected toggleSchedule(): void {
    this.scheduleOpen.update((open) => !open);
  }

  protected chooseMinutes(minutes: number): void {
    this.error.set(null);
    this.selected.set(minutes);
    this.chosen.set(new Date(Date.now() + minutes * 60_000));
  }

  /** "Escolher horário": mostra o campo do horário do dia e já propõe o horário que ele traz. */
  protected chooseCustom(): void {
    this.error.set(null);
    this.selected.set('custom');
    this.chooseDayTime();
  }

  /** "Desliga às 21:40" do agendamento que vale: só a hora no dia de hoje; com a data quando é outro dia. */
  protected activeTime(active: TvPowerSchedule): string {
    const due = new Date(active.dueAtUtc);
    const sameDay = due.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat('pt-BR', {
      ...(sameDay ? {} : { dateStyle: 'short' as const }),
      timeStyle: 'short',
      timeZone: active.timeZone,
    }).format(due);
  }

  /** O tempo que falta para o desligamento agendado ("em 25 min", "em 1 h 5 min"); vazio se já passou. */
  protected readonly remaining = computed<string | null>(() => {
    const active = this.schedules.active();
    if (!active) return null;
    const minutes = Math.round((new Date(active.dueAtUtc).getTime() - this.now()) / 60_000);
    if (minutes <= 0) return null;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return $localize`:@@tv.power.schedule.in-minutes:em ${minutes}:minutes: min`;
    return rest === 0
      ? $localize`:@@tv.power.schedule.in-hours:em ${hours}:hours: h`
      : $localize`:@@tv.power.schedule.in-hours-minutes:em ${hours}:hours: h ${rest}:minutes: min`;
  });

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

  /** Só a hora (HH:MM) de um instante, no fuso do aparelho. */
  protected clock(date: Date): string {
    return new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' }).format(date);
  }

  protected chooseDayTime(): void {
    const [hours, minutes] = this.dayTime().split(':').map(Number);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return;
    const next = new Date();
    next.setHours(hours, minutes, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    this.chosen.set(next);
  }

  protected updateDayTime(event: Event): void {
    this.dayTime.set((event.target as HTMLInputElement).value);
    this.chooseDayTime();
  }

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
      default:
        return $localize`:@@tv.power.schedule.result-cancelled:Agendamento cancelado`;
    }
  }

  protected async saveSchedule(): Promise<void> {
    const chosen = this.chosen();
    if (!chosen || this.busy() || this.leaving) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.schedules.save(chosen.toISOString(), this.zone);
      if (failure) this.error.set(failure.message);
      else {
        this.chosen.set(null);
        this.selected.set(null);
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancelSchedule(): Promise<void> {
    if (this.busy() || this.leaving) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const failure = await this.schedules.cancel();
      if (failure) this.error.set(failure.message);
    } finally {
      this.busy.set(false);
    }
  }

  private leave(): void {
    this.leaving = true;
    const dialog = this.dialog().nativeElement;
    leaveSheet(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}

/** O Modo Dormir vale para toda TV que roda o TV Livre (não a Samsung nem o Roku). */
export function showsSleep(kind: string | null | undefined): boolean {
  return kind !== 'samsung' && kind !== 'roku';
}
