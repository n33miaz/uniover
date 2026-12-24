import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { SessionState } from '../../../core/session/session-state';
import { phoneErrorCode } from './transport/phone-errors';
import { type PhoneTv, PhoneTvs, isPhoneTv } from './transport/phone-tvs';
import { TvApi } from './tv-api';
import { TvSelection } from './tv-selection';
import { type TvFailure, describeFailure } from './tv-errors';
import type { AdbPermission, TvState } from './tv-types';

/** De quanto em quanto tempo se confere o estado enquanto o aviso está na TV, e por quanto tempo no máximo. */
export const ADB_WAIT_POLL_MS = 3000;
/** O agente espera o aceite por 90 s: a espera aqui passa um pouco disso, para o fim vir dele e não do relógio. */
export const ADB_WAIT_MS = 100_000;
/** Do toque até o aviso estar na TV, qualquer que seja o passo parado (aval, servidor, PC, TV). Depois dele vale `ADB_WAIT_MS`. */
export const ADB_ASK_MS = 45_000;
/** Uma leitura do estado que não volta neste tempo conta como falha: a próxima confere de novo. */
export const ADB_READ_MS = 5000;
/** O agente larga em até este tempo o aviso de um pedido cortado (ir para o fundo, sair da tela): o seguinte espera por isso. */
export const ADB_LET_GO_MS = 4000;
/** Quanto tempo o "Pronto" fica à vista, e o recado de que o registro foi apagado. */
export const ADB_DONE_MS = 4000;
export const ADB_CLEARED_MS = 8000;
/** O motivo do agente quando o registro foi apagado (pareamento novo com outro aparelho no endereço). */
export const ADB_CLEARED_REASON = 'registration_cleared';
/** Depois de um pedido recusado: quantas vezes, e de quanto em quanto, se confere se o aviso chegou à TV (`pending`). */
export const ADB_CONFIRM_POLL_MS = 1200;
export const ADB_CONFIRM_TRIES = 3;
/** "Agora não" vale por este tempo, por TV, neste aparelho. */
export const ADB_DISMISS_MS = 24 * 60 * 60 * 1000;
/** Onde "Agora não" fica guardado (por TV): sobrevive a recarregar e a fechar o app. */
export const ADB_DISMISSED_KEY = 'uniover.tv.adb-permission.dismissed';
/** O único motivo do agente que abre a folha sozinha: a TV recusou uma chave que já tinha aceitado. */
export const ADB_FORGOT_REASON = 'tv_forgot';
/** O motivo do agente quando a TV guarda uma recusa e nem mostra o aviso. */
export const ADB_REFUSED_REASON = 'tv_refused';

/** Em que ponto a folha "Liberar na TV" está. */
export type AdbSheetPhase =
  | 'intro'
  | 'asking'
  | 'noanswer'
  | 'unreachable'
  | 'expired'
  | 'failed'
  | 'noprompt'
  | 'refused'
  | 'notfound'
  | 'confirmsame';

/** What each refusal of the phone's request says; any other is `failed`. */
const PHONE_PHASES: ReadonlyMap<string, AdbSheetPhase> = new Map([
  ['adb_unauthorized', 'expired'],
  ['cancelled', 'expired'],
  ['hidden', 'expired'],
  ['adb_unreachable', 'noprompt'],
  ['unreachable', 'unreachable'],
  ['no_network', 'unreachable'],
]);

