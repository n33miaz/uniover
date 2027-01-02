import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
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
  TV_CHOICE_RIGHT,
  isTvNotSelected,
  openTvChoice,
} from '../../../core/tv-permission/tv-choice';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { StepTimeout, withDeadline } from '../data/tv-add-flow-switch';
import { ADD_CODE_MS, ADD_KIND_ACCEPT, ADD_WAIT_MS } from '../data/tv-add-steps';
import { TvApi } from '../data/tv-api';
import { tvShortName } from '../data/tv-name';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import type { UniOverTvRef } from '../../../core/native/native-plugins';
import { isAnotherTv } from '../data/transport/phone-errors';
import { PhonePairing } from '../data/transport/phone-pairing';
import { type PhoneTv, PhoneTvs, familyKind, isDeviceTv } from '../data/transport/phone-tvs';
import type { TvKind } from '../data/tv-types';
import { cleanPairCode, isPairCode, pairFailureOf } from '../data/tv-pair';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import { TvScene, TvScenePose } from '../../../shared/ui/tv-scene';
import { PairPhase, pairViews } from './pair-sheet-views';
import { TvCodeBoxes } from './tv-code-boxes';

export type { PairPhase } from './pair-sheet-views';

/**
 * Quanto a folha espera o estado da TV sair de "não pareada" depois de o computador aceitar o código (a sessão reabre à
 * parte, em segundos), e de quanto em quanto tempo olha.
 */
export const PAIR_CONFIRM_MS = 20_000;
export const PAIR_CONFIRM_POLL_MS = 250;
/** Quanto a folha espera o "Permitir" na tela da TV. */
export const PAIR_ALLOW_MS = 60_000;
/** How long the paired TV stays on screen before the sheet closes by itself. */
export const PAIR_DONE_CLOSE_MS = 2200;

/** How often the time left around the TV is measured. */
const TICK_MS = 1000;

function failurePhase(error: unknown): PairPhase {
  if (error instanceof StepTimeout) return 'unreachable';
  if (isAnotherTv(error)) return 'another';
  const failure = pairFailureOf(error);
  return failure === 'code' ? 'refused' : failure;
}

/**
 * Folha "Parear a TV": o dono refaz o pareamento da Android TV sem sair do app. O toque que abre
 * a folha já é o pedido (nada é repetido sozinho; o texto vem sempre antes dele): a TV mostra um código de 6 caracteres, ele o digita (o sexto já o
 * envia) e o computador da TV conclui e reabre a sessão: a folha só dá a TV por pareada quando o estado dela deixa de ser "não
 * pareada" (se não deixar, diz que a TV não aceitou). Fechar a folha com o código na tela da TV avisa o computador, que
 * larga o pareamento. O código só existe no campo desta folha: nunca vai para a URL, o armazenamento do navegador
 * nem o registro, e some quando a folha fecha. O `closed` sai depois da saída suave (a página tira a folha do DOM).
 *
 * Quando quem perdeu o pareamento é este celular (`PhoneTvs`), é ele que procura a TV, pede o código (ou espera o
 * "Permitir") e conclui, sem passar pelo servidor; a TV pareada de novo continua sendo a mesma da lista. O mesmo vale para
 * uma TV da conta sem PC que outro celular pareou: este é ligado a ela, sem criar outra.
 */
