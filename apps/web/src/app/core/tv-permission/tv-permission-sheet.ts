import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { WAIT_FOR_PAINT } from './after-paint';
import { PermissionAsk, TvPermissionService } from './tv-permission.service';
import { PromptLeaseHandle, TvPromptLease } from './tv-prompt-lease';

/** Em que ponto a folha está: explicando, esperando o aceite na TV, concluída ou com um problema a contar. */
export type PermissionPhase =
  | 'intro'
  | 'waiting'
  | 'granted'
  | 'noanswer'
  | 'unreachable'
  | 'unsupported'
  | 'timeout'
  | 'failed';

/** Do toque até o aviso estar na TV, qualquer que seja o passo parado. Depois dele vale o prazo do aceite. */
export const ASK_LIMIT_MS = 45_000;
/**
 * O computador ainda larga o pedido anterior (`busy`) ou o aval ainda não chegou a ele (`noscreen`): de quanto em quanto se
 * pede de novo, e quantas vezes. Ele o larga em até 6 s; depois disso o aviso que está na TV é de verdade, e vale esperar o
 * aceite dele.
 */
export const BUSY_RETRY_MS = 1500;
export const BUSY_TRIES = 5;
/** Respostas em que nada foi pedido à TV, e que passam sozinhas em segundos. */
const HELD_BACK: ReadonlySet<PermissionAsk> = new Set(['busy', 'noscreen']);

/** O ícone da TV (grade de 24), no mesmo estilo dos outros ícones do app: só caminhos. */
const TV_ICON = [
  'M4.5 6.5h15a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16V8a1.5 1.5 0 0 1 1.5-1.5z',
  'M9 20.5h6',
] as const;

/**
 * Folha curta "Permissão da TV": a TV Samsung esqueceu o UniOver e vai mostrar o aviso "Permitir" na tela dela. Explica em
 * uma frase e oferece "Pedir Agora" (o agente faz a TV mostrar o aviso uma vez) ou "Depois". Ao tocar, o texto que diz o que
 * vai aparecer na TV vem primeiro; só então o aval do celular abre e o pedido sai. Depois espera o aceite na TV, conferindo
 * a API de tempos em tempos e mantendo o aval; ir para o fundo acaba com ele e com a espera (a folha oferece tentar de novo).
 * Todo pedido termina, com o texto de quem não respondeu: a parte até o aviso tem um prazo só (`ASK_LIMIT_MS`), e o aceite
 * tem o dele. É reaproveitável: a mesma folha abre das Configurações da TV.
 *
 * `later` avisa que a pessoa adiou (o hospedeiro esconde a TV até a próxima visita); `closed` avisa que a folha saiu
 * (`true` quando a TV passou a reconhecer o UniOver). `stillNeeded` diz de onde ler se a TV ainda precisa do aceite
 * (padrão: a lista da própria conta).
 */
@Component({
  selector: 'app-tv-permission-sheet',
  templateUrl: './tv-permission-sheet.html',
  styleUrl: './tv-permission-sheet.css',
})
export class TvPermissionSheet {
  private readonly permission = inject(TvPermissionService);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  /** O aval aberto desta vez e o número da vez: uma espera velha não mexe na tentativa nova. */
  private lease: PromptLeaseHandle | null = null;
  private run = 0;
  private limit: ReturnType<typeof setTimeout> | undefined;

  readonly tvId = input.required<string>();
  readonly tvName = input.required<string>();
  /** Mais de uma TV na fila: o nome ajuda a saber de qual é o aviso. */
  readonly showName = input(false);
  readonly stillNeeded = input<(() => Promise<boolean>) | null>(null);
  readonly later = output<void>();
  readonly closed = output<boolean>();

  protected readonly phase = signal<PermissionPhase>('intro');
  protected readonly leaving = signal(false);
  protected readonly tvIcon = TV_ICON;
  protected readonly busy = computed(() => this.phase() === 'waiting');
  protected readonly canRetry = computed(() =>
    ['noanswer', 'unreachable', 'timeout', 'failed'].includes(this.phase()),
  );