/**
 * A permissão do ADB na TV vista da tela do controle (e do TV Livre). O agente nunca abre o aviso do ADB sozinho: só um
 * toque da pessoa o faz aparecer na TV. Quando algo que precisa do ADB falha por falta de permissão, ou o agente conta
 * que ela falta (`missing`), a tela abre uma folha curta, que **não bloqueia** o controle, com "Pedir na TV". Enquanto o
 * aviso está na TV (`pending`) um recado fixo no celular diz o que fazer ali. Toda vez que o aviso aparece na TV o
 * celular mostra esse recado, também quando foi um caminho automático que o abriu.
 *
 * Sem insistir: "Agora não" cala a folha por 24 h nesta TV, neste aparelho (a falta continua à vista nos atalhos, por
 * `needs`, e uma falha seguinte vira só um aviso curto). A folha também não abre sobre um painel que já bloqueia a tela.
 * Sozinha, pelo estado, ela só abre quando a TV **esqueceu** uma permissão que já tinha dado (`tv_forgot`); nunca para uma
 * TV que ainda nunca foi liberada. O recado do aceite só aparece quando o agente conta `pending`: um pedido recusado sem
 * `pending` não mostrou aviso nenhum na TV, e a pessoa fica sabendo disso.
 *
 * Quem aceita o aviso na TV deixa a permissão como `granted`, mas só um toque da pessoa a prova (o agente não conecta
 * sozinho antes disso). Por isso, ao ver o aceite, esta classe faz **um** pedido de lista a mais, a continuação do mesmo
 * toque de "Pedir na TV": é ele que prova a permissão e libera os atalhos.
 *
 * Todo pedido termina: do toque até o aviso há um prazo só (`ADB_ASK_MS`), e com o aviso na TV corre o do aceite. Cada fim
 * tem a sua fase, e o que um passo atrasado responder depois não mexe no pedido seguinte.
 *
 * Quando é o celular que leva a TV e ela ainda não o aceitou, o pedido sai dele, sem servidor: o app faz a prova, conta o
 * aviso no estado da TV e larga o pedido quando a pessoa sai da tela.
 */
@Injectable({ providedIn: 'root' })
export class TvAdbPermission {
  private readonly api = inject(TvApi);
  private readonly doc = inject(DOCUMENT);
  private readonly selection = inject(TvSelection);
  private readonly session = inject(SessionState);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly phones = inject(PhoneTvs);

  /** A TV em uso, enquanto o celular a alcança e o app dele sabe pedir a permissão. */
  private readonly phoneTv = computed(() => {
    const tv = this.phones.find(this.selection.tvId());
    return tv?.status.reachable && tv.status.adb && this.phones.plugin()?.allowAdb ? tv : null;
  });
  /** O que a TV liberou a este celular; `null` quando ele não a leva ou não há o que pedir. */
  readonly phone = computed<AdbPermission | null>(() => this.phoneTv()?.status.adb ?? null);
  /** A TV é só deste celular e já lhe conta os apps. */
  readonly phoneLists = computed(
    () => this.phone() === 'granted' && isPhoneTv(this.selection.tvId()),
  );
  /** O pedido em curso é do celular: o que o agente conta espera por ele. */
  private phoneAsks = false;

  /** O ADB da TV está pedindo permissão: os atalhos mostram um sinal discreto. */
  readonly needs = signal(false);
  readonly sheetOpen = signal(false);
  readonly phase = signal<AdbSheetPhase>('intro');
  /** O aviso está na TV, esperando o aceite: o recado fixo aparece no celular. */
  readonly waiting = signal(false);
  /** A TV acabou de aceitar: um "Pronto" curto. */
  readonly done = signal(false);
  /** O registro da permissão foi apagado porque a TV mudou (pareamento novo): um recado calmo, por alguns segundos. */
  readonly cleared = signal(false);
  readonly asking = computed(() => this.phase() === 'asking');
  /** Refazer o registro do ADB é do dono da TV (a API recusa as outras contas): convidados veem "Peça ao dono da TV". */
  readonly canRebind = computed(() => !this.session.isGuest());