@Component({
  selector: 'app-tv-pair-sheet',
  imports: [NgTemplateOutlet, TvCodeBoxes, TvScene],
  templateUrl: './pair-sheet.html',
  styleUrls: [
    '../../../shared/ui/tv-drawing.css',
    './tv-cards.css',
    '../../../shared/ui/scene-sheet.css',
    './pair-sheet.css',
  ],
})
export class PairSheet {
  private readonly api = inject(TvApi);
  private readonly store = inject(TvStore);
  private readonly selection = inject(TvSelection);
  private readonly prefs = inject(TvPrefs);
  private readonly phones = inject(PhoneTvs);
  private readonly pairing = inject(PhonePairing);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly mayChoose = inject(TV_CHOICE_RIGHT);
  private readonly router = inject(Router);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private leaving = false;
  /** O aval do celular: vale do pedido do código até concluir, falhar ou fechar a folha. */
  private lease: PromptLeaseHandle | null = null;
  /** The end of the code, or of the paired TV on screen: one phase has one. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;

  /** Quanto cada pedido ao PC, à TV ou ao celular pode levar antes de a folha oferecer tentar de novo. */
  readonly waitMs = input(ADD_WAIT_MS);
  /** Quanto o código na tela da TV vale: depois disso a folha oferece pedir outro. */
  readonly codeMs = input(ADD_CODE_MS);
  readonly closeAfterMs = input(PAIR_DONE_CLOSE_MS);
  readonly closed = output<void>();

  protected readonly code = signal('');
  /** As TVs que o celular achou, quando é preciso escolher. */
  protected readonly found = signal<readonly UniOverTvRef[]>([]);
  /** A TV em uso é da conta, sem PC, e este celular nunca foi pareado com ela. */
  protected readonly firstTime = computed(() => {
    const tv = this.selection.selected();
    return tv?.appOnly === true && !isDeviceTv(tv.id) && this.phones.find(tv.id) === null;
  });
  /** Dito uma vez, ao abrir: o fim do pareamento não troca o título da folha. */
  protected readonly first = this.firstTime();
  /** A TV que o celular está pareando (de novo, com o pareamento de antes em `old`), e a achada com que ele fala. */
  private lost: { tvId: string; kind: TvKind | null; old: PhoneTv | null } | null =
    this.phoneToPair();
  private target: UniOverTvRef | null = null;
  /** Whose pairings a late answer of the TV must not touch, even after a change of account. */
  private readonly account = inject(SessionState).accountId();
  /** Who waits for the person to say if the TV that accepted is theirs. */
  private asked: ((yes: boolean) => void) | null = null;
  protected readonly phase = signal<PairPhase>(this.lost ? 'searching' : 'asking');
  protected readonly busy = computed(() =>
    ['asking', 'pairing', 'searching', 'allow'].includes(this.phase()),
  );
  /** How much of the time of the code, or of the accept, is left, from 1 to 0. */
  protected readonly left = signal(1);
  private readonly views = pairViews();
  protected readonly allViews = Object.values(this.views);
  /** The phase as the person sees it: each kind of TV accepts the phone in its own way, known before it is asked. */
  private readonly shown = computed<PairPhase>(() => {
    const phase = this.phase();
    const accept = this.lost?.kind ? ADD_KIND_ACCEPT[this.lost.kind] : null;
    if (phase === 'asking' && accept === 'allow') return 'allow';
    return accept === 'none' && (phase === 'asking' || phase === 'allow') ? 'pairing' : phase;
  });
  protected readonly view = computed(() => this.views[this.shown()]);
  protected readonly problem = computed(() => !['leave', 'ready'].includes(this.view().main));
  protected readonly boxes = computed(() => ['asking', 'entry', 'refused'].includes(this.shown()));
  protected readonly pose = computed<TvScenePose>(() => {
    if (this.shown() === 'choose') return 'small';
    return this.boxes() || this.shown() === 'allow' ? 'top' : 'middle';
  });
  /** Which TV it is, when there is more than one. */
  protected readonly name = computed(() => {
    const tv = this.selection.selected();
    const all = this.selection.tvs() ?? [];
    return tv && all.length > 1 ? this.prefs.nameOf(tv) || tvShortName(tv, all) : '';
  });

