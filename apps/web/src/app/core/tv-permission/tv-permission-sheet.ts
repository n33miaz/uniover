import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { TvScene, TvSceneName, TvScenePose } from '../../shared/ui/tv-scene';
import { WAIT_FOR_PAINT } from './after-paint';
import { TV_CHOICE_RIGHT, openTvChoice, tvElsewhereWords } from './tv-choice';
import { GRANT_TIMEOUT_MS, PermissionAsk, TvPermissionService } from './tv-permission.service';
import { PromptLeaseHandle, TvPromptLease } from './tv-prompt-lease';

/** Em que ponto a folha está: explicando, esperando o aceite na TV, concluída ou com um problema a contar. */
export type PermissionPhase =
  | 'intro'
  | 'waiting'
  | 'granted'
  | 'noanswer'
  | 'unreachable'
  | 'standby'
  | 'unsupported'
  | 'timeout'
  | 'failed'
  /** The PC drives another TV: for who may choose this one, and for who may not. */
  | 'elsewhere'
  | 'elsewhereLocked';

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

/** How long the accept stays on screen before the sheet closes by itself. */
export const GRANTED_CLOSE_MS = 2200;
/** How often the time left around the TV is measured. */
const TICK_MS = 1000;

/** What a phase shows: the drawing, the words and the one main action (none while the TV waits for the accept). */
interface PhaseView {
  readonly scene: TvSceneName;
  readonly title: string;
  readonly text: string;
  readonly main: 'ask' | 'retry' | 'choose' | 'close' | null;
  readonly problem?: true;
}

function phaseViews(): Record<PermissionPhase, PhaseView> {
  const elsewhere = tvElsewhereWords();
  return {
    intro: {
      scene: 'preview',
      title: $localize`:@@tv.permission.intro.title:Permissão da TV`,
      text: $localize`:@@tv.permission.intro.text:A TV vai mostrar um pedido para você aceitar com OK no controle dela.`,
      main: 'ask',
    },
    waiting: {
      scene: 'allow',
      title: $localize`:@@tv.permission.waiting.title:Aceite na TV`,
      text: $localize`:@@tv.permission.waiting.text:Quando o pedido aparecer, aperte OK no controle dela.`,
      main: null,
    },
    granted: {
      scene: 'done',
      title: $localize`:@@tv.permission.granted.title:Pronto`,
      text: $localize`:@@tv.permission.granted.text:A TV já reconhece o UniOver.`,
      main: 'close',
    },
    noanswer: {
      scene: 'silent',
      title: $localize`:@@tv.permission.noanswer.title:Pedido sem Resposta`,
      text: $localize`:@@tv.permission.noanswer.text:Espere um instante e tente de novo.`,
      main: 'retry',
      problem: true,
    },
    unreachable: {
      scene: 'off',
      title: $localize`:@@tv.permission.unreachable.title:A TV Não Respondeu`,
      text: $localize`:@@tv.permission.unreachable.text:Ligue a TV na mesma rede do computador e tente de novo.`,
      main: 'retry',
      problem: true,
    },
    standby: {
      scene: 'off',
      title: $localize`:@@tv.permission.standby.title:A TV Está Desligada`,
      text: $localize`:@@tv.permission.standby.text:Ligue a TV e tente de novo.`,
      main: 'retry',
      problem: true,
    },
    unsupported: {
      scene: 'update',
      title: $localize`:@@tv.permission.unsupported.title:Pedido Indisponível`,
      text: $localize`:@@tv.permission.unsupported.text:Atualize o UniOver no computador da TV e peça de novo.`,
      main: 'close',
      problem: true,
    },
    timeout: {
      scene: 'expired',
      title: $localize`:@@tv.permission.timeout.title:Ninguém Aceitou na TV`,
      text: $localize`:@@tv.permission.timeout.text:Tente de novo e aperte OK no controle dela.`,
      main: 'retry',
      problem: true,
    },
    failed: {
      scene: 'failed',
      title: $localize`:@@tv.permission.failed.title:Não Deu Certo`,
      text: $localize`:@@tv.permission.failed.text:Espere um instante e tente de novo.`,
      main: 'retry',
      problem: true,
    },
    elsewhere: {
      scene: 'silent',
      title: elsewhere.title,
      text: elsewhere.choose,
      main: 'choose',
      problem: true,
    },
    elsewhereLocked: {
      scene: 'locked',
      title: elsewhere.title,
      text: elsewhere.ask,
      main: 'close',
      problem: true,
    },
  };
}