  /** Um pedido da pessoa foi recusado e se confere se o aviso chegou à TV: um `missing` antigo não vale nesse intervalo. */
  private confirming = false;
  private confirmTimer: ReturnType<typeof setTimeout> | undefined;
  /** Muda a cada conferência: a leitura de uma anterior não fala pela nova. */
  private confirmation = 0;
  /** Uma ação foi recusada enquanto um painel bloqueava a tela: a folha abre quando ele fechar. */
  private deferred = false;
  private deferredPhase: AdbSheetPhase = 'intro';
  /** Quantas telas hospedam a folha agora (sem nenhuma, nada se mostraria: quem chama mostra o erro curto). */
  private hosts = 0;
  private sawPending = false;
  private proofsLeft = 0;
  /** A prova do aceite está a caminho (com o aval de pé e o recado à vista). */
  private proving = false;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private expireTimer: ReturnType<typeof setTimeout> | undefined;
  private doneTimer: ReturnType<typeof setTimeout> | undefined;
  private clearedTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * O aval do celular do pedido da pessoa ("Pedir na TV"): vale do toque até o aceite, o fim do aviso ou o "Agora não". Sem
   * ele o agente só usa uma permissão já provada: o pedido que faz o aviso aparecer na TV é só este.
   */
  private lease: PromptLeaseHandle | null = null;
  /** O recado do registro apagado já foi dado para este motivo (o estado repete o motivo a cada mensagem). */
  private clearedTold = false;
  /** A conta e a TV a que pertence tudo o que está aqui: nada disto vale para outra. */
  private owner: string | null = null;
  /** Muda a cada `reset`: a resposta de um pedido que saiu antes não vale mais. */
  private generation = 0;
  /** O número do pedido em curso: o que chega de um anterior (aval, resposta) é largado. */
  private run = 0;
  private askTimer: ReturnType<typeof setTimeout> | undefined;
  /** Até quando o agente pode estar largando o aviso de um pedido cortado. */
  private lettingGoUntil = 0;

  constructor() {
    effect(() => {
      this.target();
      untracked(() => this.follow());
    });
  }

  /**
   * Uma ação que precisa do ADB falhou por falta de permissão. Devolve `true` se a tela já cuida disso (a folha abriu, ou
   * o aviso já está na TV) e `false` se quem chamou deve mostrar o erro curto (a pessoa disse "Agora não", ou há um painel
   * bloqueando a tela e a folha ficaria atrás dele).
   */
  denied(): boolean {
    this.follow();
    this.needs.set(true);
    if (this.hosts === 0) return false;
    if (this.waiting() || this.sheetOpen()) return true;
    if (this.isDismissed()) return false;
    if (this.blockedByModal()) {
      this.deferred = true;
      this.deferredPhase = 'intro';
      return false;
    }
    this.open('intro');
    return true;
  }

  /**
   * O pedido da própria pessoa (Atualizar lista, uma ação do TV Livre) voltou recusado por falta de permissão: o agente
   * conectou e, se tudo correu bem, o aviso está na TV. O recado do aceite só aparece quando o agente conta `pending`
   * (confere algumas vezes); sem isso o pedido não mostrou aviso nenhum, e a folha diz "A TV não mostrou o pedido"
   * (`onUnconfirmed` cuida do caso em que a folha não pode abrir). Um agente que não conta o estado não deixa conferir:
   * vale o recado, como antes. O aceite, quando vem, é provado por mais um pedido, que só existe depois deste toque.
   * Devolve `false` se nenhuma tela mostraria nada (quem chama mostra o erro).
   */
  prompted(onUnconfirmed?: () => void): boolean {
    this.follow();
    this.needs.set(true);
    if (this.hosts === 0) return false;
    if (this.phone() === 'missing') {
      void this.askNow();
      return true;
    }
    this.proofsLeft = 1;
    if (this.waiting()) return true;
    this.confirmPrompt(onUnconfirmed);
    return true;
  }

  /**
   * A pessoa tocou no pedido que põe o aviso na TV (Atualizar lista, "Pedir na TV"): a prova fica armada já no toque,
   * porque o aceite (`granted`, pelo fluxo) pode chegar antes da resposta recusada do pedido. Quem chama desarma
   * (`disarm`) quando o pedido termina sem precisar de prova; dar certo (`confirmed`) também desarma.
   */
  arm(): void {
    this.follow();
    this.proofsLeft = 1;
  }

  disarm(): void {
    this.proofsLeft = 0;
  }

  /** Uma tela passou a hospedar a folha e o recado (e deixou de hospedar, ao sair). */
  attach(): void {
    this.hosts += 1;
  }

  detach(): void {
    this.hosts = Math.max(0, this.hosts - 1);
    if (this.hosts === 0) this.reset();
  }

