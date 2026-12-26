import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { StepTimeout, withDeadline } from '../data/tv-add-flow-switch';
import { ADD_CODE_MS, ADD_WAIT_MS } from '../data/tv-add-steps';
import { TvApi } from '../data/tv-api';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import type { UniOverTvRef } from '../../../core/native/native-plugins';
import { PhonePairing } from '../data/transport/phone-pairing';
import { type PhoneTv, PhoneTvs, familyKind, isDeviceTv } from '../data/transport/phone-tvs';
import type { TvKind } from '../data/tv-types';
import { TvPairFailure, cleanPairCode, isPairCode, pairFailureOf } from '../data/tv-pair';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';

/**
 * Em que ponto a folha está: explicando, pedindo o código à TV, esperando a pessoa digitá-lo (`entry`), pareando,
 * concluída ou com um problema a contar (`refused`: o código não serviu e é preciso pedir outro; os demais pedem para
 * tentar de novo ou só fechar).
 */
export type PairPhase =
  | 'intro'
  | 'asking'
  | 'entry'
  | 'pairing'
  | 'done'
  | 'refused'
  | 'unconfirmed'
  /** Só pelo celular: procurando a TV, escolhendo entre as achadas, esperando o "Permitir" nela, sem aceite. */
  | 'searching'
  | 'choose'
  | 'allow'
  | 'expired'
  /** O aparelho achado já é outra TV da conta neste celular. */
  | 'another'
  | Exclude<TvPairFailure, 'code'>;

/**
 * Quanto a folha espera o estado da TV sair de "não pareada" depois de o computador aceitar o código (a sessão reabre à
 * parte, em segundos), e de quanto em quanto tempo olha.
 */
export const PAIR_CONFIRM_MS = 20_000;
export const PAIR_CONFIRM_POLL_MS = 250;
/** Quanto a folha espera o "Permitir" na tela da TV. */
export const PAIR_ALLOW_MS = 60_000;

function failurePhase(error: unknown): PairPhase {
  if (error instanceof StepTimeout) return 'unreachable';
  const failure = pairFailureOf(error);
  return failure === 'code' ? 'refused' : failure;
}