/**
 * Folha curta "Permissão da TV": a TV Samsung esqueceu o UniOver e vai mostrar o aviso "Permitir" na tela dela. Explica em
 * uma frase e oferece "Pedir Agora" (o agente faz a TV mostrar o aviso uma vez) ou "Depois". Aberta por um toque que já era
 * o pedido (`askNow`), ela pede sozinha. O texto que diz o que vai aparecer na TV vem sempre primeiro; só então o aval do celular abre e o pedido sai. Depois espera o aceite na TV, conferindo
 * a API de tempos em tempos e mantendo o aval; ir para o fundo acaba com ele e com a espera (a folha oferece tentar de novo).
 * Todo pedido termina, com o texto de quem não respondeu: a parte até o aviso tem um prazo só (`ASK_LIMIT_MS`), e o aceite
 * tem o dele, desenhado em volta da TV. É reaproveitável: a mesma folha abre das Configurações da TV.
 *
 * `later` avisa que a pessoa adiou (o hospedeiro esconde a TV até a próxima visita); `closed` avisa que a folha saiu
 * (`true` quando a TV passou a reconhecer o UniOver). `stillNeeded` diz de onde ler se a TV ainda precisa do aceite
 * (padrão: a lista da própria conta).
 */
@Component({
  selector: 'app-tv-permission-sheet',
  imports: [NgTemplateOutlet, TvScene],
  templateUrl: './tv-permission-sheet.html',
  styleUrls: ['../../shared/ui/scene-sheet.css', './tv-permission-sheet.css'],
})
export class TvPermissionSheet implements OnInit {
  private readonly permission = inject(TvPermissionService);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly mayChoose = inject(TV_CHOICE_RIGHT);
  private readonly router = inject(Router);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  /** O aval aberto desta vez e o número da vez: uma espera velha não mexe na tentativa nova. */
  private lease: PromptLeaseHandle | null = null;
  private run = 0;
  private limit: ReturnType<typeof setTimeout> | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private closing: ReturnType<typeof setTimeout> | undefined;

  readonly tvId = input.required<string>();
  readonly tvName = input.required<string>();
  /** The tap that opened the sheet was the request of the person: it asks by itself. Read once, on opening. */
  readonly askNow = input(false);
  readonly closeAfterMs = input(GRANTED_CLOSE_MS);
  readonly stillNeeded = input<(() => Promise<boolean>) | null>(null);
  /** A request starts now: the tap that opened the sheet is spent. */
  readonly asking = output<void>();
  readonly later = output<void>();
  readonly closed = output<boolean>();

  protected readonly phase = signal<PermissionPhase>('intro');
  protected readonly leaving = signal(false);
  /** How much of the time to accept is left, from 1 to 0. */
  protected readonly left = signal(1);
  /** The steps of the menu of the TV are open. */
  protected readonly helping = signal(false);
  /** The arrow of the button that opens the steps. */
  protected readonly arrow = 'M6 9l6 6 6-6';
  private readonly views = phaseViews();
  protected readonly allViews = Object.values(this.views);
  protected readonly view = computed(() => this.views[this.phase()]);
  protected readonly busy = computed(() => this.phase() === 'waiting');
  protected readonly pose = computed<TvScenePose>(() => {
    if (this.helping()) return 'small';
    return this.busy() || this.phase() === 'timeout' ? 'top' : 'middle';
  });