  /** Um painel modal fechou: se uma recusa ficou esperando por ele, a folha abre agora. */
  modalClosed(): void {
    if (!this.deferred || this.blockedByModal()) return;
    this.deferred = false;
    if (this.needs() && this.hosts > 0 && !this.isDismissed()) this.open(this.deferredPhase);
  }

  /** Algo que usa o ADB deu certo: a permissão está valendo. */
  confirmed(): void {
    this.run += 1;
    this.proofsLeft = 0;
    this.stopConfirming();
    this.releaseLease();
    this.needs.set(false);
    if (this.waiting()) this.endWaiting();
    this.sheetOpen.set(false);
    this.phase.set('intro');
  }

  /**
   * O estado que o agente conta (`null`: não diz) e o motivo, quando é `missing`. `pending` mostra o recado do aceite,
   * `granted` fecha tudo e `missing` só abre a folha sozinho quando a TV esqueceu uma permissão que tinha dado.
   */
  observe(value: AdbPermission | null | undefined, reason?: string | null): void {
    this.follow();
    this.tellIfCleared(value, reason);
    switch (value) {
      case 'granted':
        this.granted();
        return;
      case 'pending':
        this.needs.set(true);
        this.sheetOpen.set(false);
        this.stopConfirming();
        if (!this.waiting()) this.startWaiting();
        this.sawPending = true;
        return;
      case 'missing':
        this.needs.set(true);
        // Só o fim do aviso (visto como `pending` antes) é o "ninguém aceitou"; um `missing` anterior ao pedido não é.
        if (this.waiting() && this.sawPending) {
          this.expire(reason === ADB_REFUSED_REASON ? 'refused' : 'expired');
        } else if (
          !this.waiting() &&
          !this.confirming &&
          !this.asking() &&
          reason === ADB_FORGOT_REASON
        )
          this.denied();
        return;
      default:
        return;
    }
  }

  /** O celular está pedindo (ou o aviso dele está na TV): `true` enquanto só ele fala. */
  heldByPhone(value: AdbPermission | null): boolean {
    if (value === 'pending') this.observe('pending');
    return value === 'pending' || this.phoneAsks;
  }

  /** O celular leva a TV e ela ainda não o aceitou: oferece o pedido uma vez, sem marcar falta nos atalhos. */
  offer(): void {
    const busy = this.hosts === 0 || this.waiting() || this.sheetOpen();
    if (!busy && !this.isDismissed() && !this.blockedByModal()) this.open('intro');
  }

  /**
   * Outro aparelho responde no endereço da TV (o agente se recusa a falar com ele): a folha diz isso e oferece "É a
   * mesma TV". Como `denied`, devolve `false` se quem chamou deve mostrar o erro curto.
   */
  deviceChanged(): boolean {
    this.follow();
    this.needs.set(true);
    if (this.hosts === 0) return false;
    if (this.sheetOpen()) return true;
    if (this.isDismissed()) return false;
    if (this.blockedByModal()) {
      this.deferred = true;
      this.deferredPhase = 'notfound';
      return false;
    }
    this.open('notfound');
    return true;
  }

  /** "É a mesma TV": antes de qualquer coisa a folha pergunta de novo (trocar o aparelho do registro é sério). */
  askSameTv(): void {
    if (this.asking() || !this.canRebind()) return;
    this.phase.set('confirmsame');
  }

  /** Volta da pergunta "Esta é a mesma TV?" sem mudar nada. */
  backFromSameTv(): void {
    if (this.phase() === 'confirmsame') this.phase.set('notfound');
  }

  /**
   * "Sim, é a mesma": a pessoa confirmou. O agente refaz o registro do ADB para o aparelho de agora (explícito,
   * auditado) e, em seguida, vem o pedido de permissão de sempre: a TV mostra o aviso se não confia na chave.
   */
  async confirmSameTv(): Promise<void> {
    if (this.asking() || !this.canRebind()) return;
    const run = this.begin();
    try {
      await this.api.rebindAdb();
      if (run !== this.run) return;
    } catch (error) {
      if (run !== this.run) return;
      this.phase.set(this.failurePhase(describeFailure(error)));
      return;
    }
    await this.request(run);
  }