/**
 * Folha "Parear a TV": o dono refaz o pareamento da Android TV sem sair do app. Tudo começa no toque dele em "Mostrar
 * Código" (nada aqui abre sozinho nem é repetido sozinho): a TV mostra um código de 6 caracteres, ele o digita e o
 * computador da TV conclui e reabre a sessão: a folha só dá a TV por pareada quando o estado dela deixa de ser "não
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
  templateUrl: './pair-sheet.html',
  styleUrl: './pair-sheet.css',
})
export class PairSheet {
  private readonly injector = inject(Injector);
  private readonly api = inject(TvApi);
  private readonly store = inject(TvStore);
  private readonly selection = inject(TvSelection);
  private readonly phones = inject(PhoneTvs);
  private readonly pairing = inject(PhonePairing);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private leaving = false;
  /** O aval do celular: vale do pedido do código até concluir, falhar ou fechar a folha. */
  private lease: PromptLeaseHandle | null = null;
  private codeTimer: ReturnType<typeof setTimeout> | undefined;

  /** Quanto cada pedido ao PC, à TV ou ao celular pode levar antes de a folha oferecer tentar de novo. */
  readonly waitMs = input(ADD_WAIT_MS);
  /** Quanto o código na tela da TV vale: depois disso a folha oferece pedir outro. */
  readonly codeMs = input(ADD_CODE_MS);
  readonly closed = output<void>();

  protected readonly phase = signal<PairPhase>('intro');
  protected readonly code = signal('');
  protected readonly busy = computed(() =>
    ['asking', 'pairing', 'searching', 'allow'].includes(this.phase()),
  );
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
  private lost: { tvId: string; kind: TvKind | null; old: PhoneTv | null } | null = null;
  private target: UniOverTvRef | null = null;
  protected readonly canPair = computed(() => this.phase() === 'entry' && isPairCode(this.code()));
  /** Os problemas em que tentar de novo (do começo) faz sentido. */
  protected readonly canRetry = computed(() =>
    ['unreachable', 'refused', 'unconfirmed', 'wait', 'failed', 'expired', 'another'].includes(
      this.phase(),
    ),
  );

  constructor() {
    // Folha tirada da tela por fora (troca de conta, de rota): o pareamento acaba como em uma saída.
    inject(DestroyRef).onDestroy(() => this.endPairing());
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      // showModal prende o foco na folha e deixa o resto da tela inerte; o Esc cancela, como "Cancelar".
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.cancel());
    });
  }

  /** "Mostrar Código" e "Tentar de Novo": a TV mostra o código na tela. Só por toque da pessoa. */
  protected async ask(): Promise<void> {
    if (this.busy() || this.leaving) return;
    this.code.set('');
    this.lost ??= this.phoneToPair();
    if (this.lost) return this.search(this.lost);
    this.phase.set('asking');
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
      this.phase.set(failurePhase(error));
      return;
    }
    if (this.leaving) return;
    if (lease.lost()) {
      this.lostLease();
      return;
    }
    this.waitForCode();
  }

  private within<T>(request: Promise<T>): Promise<T> {
    return withDeadline(request, this.waitMs());
  }

  /** A TV mostra o código: a pessoa tem o tempo dele para digitar. */
  private waitForCode(): void {
    this.phase.set('entry');
    this.focusCode();
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => {
      if (this.leaving || this.phase() !== 'entry') return;
      this.letGo();
      this.dropLease();
      this.code.set('');
      this.phase.set('refused');
    }, this.codeMs());
  }

  /** Quem pareia larga o pareamento que esperava a TV ou a pessoa, sem esperar e sem barulho. */
  private letGo(): void {
    if (!this.lost) void this.api.cancelPair().catch(() => undefined);
    else if (this.target) this.pairing.cancel(this.target.id);
  }

  /** A TV em uso, quando é o celular que precisa parear com ela. */
  private phoneToPair(): typeof this.lost {
    const old = this.phones.find(this.selection.tvId());
    if (old) return old.status.needsPairing ? { tvId: old.tvId, kind: old.kind, old } : null;
    const tv = this.selection.selected();
    return tv && this.firstTime() ? { tvId: tv.id, kind: tv.kind, old: null } : null;
  }

  private async search(lost: { kind: TvKind | null }): Promise<void> {
    this.phase.set('searching');
    try {
      const all = await this.within(this.pairing.search());
      if (this.leaving) return;
      const list = all.filter((tv) => familyKind(tv.family) === lost.kind);
      this.found.set(list);
      if (list.length === 1) await this.choose(list[0]);
      else this.phase.set(list.length === 0 ? 'unreachable' : 'choose');
    } catch (error) {
      this.failed(error);
    }
  }

  /** A TV mostra o código, ou a pergunta que a pessoa aceita nela. */
  protected async choose(tv: UniOverTvRef): Promise<void> {
    this.target = tv;
    this.phase.set('asking');
    try {
      const method = await this.within(this.pairing.start(tv.id));
      if (this.leaving) {
        this.pairing.cancel(tv.id);
        return;
      }
      if (method === 'code') {
        this.waitForCode();
        return;
      }
      this.phase.set('allow');
      const accepted = await this.pairing.accepted(tv.id, PAIR_ALLOW_MS);
      if (this.leaving) return;
      if (accepted) await this.keep(accepted);
      else this.phase.set('expired');
    } catch (error) {
      this.failed(error);
    }
  }

  private async pairByPhone(tv: UniOverTvRef): Promise<void> {
    try {
      const accepted = await this.within(this.pairing.finish(tv.id, this.code()));
      await this.keep(accepted);
    } catch (error) {
      this.failed(error);
    } finally {
      this.code.set('');
    }
  }

  private async keep(tv: UniOverTvRef): Promise<void> {
    const { old, tvId: wanted } = this.lost!;
    const linked = this.phones.linkedTo(tv.id);
    if (!old && linked && linked !== wanted) {
      if (!this.leaving) this.phase.set('another');
      return;
    }
    if (!old) await this.phones.keep(tv, wanted);
    const tvId = old ? await this.phones.replace(old, tv) : wanted;
    this.store.selectTv(tvId);
    // Os apps de uma TV que o celular nunca viu só existem depois de ele a alcançar.
    void this.phones.open(tvId).then(() => (old ? undefined : this.store.refresh()));
    if (!this.leaving) this.phase.set('done');
  }

  private failed(error: unknown): void {
    if (this.leaving) return;
    if (error instanceof StepTimeout && this.phase() !== 'searching') this.letGo();
    this.phase.set(failurePhase(error));
  }

  // O campo recém-aparecido já recebe o foco: a pessoa olha a TV e digita.
  private focusCode(): void {
    afterNextRender(
      () => this.dialog().nativeElement.querySelector<HTMLElement>('input')?.focus(),
      { injector: this.injector },
    );
  }

  protected typed(event: Event): void {
    const input = event.target as HTMLInputElement;
    const clean = cleanPairCode(input.value);
    // O campo mostra o que ficou (sem espaços, letras fora do código nem o que passa de 6).
    if (input.value !== clean) input.value = clean;
    this.code.set(clean);
  }

  /** "Parear": entrega o código digitado ao computador da TV, que conclui o pareamento. */
  protected async pair(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.canPair() || this.leaving) return;
    this.phase.set('pairing');
    if (this.lost && this.target) return this.pairByPhone(this.target);
    try {
      await this.within(this.api.pair(this.code()));
    } catch (error) {
      this.dropLease();
      if (!this.leaving) this.phase.set(failurePhase(error));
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
    if (!this.leaving) this.phase.set(confirmed ? 'done' : 'unconfirmed');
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
    this.phase.set('refused');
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

  private leave(): void {
    if (!this.endPairing()) return;
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }

  /** Larga o código, o aval e o pareamento em andamento na TV. Vale uma vez só: devolve se foi esta. */
  private endPairing(): boolean {
    if (this.leaving) return false;
    this.leaving = true;
    clearTimeout(this.codeTimer);
    this.code.set('');
    this.dropLease();
    if (this.lost) {
      if (this.target && ['asking', 'entry', 'allow'].includes(this.phase())) {
        this.pairing.cancel(this.target.id);
      }
    } else if (this.phase() === 'asking' || this.phase() === 'entry') {
      // A TV mostra o código até o computador desistir: avisa que a folha fechou, sem esperar e sem barulho.
      void this.api.cancelPair().catch(() => undefined);
    }
    return true;
  }
}