  constructor() {
    // Folha tirada da tela por fora: a vez acaba como em uma saída, com o aval.
    inject(DestroyRef).onDestroy(() => {
      this.run++;
      clearTimeout(this.limit);
      this.stopClocks();
      this.lease?.release();
    });
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha e deixa o resto da tela inerte: nada é usado antes desta resposta.
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.postpone());
      dialog.querySelector<HTMLElement>('button:not([disabled])')?.focus();
      if (this.askNow()) void this.send();
    });
    afterRenderEffect(() => {
      this.phase();
      this.keepFocus();
    });
  }

  /** Asking by itself, the sheet is born waiting: the first screen never flashes before the drawing of the request. */
  ngOnInit(): void {
    if (this.askNow()) this.phase.set('waiting');
  }

  /**
   * "Pedir Agora" e "Tentar de Novo": o texto do que vai aparecer na TV vai à tela, o aval do celular abre e só então o
   * agente faz a TV mostrar o aviso uma vez. O aval fica até a folha sair, o aceite chegar, o pedido falhar ou o tempo
   * acabar.
   */
  protected async ask(): Promise<void> {
    if (this.busy() || this.leaving()) return;
    await this.send();
  }

  private async send(): Promise<void> {
    const run = ++this.run;
    this.asking.emit();
    this.show('waiting');
    clearTimeout(this.limit);
    this.limit = setTimeout(() => this.unanswered(run), ASK_LIMIT_MS);
    await this.paint();
    if (run !== this.run || this.leaving()) return;
    const lease = await this.leases.hold(this.tvId(), () => this.lostLease(run));
    try {
      if (run !== this.run || this.leaving()) return;
      this.lease = lease;
      if (lease.lost()) {
        this.show('timeout');
        return;
      }
      const stopped = () => run !== this.run || this.leaving() || lease.lost();
      let outcome = await this.permission.ask(this.tvId());
      for (let left = BUSY_TRIES; HELD_BACK.has(outcome) && left > 0 && !stopped(); left--) {
        await new Promise<void>((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
        if (!stopped()) outcome = await this.permission.ask(this.tvId());
      }
      if (stopped()) return;
      if (outcome === 'elsewhere') {
        const may = await this.mayChoose(this.tvId()).catch(() => false);
        if (!stopped()) this.show(may ? 'elsewhere' : 'elsewhereLocked');
        return;
      }
      const failure = this.failureOf(outcome);
      if (failure) {
        this.show(failure);
        return;
      }
      clearTimeout(this.limit);
      const check = this.stillNeeded() ?? (() => this.permission.stillPending(this.tvId()));
      this.countDown(GRANT_TIMEOUT_MS);
      const granted = await this.permission.waitForGrant(check, {
        timeoutMs: GRANT_TIMEOUT_MS,
        stop: stopped,
      });
      if (run !== this.run || this.leaving()) return;
      if (granted) this.show('granted');
      // A lost lease already showed it, and the person may be reading the steps.
      else if (this.busy()) this.show('timeout');
    } finally {
      if (run === this.run) clearTimeout(this.limit);
      lease.release();
      if (this.lease === lease) this.lease = null;
    }
  }

  /** Every change of phase goes through here: no clock of the phase before stays. */
  private show(phase: PermissionPhase): void {
    this.stopClocks();
    this.helping.set(false);
    this.left.set(1);
    this.phase.set(phase);
    if (phase === 'granted') {
      this.closing = setTimeout(() => this.leave(true), this.closeAfterMs());
    }
  }

  /** The line around the TV follows the deadline of the accept. */
  private countDown(limitMs: number): void {
    const end = Date.now() + limitMs;
    this.ticker = setInterval(
      () => this.left.set(Math.max(0, (end - Date.now()) / limitMs)),
      TICK_MS,
    );
  }

  private stopClocks(): void {
    clearInterval(this.ticker);
    clearTimeout(this.closing);
  }

  /** The button that had the focus left with its phase: the main one of the new phase takes it. */
  private keepFocus(): void {
    const dialog = this.dialog().nativeElement;
    const at = document.activeElement;
    if (!dialog.open || this.leaving() || (at !== dialog && dialog.contains(at))) return;
    dialog.querySelector<HTMLElement>('.footer .primary, .footer button')?.focus();
  }

  /** O prazo até o aviso acabou com um passo parado: a vez termina aqui, e o que ele responder depois não vale. */
  private unanswered(run: number): void {
    if (run !== this.run || this.leaving() || !this.busy()) return;
    this.run++;
    this.lease?.release();
    this.lease = null;
    this.show('noanswer');
  }

  /** A tela foi para o fundo (ou a página fechou): o aval acabou, a espera para e a pessoa vê "Tentar de Novo" ao voltar. */
  private lostLease(run: number): void {
    if (run !== this.run || this.leaving()) return;
    this.show('timeout');
  }

  /** "Escolher Esta TV": the person chooses it in "Conectar nova TV"; this sheet stays away for this visit. */
  protected choose(): void {
    if (this.leaving()) return;
    openTvChoice(this.router, this.tvId());
    this.postpone();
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
      case 'offline':
      case 'noanswer':
        return 'noanswer';
      case 'unreachable':
      case 'standby':
      case 'unsupported':
        return outcome;
      default:
        return 'failed';
    }
  }

  /** Toca a descida da folha e só então fecha o diálogo e avisa o hospedeiro, que a tira do DOM. */
  private leave(granted: boolean): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.stopClocks();
    this.lease?.release();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      dialog.close();
      restoreDialogFocus(this.opener);
      this.closed.emit(granted);
    });
  }
}