  /** "Pedir na TV": faz o pedido da pessoa que mostra o aviso na TV (o mesmo de Atualizar lista). */
  async ask(): Promise<void> {
    if (this.asking()) return;
    await this.request(this.begin());
  }

  /** O começo de todo pedido: um número novo, nada do anterior e o prazo até o aviso correndo. */
  private begin(): number {
    const run = ++this.run;
    this.stopConfirming();
    this.phase.set('asking');
    clearTimeout(this.askTimer);
    this.askTimer = setTimeout(() => this.unanswered(run), ADB_ASK_MS);
    return run;
  }

  /** O prazo acabou com um passo parado e nenhum aviso na TV: a folha diz quem não respondeu. */
  private unanswered(run: number): void {
    if (run !== this.run || !this.asking() || this.waiting()) return;
    const phase = this.phoneAsks ? 'unreachable' : 'noanswer';
    this.run += 1;
    this.proofsLeft = 0;
    this.stopConfirming();
    this.releaseLease();
    this.needs.set(true);
    this.open(phase);
  }

  /** O pedido de fora da folha: ela abre junto, para o resultado nunca passar em silêncio. */
  askNow(): Promise<void> {
    this.sheetOpen.set(true);
    return this.ask();
  }

  private failurePhase(failure: TvFailure): AdbSheetPhase {
    switch (failure.kind) {
      case 'adb-device-changed':
        return 'notfound';
      case 'network':
      case 'agent-offline':
      case 'agent-reconnecting':
      case 'timeout':
        return 'noanswer';
      default:
        return failure.help === 'tv-off' ? 'unreachable' : 'failed';
    }
  }

  private async requestByPhone(tv: PhoneTv): Promise<void> {
    const plugin = this.phones.plugin();
    if (!plugin?.allowAdb) return;
    const id = tv.nativeId;
    const lease: PromptLeaseHandle = {
      lost: signal(false),
      release: () => void plugin.cancelAdb?.({ id }).catch(() => undefined),
    };
    this.releaseLease();
    this.lease = lease;
    this.phoneAsks = true;
    let phase: AdbSheetPhase | null = null;
    try {
      // O texto do que vai aparecer na TV já está à vista quando o pedido sai.
      await this.paint();
      if (this.lease !== lease) return;
      await plugin.allowAdb({ id });
    } catch (error) {
      phase = PHONE_PHASES.get(phoneErrorCode(error)) ?? 'failed';
    } finally {
      if (this.lease === null || this.lease === lease) this.phoneAsks = false;
    }
    if (this.lease !== lease) return; // saiu da tela, trocou de TV ou disse "Agora não"
    this.lease = null;
    if (phase === null) {
      this.granted(false);
      return;
    }
    this.endWaiting();
    this.open(phase);
  }

  private async request(run: number): Promise<void> {
    const tv = this.phoneTv();
    if (tv && tv.status.adb !== 'granted') return this.requestByPhone(tv);
    this.arm();
    const lettingGo = this.lettingGoUntil - Date.now();
    // Um aval novo antes disso manteria o aviso cortado, e a TV não mostraria outro.
    if (lettingGo > 0) await new Promise<void>((resolve) => setTimeout(resolve, lettingGo));
    // O texto do que vai aparecer na TV já está à vista (fase `asking`) quando o aval abre e o pedido sai.
    await this.paint();
    if (run !== this.run) return;
    this.releaseLease();
    const lease = await this.leases.hold(this.selection.tvId() ?? undefined, () => {
      if (run === this.run) this.lostLease();
    });
    if (run !== this.run) {
      lease.release();
      return;
    }
    this.lease = lease;
    if (lease.lost() || this.phase() !== 'asking') {
      if (!lease.lost()) this.releaseLease(); // a folha mudou enquanto o aval abria (o estado já deu a permissão)
      return;
    }
    const ready = (await lease.ready) ?? true;
    if (lease.lost() || run !== this.run || !this.asking()) return;
    if (!ready) {
      this.disarm();
      this.releaseLease();
      this.phase.set('noanswer');
      return;
    }
    try {
      await this.api.refreshShortcuts();
      if (lease.lost() || run !== this.run) return;
      // A TV já guardava a permissão: não houve aviso, e o pedido já a provou.
      this.granted(false);
    } catch (error) {
      if (lease.lost() || run !== this.run) return;
      const failure = describeFailure(error);
      if (failure.kind === 'adb-permission') {
        // A folha segue "pedindo" até o agente contar o aviso (`pending`) ou o intervalo acabar.
        this.prompted();
      } else if (failure.kind === 'timeout') {
        // O PC segue com o pedido depois de a API desistir de esperar: o aval fica, e o aviso ainda pode aparecer.
        if (!this.waiting()) this.confirmPrompt(undefined, true);
      } else {
        this.disarm();
        this.releaseLease();
        this.phase.set(this.failurePhase(failure));
      }
    }
  }