  constructor() {
    // Folha tirada da tela por fora (troca de conta, de rota): o pareamento acaba como em uma saída.
    inject(DestroyRef).onDestroy(() => this.endPairing());
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha e deixa o resto da tela inerte; o Esc cancela, como "Cancelar".
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.cancel());
      void this.start();
    });
    afterRenderEffect(() => {
      this.phase();
      this.placeFocus();
    });
  }

  /** "Mostrar Outro Código" e "Tentar de Novo". */
  protected async ask(): Promise<void> {
    if (!this.busy() && !this.leaving) await this.start();
  }

  /** A TV mostra o código na tela. Só por toque da pessoa: o que abriu a folha ou o de um botão dela. */
  private async start(): Promise<void> {
    this.code.set('');
    this.lost ??= this.phoneToPair();
    if (this.lost) return this.search(this.lost);
    this.show('asking');
    // O texto do que vai aparecer na TV já está à vista quando o aval abre e o código é pedido.
    await this.paint();
    if (this.leaving) return;
    this.dropLease();
    const lease = await this.leases.hold(this.selection.tvId() ?? undefined, () =>
      this.lostLease(),
    );
    this.lease = lease;
    if (this.leaving) {
      this.dropLease();
      return;
    }
    if (lease.lost()) {
      this.lostLease();
      return;
    }
    try {
      await this.within(this.api.pair());
    } catch (error) {
      if (this.lease === lease) this.dropLease();
      if (this.leaving || lease.lost()) return;
      // O PC pode seguir esperando o código que nunca chegou: larga esse pareamento antes de pedir outro.
      if (error instanceof StepTimeout) this.letGo();
      const phase = isTvNotSelected(error) ? await this.elsewhere() : failurePhase(error);
      if (!this.leaving) this.show(phase);
      return;
    }
    if (this.leaving) return;
    if (lease.lost()) {
      this.lostLease();
      return;
    }
    this.waitForCode();
  }

  /** The PC drives another TV: what the sheet says depends on who may choose this one. */
  private async elsewhere(): Promise<PairPhase> {
    const tvId = this.selection.tvId();
    const may = tvId !== null && (await this.mayChoose(tvId).catch(() => false));
    return may ? 'elsewhere' : 'elsewhereLocked';
  }

  /** "Escolher Esta TV": this sheet leaves, then "Conectar nova TV" opens: one modal at a time. */
  protected chooseTvOfPc(): void {
    const tvId = this.selection.tvId();
    if (tvId !== null) this.leave(() => openTvChoice(this.router, tvId));
  }

  private within<T>(request: Promise<T>): Promise<T> {
    return withDeadline(request, this.waitMs());
  }

  /** A TV mostra o código: a pessoa tem o tempo dele para digitar. */
  private waitForCode(): void {
    this.show('entry');
    this.countDown(this.codeMs());
    this.timer = setTimeout(() => {
      this.letGo();
      this.dropLease();
      this.code.set('');
      this.show('refused');
    }, this.codeMs());
  }

  /** Quem pareia larga o pareamento que esperava a TV ou a pessoa, sem esperar e sem barulho. */
  private letGo(): void {
    if (!this.lost) void this.api.cancelPair().catch(() => undefined);
    else if (this.target) this.pairing.cancel(this.target.id);
  }

  /** Gives up the pairing of a sheet the person left: a TV that accepts anyway is forgotten. */
  private abandon(foundId: string): void {
    this.pairing.cancel(foundId, (tv) => this.discard(tv));
  }

  private discard(tv: UniOverTvRef): void {
    this.phones.discard(tv.id, this.account);
  }

  /** A TV em uso, quando é o celular que precisa parear com ela. */
  private phoneToPair(): typeof this.lost {
    const old = this.phones.find(this.selection.tvId());
    if (old) return old.status.needsPairing ? { tvId: old.tvId, kind: old.kind, old } : null;
    const tv = this.selection.selected();
    return tv && this.firstTime() ? { tvId: tv.id, kind: tv.kind, old: null } : null;
  }

  private async search(lost: { kind: TvKind | null; old: PhoneTv | null }): Promise<void> {
    this.show('searching');
    await this.paint();
    if (this.leaving) return;
    try {
      const all = await this.within(this.pairing.search());
      if (this.leaving) return;
      const list = all.filter((tv) => familyKind(tv.family) === lost.kind);
      this.found.set(list);
      const [only] = list;
      if (!only) this.show('unreachable');
      else if (list.length === 1 && (!lost.old || this.phones.looksLike(lost.old, only)))
        await this.choose(only);
      else this.show('choose');
    } catch (error) {
      this.failed(error);
    }
  }

  /** A TV mostra o código, ou a pergunta que a pessoa aceita nela. */
  protected async choose(tv: UniOverTvRef): Promise<void> {
    if (this.isOfAnother(tv)) {
      this.show('another');
      return;
    }
    this.target = tv;
    this.show('asking');
    // What the TV will show is said before it is asked.
    await this.paint();
    if (this.leaving) return;
    try {
      const method = await this.within(this.pairing.start(tv.id, this.lost?.old?.nativeId));
      if (this.leaving) {
        this.abandon(tv.id);
        return;
      }
      if (method === 'code') {
        this.waitForCode();
        return;
      }
      this.show('allow');
      this.countDown(PAIR_ALLOW_MS);
      const accepted = await this.pairing.accepted(tv.id, PAIR_ALLOW_MS);
      if (this.leaving) return;
      if (accepted) await this.keep(accepted, () => this.confirm());
      else this.show('expired');
    } catch (error) {
      this.failed(error);
    }
  }

  private async pairByPhone(tv: UniOverTvRef): Promise<void> {
    try {
      const finishing = this.pairing.finish(tv.id, this.code());
      // An answer after the person left, even past the deadline, leaves no pairing behind.
      void finishing.then(
        (late) => this.leaving && this.discard(late),
        () => undefined,
      );
      const accepted = await this.within(finishing);
      if (this.leaving) return;
      // The code was read on the screen of the TV, and it only serves for the certificate of that TV.
      await this.keep(accepted, async () => true);
    } catch (error) {
      this.failed(error);
    } finally {
      this.code.set('');
    }
  }

  /**
   * The TV is already the one of another record, so it never takes the place of this one. A TV only of this phone may still
   * become a TV of the account that this phone never paired.
   */
  private isOfAnother(tv: UniOverTvRef): boolean {
    const { old, tvId: wanted } = this.lost!;
    const record = this.phones.recordOf(tv.id);
    return record !== null && record !== wanted && (old !== null || !isDeviceTv(record));
  }

  /** Another device may have the name of the TV and accept by itself: only the person saw which TV asked. */
  private confirm(): Promise<boolean> {
    this.show('confirm');
    return new Promise((resolve) => (this.asked = resolve));
  }

  protected answer(yes: boolean): void {
    if (yes) this.show('pairing');
    this.asked?.(yes);
    this.asked = null;
  }

  private async keep(tv: UniOverTvRef, confirm: () => Promise<boolean>): Promise<void> {
    const { old, tvId: wanted } = this.lost!;
    if (this.isOfAnother(tv)) {
      if (!this.leaving) this.show('another');
      return;
    }
    const tvId = old
      ? await this.phones.replace(old, tv, confirm)
      : (await this.phones.keep(tv, wanted, confirm))
        ? wanted
        : null;
    if (tvId === null) {
      if (!this.leaving) this.show('expired');
      return;
    }
    this.store.selectTv(tvId);
    // Os apps de uma TV que o celular nunca viu só existem depois de ele a alcançar.
    void this.phones.open(tvId).then(() => (old ? undefined : this.store.refresh()));
    if (!this.leaving) this.show('done');
  }

  private failed(error: unknown): void {
    if (this.leaving) return;
    if (error instanceof StepTimeout && this.phase() !== 'searching') this.letGo();
    this.show(failurePhase(error));
  }

  /** Every change of phase goes through here: no clock of the phase before stays. */
  private show(phase: PairPhase): void {
    this.stopClocks();
    this.left.set(1);
    this.phase.set(phase);
    if (phase === 'done') this.timer = setTimeout(() => this.leave(), this.closeAfterMs());
  }

  /** The line around the TV follows the real deadline. */
  private countDown(limitMs: number): void {
    const end = Date.now() + limitMs;
    this.ticker = setInterval(
      () => this.left.set(Math.max(0, (end - Date.now()) / limitMs)),
      TICK_MS,
    );
  }

  private stopClocks(): void {
    clearTimeout(this.timer);
    clearInterval(this.ticker);
  }

  /** O campo recém-aparecido recebe o foco (a pessoa olha a TV e digita); fora isso, só quem o perdeu com a fase de antes. */
  private placeFocus(): void {
    const dialog = this.dialog().nativeElement;
    const at = document.activeElement;
    if (!dialog.open || this.leaving) return;
    const field = dialog.querySelector<HTMLElement>('input');
    if (!field && at !== dialog && dialog.contains(at)) return;
    const main = dialog.querySelector<HTMLElement>('.footer .primary');
    (field ?? main ?? dialog.querySelector<HTMLElement>('.footer button'))?.focus();
  }

  protected typed(event: Event): void {
    const input = event.target as HTMLInputElement;
    const clean = cleanPairCode(input.value);
    // O campo mostra o que ficou (sem espaços, letras fora do código nem o que passa de 6).
    if (input.value !== clean) input.value = clean;
    this.code.set(clean);
    if (isPairCode(clean)) void this.pair();
  }

  /** O sexto caractere entrega o código ao computador da TV (ou à TV, pelo celular), que conclui o pareamento. */
  private async pair(): Promise<void> {
    if (this.phase() !== 'entry' || this.leaving) return;
    this.show('pairing');
    if (this.lost && this.target) return this.pairByPhone(this.target);
    try {
      await this.within(this.api.pair(this.code()));
    } catch (error) {
      this.dropLease();
      const phase = isTvNotSelected(error) ? await this.elsewhere() : failurePhase(error);
      if (!this.leaving) this.show(phase);
      return;
    } finally {
      // O código serviu ou não: de qualquer jeito não fica na folha.
      this.code.set('');
    }
    // Perdeu o aval no meio (aba no fundo): o código já foi dado como vencido, a folha oferece pedir outro.
    if (this.leaving || this.lease?.lost()) return;
    // A TV aceitou o código: nada mais vai aparecer nela por aqui, o aval termina.
    this.dropLease();
    // A sessão reabre à parte. Só vale "pareada" quando o estado sai de "não pareada".
    const confirmed = await this.confirmed();
    if (!this.leaving) this.show(confirmed ? 'done' : 'unconfirmed');
  }

  private async confirmed(): Promise<boolean> {
    const deadline = Date.now() + PAIR_CONFIRM_MS;
    while (!this.leaving) {
      if (this.store.status() !== 'not-paired') return true;
      if (Date.now() >= deadline) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, PAIR_CONFIRM_POLL_MS));
    }
    return false;
  }

  /** A tela foi para o fundo (ou a página fechou): o aval acabou e o código perdeu a vez; é preciso pedir outro. */
  private lostLease(): void {
    if (this.leaving || !['asking', 'entry', 'pairing'].includes(this.phase())) return;
    this.code.set('');
    this.show('refused');
  }

  private dropLease(): void {
    this.lease?.release();
    this.lease = null;
  }

  /** "Cancelar", "Fechar", "Pronto" e Esc. */
  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    this.leave();
  }

  private leave(then?: () => void): void {
    if (!this.endPairing()) return;
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
      then?.();
    });
  }

  /** Larga o código, o aval e o pareamento em andamento na TV. Vale uma vez só: devolve se foi esta. */
  private endPairing(): boolean {
    if (this.leaving) return false;
    this.leaving = true;
    this.asked?.(false);
    this.stopClocks();
    this.code.set('');
    this.dropLease();
    if (this.lost) {
      if (this.target && ['asking', 'entry', 'allow'].includes(this.phase())) {
        this.abandon(this.target.id);
      }
    } else if (this.phase() === 'asking' || this.phase() === 'entry') {
      // A TV mostra o código até o computador desistir: avisa que a folha fechou, sem esperar e sem barulho.
      void this.api.cancelPair().catch(() => undefined);
    }
    return true;
  }
}