  constructor() {
    // Folha tirada da tela por fora: a vez acaba como em uma saída, com o aval.
    inject(DestroyRef).onDestroy(() => {
      this.run++;
      clearTimeout(this.limit);
      this.lease?.release();
    });
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha e deixa o resto da tela inerte: nada é usado antes desta resposta.
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.postpone());
      dialog.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    });
  }

  /**
   * "Pedir Agora" e "Tentar de Novo": o texto do que vai aparecer na TV vai à tela, o aval do celular abre e só então o
   * agente faz a TV mostrar o aviso uma vez. O aval fica até a folha sair, o aceite chegar, o pedido falhar ou o tempo
   * acabar.
   */
  protected async ask(): Promise<void> {
    if (this.busy() || this.leaving()) return;
    const run = ++this.run;
    this.phase.set('waiting');
    clearTimeout(this.limit);
    this.limit = setTimeout(() => this.unanswered(run), ASK_LIMIT_MS);
    await this.paint();
    if (run !== this.run || this.leaving()) return;
    const lease = await this.leases.hold(this.tvId(), () => this.lostLease(run));
    try {
      if (run !== this.run || this.leaving()) return;
      this.lease = lease;
      if (lease.lost()) {
        this.phase.set('timeout');
        return;
      }
      const stopped = () => run !== this.run || this.leaving() || lease.lost();
      let outcome = await this.permission.ask(this.tvId());
      for (let left = BUSY_TRIES; HELD_BACK.has(outcome) && left > 0 && !stopped(); left--) {
        await new Promise<void>((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
        if (!stopped()) outcome = await this.permission.ask(this.tvId());
      }
      if (stopped()) return;
      const failure = this.failureOf(outcome);
      if (failure) {
        this.phase.set(failure);
        return;
      }
      clearTimeout(this.limit);
      const check = this.stillNeeded() ?? (() => this.permission.stillPending(this.tvId()));
      const granted = await this.permission.waitForGrant(check, {
        stop: stopped,
      });
      if (run !== this.run || this.leaving()) return;
      this.phase.set(granted ? 'granted' : 'timeout');
    } finally {
      if (run === this.run) clearTimeout(this.limit);
      lease.release();
      if (this.lease === lease) this.lease = null;
    }
  }

  /** O prazo até o aviso acabou com um passo parado: a vez termina aqui, e o que ele responder depois não vale. */
  private unanswered(run: number): void {
    if (run !== this.run || this.leaving() || !this.busy()) return;
    this.run++;
    this.lease?.release();
    this.lease = null;
    this.phase.set('noanswer');
  }

  /** A tela foi para o fundo (ou a página fechou): o aval acabou, a espera para e a pessoa vê "Tentar de Novo" ao voltar. */
  private lostLease(run: number): void {
    if (run !== this.run || this.leaving()) return;
    this.phase.set('timeout');
  }

  /** "Depois" e Esc: adia só nesta visita (o hospedeiro lembra). */
  protected postpone(event?: Event): void {
    event?.preventDefault();
    if (this.leaving()) return;
    if (this.phase() !== 'granted') this.later.emit();
    this.leave(this.phase() === 'granted');
  }

  private failureOf(outcome: PermissionAsk): PermissionPhase | null {
    switch (outcome) {
      case 'asked':
      case 'busy':
        // Com o aviso já na tela da TV, esperar o aceite é o certo.
        return null;
      case 'noscreen':
      case 'noanswer':
        return 'noanswer';
      case 'unreachable':
        return 'unreachable';
      case 'unsupported':
        return 'unsupported';
      default:
        return 'failed';
    }
  }

  /** Toca a descida da folha e só então fecha o diálogo e avisa o hospedeiro, que a tira do DOM. */
  private leave(granted: boolean): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.lease?.release();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      dialog.close();
      restoreDialogFocus(this.opener);
      this.closed.emit(granted);
    });
  }
}