  private releaseLease(): void {
    this.proving = false;
    this.phoneAsks = false;
    this.lease?.release();
    this.lease = null;
  }

  /** O aviso ficou na TV sem o fim dele: o agente o larga na próxima conferência, e só então cabe outro. */
  private noteCutPrompt(): void {
    if (this.sawPending && !this.phoneAsks) this.lettingGoUntil = Date.now() + ADB_LET_GO_MS;
  }

  /** A tela foi para o fundo (ou a página fechou): o aval acabou e a espera para; a folha oferece pedir de novo. */
  private lostLease(): void {
    this.noteCutPrompt();
    this.run += 1;
    this.lease = null;
    this.proving = false;
    this.proofsLeft = 0;
    this.stopConfirming();
    this.endWaiting();
    this.needs.set(true);
    this.open('expired');
  }

  /** "Agora não": cala a folha por 24 h nesta TV, neste aparelho. */
  dismiss(): void {
    this.rememberDismissal();
    this.run += 1;
    this.releaseLease();
    this.proofsLeft = 0;
    this.stopConfirming();
    this.sheetOpen.set(false);
    this.phase.set('intro');
  }

  /** O que sobrou ao sair da tela: tempos e recado. */
  reset(): void {
    this.noteCutPrompt();
    this.generation += 1;
    this.run += 1;
    clearTimeout(this.askTimer);
    this.deferred = false;
    this.releaseLease();
    this.proofsLeft = 0;
    this.stopConfirming();
    this.stopWaiting();
    clearTimeout(this.doneTimer);
    clearTimeout(this.clearedTimer);
    this.clearedTold = false;
    this.cleared.set(false);
    this.sheetOpen.set(false);
    this.waiting.set(false);
    this.done.set(false);
    this.phase.set('intro');
  }

  /** A TV escolhida e a conta: `scope` é o mesmo antes e depois de a lista de TVs chegar, ao contrário de `tvId`. */
  private target(): string {
    return `${this.session.accountId()}|${this.selection.scope()}`;
  }

  /** Trocou a TV ou a conta: a espera, a folha e a falta eram da anterior e acabam em silêncio. */
  private follow(): void {
    const target = this.target();
    if (target === this.owner) return;
    const changed = this.owner !== null;
    this.owner = target;
    if (!changed) return;
    this.reset();
    this.needs.set(false);
  }

  private open(phase: AdbSheetPhase): void {
    this.phase.set(phase);
    this.sheetOpen.set(true);
  }

  private granted(prove = true): void {
    // A prova está a caminho: o aval e o recado ficam até ela responder (ela pode fazer a TV pedir de novo).
    if (this.proving) return;
    const wasWaiting = this.waiting();
    if (wasWaiting && prove && this.proofsLeft > 0) {
      this.proofsLeft -= 1;
      this.proving = true;
      this.stopConfirming();
      void this.prove();
      return;
    }
    this.releaseLease();
    this.stopConfirming();
    this.needs.set(false);
    this.sheetOpen.set(false);
    this.phase.set('intro');
    if (wasWaiting) this.endWaiting();
    if (wasWaiting || !prove) this.showDone();
    // Sem aviso à espera não há o que provar: a prova armada no toque não fica para um aceite de outro aparelho.
    this.proofsLeft = 0;
  }

