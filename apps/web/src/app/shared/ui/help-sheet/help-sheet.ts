import {
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  afterNextRender,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { leaveDialog, onDialogBackdropClick, restoreDialogFocus } from '../dialog-motion';
import type { FailureHelp } from './failure-help';

/**
 * Folha "o que fazer agora": abre quando uma ação falha e diz, em uma frase, o que aconteceu e o que a pessoa pode
 * fazer. Sobe de baixo como as outras folhas do app (`ui-dialog` + `leaveDialog`) e é uma só no app inteiro: quem a
 * hospeda é `FailureHelpHost`, na raiz.
 *
 * O botão que repete a ação só aparece quando quem abriu passou um `retry` (`canRetry`); sem ele a folha só explica e
 * fecha. Esc, o toque fora e "Fechar" saem sem repetir nada.
 */
@Component({
  selector: 'app-help-sheet',
  templateUrl: './help-sheet.html',
  styleUrl: './help-sheet.css',
})
export class HelpSheet {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly destroyRef = inject(DestroyRef);
  private destroyed = false;
  private returnFocusTo: Element | null = null;

  /** O que aconteceu e o que fazer (ver `failure-help.ts`). */
  readonly help = input.required<FailureHelp>();
  /** Quem tinha o foco antes da folha abrir (o hospedeiro o guarda quando uma folha substitui outra). */
  readonly opener = input<Element | null>(null);
  /** Há uma ação para repetir: sem ela, a folha só explica e fecha. */
  readonly canRetry = input(false);
  /** A causa acabou: a folha sai sozinha, como no "Fechar". */
  readonly ended = input(false);
  /** A pessoa pediu para repetir a ação que falhou. */
  readonly retry = output<void>();
  /** A folha saiu (por qualquer motivo): quem a hospeda a tira do DOM. */
  readonly closed = output<void>();

  /** A folha já está descendo: nem repetir nem fechar de novo valem. */
  protected readonly leaving = signal(false);

  /** A folha já subiu: antes disso não há o que fechar. */
  private readonly shown = signal(false);

  constructor() {
    this.destroyRef.onDestroy(() => (this.destroyed = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha, deixa o resto da tela inerte e trata o Esc.
      this.returnFocusTo = this.opener() ?? document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.close());
      // O primeiro controle recebe o foco de propósito (e não o que o navegador escolher).
      dialog.querySelector<HTMLElement>('button:not([disabled])')?.focus();
      this.shown.set(true);
    });
    effect(() => {
      if (this.shown() && this.ended()) untracked(() => this.close());
    });
  }

  /** "Tentar de Novo": repete a ação que falhou, depois de a folha sair. */
  protected again(): void {
    if (this.leaving()) return;
    this.leave(() => this.retry.emit());
  }

  /** "Fechar", Esc e o toque fora: nada é repetido. */
  protected close(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é o hospedeiro; evita o fechamento duplo do navegador
    if (this.leaving()) return;
    this.leave(() => this.closed.emit());
  }

  /** Toca a descida da folha e só então fecha o diálogo e avisa quem a hospeda. */
  private leave(done: () => void): void {
    this.leaving.set(true);
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      // A folha já saiu do DOM (outra falha a substituiu durante a descida): quem a hospeda não deve ouvir mais nada dela.
      if (this.destroyed) return;
      dialog.close();
      restoreDialogFocus(this.returnFocusTo);
      done();
    });
  }
}
