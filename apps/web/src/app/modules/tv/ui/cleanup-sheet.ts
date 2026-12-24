import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { cleanupReasonText } from '../../../shared/tv-cleanup-text';
import { PhoneTools } from '../data/transport/phone-tools';
import { isPhoneTv } from '../data/transport/phone-tvs';
import { TvAutoCleanup } from '../data/tv-auto-cleanup';
import { freedMegabytes } from '../data/tv-cleanup';
import { describeFailure } from '../data/tv-errors';
import { TvStore } from '../data/tv-store';
import { clockText, dayClockText } from '../data/tv-types';
import {
  closeDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import { leaveSheet } from './sheet-motion';

/**
 * Folha "Limpar a TV?": sobe de baixo, sem botão de fechar (a saída é "Cancelar" ou Esc), no mesmo padrão da folha de
 * desligar. Limpar sempre alivia a memória; só fecha apps em segundo plano (nunca o que está passando agora) se o
 * interruptor desta TV estiver ligado, e o texto da folha diz qual dos dois vale. Nada disso
 * derruba a conexão do controle. A limpeza leva alguns segundos, então ao confirmar a folha sai na hora e o pedido
 * segue pelo `TvStore` (o botão do painel mostra "Limpando…" e o resultado volta como aviso): uma folha modal aberta
 * por até 25 s deixaria o resto do controle parado. A sheet mostra também a última limpeza, que antes ficava no painel Apps. O `closed` só sai depois da saída suave, para a página não
 * desmontar a folha no meio dela.
 *
 * No app, sem o PC da TV, quem limpa é o celular: aí a folha fica aberta e conta ela mesma o andamento e o resultado, que
 * só este aparelho conhece.
 */
@Component({
  selector: 'app-tv-cleanup-sheet',
  templateUrl: './cleanup-sheet.html',
  styleUrl: './cleanup-sheet.css',
})
export class CleanupSheet {
  protected readonly store = inject(TvStore);
  private readonly tools = inject(PhoneTools);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  /** O interruptor desta TV: ligado, a limpeza fecha apps em segundo plano; desligado (ou sem saber), só libera memória. */
  protected readonly closesBackground = computed(
    () => this.store.selectedTv()?.allowBackgroundAppClosing === true,
  );

  /** A última limpeza em uma frase (feita ou pulada), para quem vai decidir se limpa de novo; vazia sem nenhuma. */
  protected readonly lastText = computed(() => {
    const result = this.store.lastCleanup();
    if (!result) return '';
    if (result.result === 'skipped') {
      const reason = cleanupReasonText(result.reason);
      return $localize`:@@tv.cleanup.last-skipped:Limpeza pulada: ${reason}:reason:.`;
    }
    // Os números moram aqui, não no aviso passageiro: aqui eles são lidos com calma.
    const freed = freedMegabytes(result);
    return freed === null
      ? $localize`:@@tv.cleanup.last-done:Limpeza feita às ${clockText(result.at)}:time:.`
      : $localize`:@@tv.cleanup.last-result:Limpeza feita às ${clockText(result.at)}:time:, liberou ${freed}:mb: MB.`;
  });

  /** The TV, when the phone is the one to clean it. */
  private readonly phoneTv = computed(() => {
    const tvId = this.store.selectedTv()?.id;
    const pcOn = !isPhoneTv(tvId) && this.store.state()?.agentOnline === true;
    return pcOn ? null : this.tools.find('cleanup', tvId);
  });
  /** What the phone does by itself on this TV, and the choice of the person. */
  protected readonly auto = inject(TvAutoCleanup);
  /** The last automatic cleaning by the phone, in one line; empty without one. */
  protected readonly autoText = computed(() => {
    const last = this.auto.last();
    if (!last) return '';
    const when = dayClockText(last.at);
    const freed = freedMegabytes(last);
    return freed === null
      ? $localize`:@@tv.cleanup.auto-last:Última: ${when}:when:.`
      : $localize`:@@tv.cleanup.auto-last-freed:Última: ${when}:when:, liberou ${freed}:mb: MB.`;
  });
  protected readonly running = signal(false);
  /** How the cleanup of the phone ended, in one sentence. */
  protected readonly outcome = signal<string | null>(null);
  protected readonly finished = signal(false);

  readonly closed = output<void>();

  /** A saída já começou: nem um segundo toque nem um segundo pedido valem mais. */
  private leaving = false;

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na folha (começa em "Cancelar"), deixa o resto inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.cancel());
    });
  }

  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    this.leave();
  }

  protected confirm(): void {
    if (this.leaving || this.running() || !this.store.canSend() || this.store.cleaning()) return;
    if (this.phoneTv()) {
      void this.cleanByPhone();
      return;
    }
    // Sem esperar: o andamento e o resultado são do `TvStore`, que mostra "Limpando…" e o aviso no fim.
    void this.store.cleanup();
    this.leave();
  }

  private async cleanByPhone(): Promise<void> {
    this.running.set(true);
    this.outcome.set(null);
    try {
      const report = await this.tools.cleanup(this.phoneTv()!, this.closesBackground());
      const freed = freedMegabytes({ freedMb: report.freedMb ?? null });
      this.finished.set(true);
      this.outcome.set(
        report.failedSteps.length > 0
          ? $localize`:@@tv.cleanup.some-failed:A limpeza terminou, mas algumas etapas não deram certo. Confira a TV.`
          : freed === null
            ? $localize`:@@tv.cleanup.done:TV limpa.`
            : $localize`:@@tv.cleanup.done-freed:TV limpa. Liberou ${freed}:mb: MB.`,
      );
    } catch (error) {
      this.outcome.set(describeFailure(error, 'cleanup').message);
    } finally {
      this.running.set(false);
    }
  }

  private leave(): void {
    if (this.leaving) return;
    this.leaving = true;
    const dialog = this.dialog().nativeElement;
    leaveSheet(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