  /**
   * A continuação do toque: um pedido de lista que, depois do aceite, prova a permissão para os atalhos. Sem "Sempre
   * permitir" a TV pode pedir de novo aqui, por isso ele sai com o aval ainda de pé e com o recado ainda à vista; só a
   * resposta (ou a falha, ou a saída da tela) solta tudo.
   */
  private async prove(): Promise<void> {
    let again = false;
    try {
      await this.api.refreshShortcuts();
    } catch (error) {
      // Se a TV voltar a pedir (aceitou sem marcar Sempre permitir), o estado `pending` traz o recado de novo.
      again = describeFailure(error).kind === 'adb-permission';
    }
    if (!this.proving) return; // a tela saiu, o aval acabou ou o prazo venceu enquanto a prova ia
    this.proving = false;
    this.releaseLease();
    if (again) {
      this.needs.set(true);
      return;
    }
    this.needs.set(false);
    this.sheetOpen.set(false);
    this.phase.set('intro');
    this.endWaiting();
    this.showDone();
  }

  private startWaiting(): void {
    this.stopWaiting();
    this.waiting.set(true);
    this.done.set(false);
    this.pollTimer = setInterval(() => void this.poll(), ADB_WAIT_POLL_MS);
    this.expireTimer = setTimeout(() => {
      this.noteCutPrompt();
      // A TV aceitou e foi a prova que não voltou: quem não respondeu foi o PC.
      this.expire(this.proving ? 'noanswer' : 'expired');
    }, ADB_WAIT_MS);
  }

  /** Com o fluxo de eventos parado (TV Livre, aba em segundo plano) o estado se confere por conta própria. */
  private async poll(): Promise<void> {
    if (this.phoneAsks) return; // o app conta o aviso dele no estado da TV
    const generation = this.generation;
    try {
      const state = await this.readState();
      if (generation !== this.generation) return;
      this.observe(state.adbPermission, state.adbPermissionReason);
    } catch {
      // sem rede agora: a próxima conferência (ou o fim do prazo) resolve
    }
  }

  /** O estado, com prazo: uma leitura muda vale como falha. */
  private async readState(): Promise<TvState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('sem resposta do estado')), ADB_READ_MS);
    });
    try {
      return await Promise.race([this.api.state(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private endWaiting(): void {
    this.stopWaiting();
    this.waiting.set(false);
  }

  private stopWaiting(): void {
    clearInterval(this.pollTimer);
    clearTimeout(this.expireTimer);
    this.pollTimer = this.expireTimer = undefined;
    this.sawPending = false;
  }

  /** A espera do aceite acabou sem ele: a folha volta, agora dizendo isso (foi um pedido da pessoa). */
  private expire(phase: AdbSheetPhase): void {
    if (!this.waiting()) return;
    this.run += 1;
    this.releaseLease();
    this.proofsLeft = 0; // sem aceite não há o que provar
    this.endWaiting();
    this.needs.set(true);
    this.open(phase);
  }

  /**
   * Confere, algumas vezes, se o agente conta o aviso na TV (`pending`); sem contar, a folha fala e nada de recado.
   * `patient`: o PC ainda trabalha no pedido, e a conferência segue até ele contar ou o prazo do pedido acabar.
   */
  private confirmPrompt(onUnconfirmed?: () => void, patient = false): void {
    this.stopConfirming();
    this.confirming = true;
    const generation = this.generation;
    const confirmation = this.confirmation;
    const attempt = async (left: number): Promise<void> => {
      let value: AdbPermission | null | undefined;
      let reason: string | null | undefined;
      let read = true;
      try {
        const state = await this.readState();
        if (generation !== this.generation || confirmation !== this.confirmation) return;
        value = state.adbPermission;
        reason = state.adbPermissionReason;
        this.observe(value, state.adbPermissionReason);
      } catch {
        if (generation !== this.generation || confirmation !== this.confirmation) return;
        read = false; // sem leitura agora: tenta de novo até acabarem as vezes
      }
      if (!this.confirming) return; // `pending`, `granted` ou outra saída já resolveu
      if (read && value == null) {
        // O agente não conta o estado (anterior a este campo): não há como conferir, vale o recado.
        this.stopConfirming();
        this.sheetOpen.set(false);
        if (!this.waiting()) this.startWaiting();
        return;
      }
      if (patient || left > 1) {
        this.confirmTimer = setTimeout(() => void attempt(left - 1), ADB_CONFIRM_POLL_MS);
        return;
      }
      this.stopConfirming();
      // Só um pedido com aval chega à TV: sem ele a recusa anotada é a de antes, e o toque em "Pedir" ainda pode resolver.
      const refused = this.lease !== null && reason === ADB_REFUSED_REASON;
      this.unconfirmed(refused ? 'refused' : 'noprompt', onUnconfirmed);
    };
    void attempt(ADB_CONFIRM_TRIES);
  }

  private stopConfirming(): void {
    this.confirming = false;
    this.confirmation += 1;
    clearTimeout(this.confirmTimer);
    this.confirmTimer = undefined;
  }

  /** O pedido não mostrou aviso na TV: a folha diz isso, ou, se ela não pode abrir agora, quem chamou mostra o erro. */
  private unconfirmed(phase: 'noprompt' | 'refused', onUnconfirmed?: () => void): void {
    this.run += 1;
    this.releaseLease();
    this.needs.set(true);
    if (this.hosts > 0 && !this.blockedByModal()) {
      this.open(phase);
      return;
    }
    this.sheetOpen.set(false);
    this.phase.set('intro');
    onUnconfirmed?.();
  }

  private dismissalKey(): string {
    return this.selection.scope() ?? '_';
  }

  /** "Agora não" ainda vale para esta TV (guardado no aparelho por 24 h)? */
  private isDismissed(): boolean {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(ADB_DISMISSED_KEY);
      const stored: unknown = raw ? JSON.parse(raw) : {};
      const at = (stored as Record<string, unknown> | null)?.[this.dismissalKey()];
      return typeof at === 'number' && Date.now() - at >= 0 && Date.now() - at < ADB_DISMISS_MS;
    } catch {
      return false;
    }
  }

  private rememberDismissal(): void {
    try {
      const storage = this.doc.defaultView?.localStorage;
      if (!storage) return;
      let stored: object = {};
      try {
        const parsed: unknown = JSON.parse(storage.getItem(ADB_DISMISSED_KEY) ?? '{}');
        if (parsed && typeof parsed === 'object') stored = parsed;
      } catch {
        // o que estava guardado não presta: recomeça
      }
      storage.setItem(
        ADB_DISMISSED_KEY,
        JSON.stringify({ ...stored, [this.dismissalKey()]: Date.now() }),
      );
    } catch {
      // sem armazenamento: o "Agora não" vale só até recarregar
    }
  }

  /** O agente apagou o registro (outro aparelho no endereço, no pareamento novo): a pessoa fica sabendo, uma vez. */
  private tellIfCleared(value: AdbPermission | null | undefined, reason?: string | null): void {
    if (value !== 'missing' || reason !== ADB_CLEARED_REASON) {
      if (value) this.clearedTold = false;
      return;
    }
    if (this.clearedTold) return;
    this.clearedTold = true;
    clearTimeout(this.clearedTimer);
    this.cleared.set(true);
    this.clearedTimer = setTimeout(() => this.cleared.set(false), ADB_CLEARED_MS);
  }

  private showDone(): void {
    clearTimeout(this.doneTimer);
    this.done.set(true);
    this.doneTimer = setTimeout(() => this.done.set(false), ADB_DONE_MS);
  }

  /** Há um painel que bloqueia o resto da tela: a folha abriria atrás dele, sem poder ser tocada. */
  private blockedByModal(): boolean {
    try {
      return this.doc.querySelector('dialog:modal') !== null;
    } catch {
      return this.doc.querySelector('dialog[open]') !== null;
    }
  }
}
