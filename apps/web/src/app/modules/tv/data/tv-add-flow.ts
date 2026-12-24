import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { TimeoutError } from 'rxjs';
import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { TvAccess } from './tv-access';
import { PhonePairing } from './transport/phone-pairing';
import { PhoneTvs, isPhoneTv, phoneTvId } from './transport/phone-tvs';
import { TV_LINK_QUESTION } from './transport/tv-link-question';
import type { UniOverTvRef } from '../../../core/native/native-plugins';
import {
  AddFoundTv,
  AddPc,
  AddScanStatus,
  AddSelectStatus,
  AddTvKind,
  PHONE_PC,
  TvAddApi,
} from './tv-add-api';
import { cleanPairCode, isPairCode, pairFailureOf } from './tv-pair';
import { TV_NAME_MAX, TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

export type AddStep = 'intro' | 'pc' | 'scan' | 'found' | 'accept' | 'done';

/** O passo "Como funciona" abre o passo a passo (o desenho do celular, do PC e da TV); desligado, começa pelo PC. */
export const ADD_SHOW_INTRO = true;
export const ADD_STEPS: readonly AddStep[] = ADD_SHOW_INTRO
  ? ['intro', 'pc', 'scan', 'found', 'accept', 'done']
  : ['pc', 'scan', 'found', 'accept', 'done'];

/**
 * O aceite: criando a TV, pedindo, esperando o "Permitir" (Samsung), aviso vencido, aviso acabou sem a API poder dizer
 * se foi aceito (`confirm`: a pessoa diz), código (Android) ou falha.
 */
export type AcceptPhase =
  | 'switching'
  | 'creating'
  | 'asking'
  | 'waiting'
  | 'expired'
  | 'confirm'
  | 'show-code'
  | 'code'
  | 'failed';
export type AddFailure =
  | 'taken'
  | 'unreachable'
  | 'unsupported'
  | 'code'
  | 'wait'
  | 'stepup'
  | 'timeout'
  | 'offline'
  | 'gone'
  | 'switch'
  | 'permission'
  | 'failed';
/** Como a procura acabou: o que a API disse ou `timeout` (a resposta não veio a tempo). */
export type AddScanOutcome = AddScanStatus | 'timeout';

/** O pedido passou de `waitMs` sem resposta. */
class StepTimeout extends Error {}

/** Quanto o aviso "Permitir" fica na TV Samsung: o agente espera até 60 s (`SAMSUNG_PERMISSION_TIMEOUT_SECONDS`). */
export const ALLOW_SECONDS = 60;

/**
 * Quanto um pedido do passo a passo (ler os PCs, procurar, pedir o aviso, parear) pode levar antes de desistir: acima
 * dos 30 s + 2 s que a API espera a procura do PC (`NearbyTvsHandler`). Criar a TV fica de fora: ali a passkey espera
 * a pessoa.
 */
export const ADD_WAIT_MS = 40_000;

/**
 * Quanto o passo espera o PC mostrar a TV escolhida como a dele depois de trocar (o conector reinicia em até 15 s e
 * volta a se conectar), e o intervalo entre as procuras que conferem isso.
 */
export const ADD_SWITCH_MS = 120_000;
export const ADD_SWITCH_POLL_MS = 3_000;

/**
 * Quanto cada procura que confere a troca pode levar: uma procura que chega ao conector que está fechando fica presa na
 * API até o prazo dela (30 s); essa é cancelada e o passo procura de novo no conector que voltou. A primeira usa o prazo
 * curto; cada uma depois de um prazo vencido espera o dobro, até o que a API espera pelo PC (30 s + 2 s), porque a
 * procura de um PC lento passa do prazo curto.
 */
export const ADD_SWITCH_SCAN_MS = 6_000;
export const ADD_SWITCH_SCAN_MAX_MS = 32_000;

/** O aval abriu já perdido (a tela foi para o fundo): nada foi pedido à TV. */
class LeaseLost extends Error {}

/** O nome de cada tipo de TV quando ela não disse o dela. */
export const ADD_KIND_LABELS: Readonly<Record<AddTvKind, string>> = {
  android: 'Android TV',
  samsung: 'Samsung',
  roku: 'Roku',
};

/** O nome que a TV disse; sem ele, o do tipo dela. */
const ownName = (tv: AddFoundTv): string => tv.name ?? ADD_KIND_LABELS[tv.kind];

/**
 * Como cada tipo aceita o controle novo: a Android TV mostra um código, a Samsung pede "Permitir" na tela e a Roku não
 * pede nada (o controle pela rede vale sem aceite).
 */
export const ADD_KIND_ACCEPT: Readonly<Record<AddTvKind, 'code' | 'allow' | 'none'>> = {
  android: 'code',
  samsung: 'allow',
  roku: 'none',
};

/**
 * O estado do passo a passo "Conectar nova TV", sem tela: vai nos `providers` do componente que o
 * mostra. Segue o caminho real do conector: escolher o PC ligado que ainda não tem TV, o PC procura as TVs da rede
 * (`tv.discover.v1`), escolher qualquer TV achada (o PC passa a controlá-la: `tv.select.v1`), criar a TV (passkey) e aceitar nela: o "Permitir"
 * da Samsung com contagem e "tentar de novo" quando vence, ou o código da Android TV (`tv.pair.v1`). No fim, o apelido
 * opcional; `finish` passa o controle para a TV nova.
 *
 * Para quem não é o administrador a TV já existe (parear o PC a criou, `AddPc.tvId`): nada é criado, e o PC sem TV fica
 * fora da escolha.
 *
 * No app, "Este celular" vem na lista dos PCs: ele mesmo procura e pareia a TV, sem PC, sem aval e sem nada no servidor.
 * No fim a pessoa diz se essa TV já é uma das da conta.
 */
@Injectable()
export class TvAddFlowState implements OnDestroy {
  private readonly api = inject(TvAddApi);
  private readonly permission = inject(TvPermissionService);
  private readonly leases = inject(TvPromptLease);
  private readonly paint = inject(WAIT_FOR_PAINT);
  private readonly store = inject(TvStore);
  private readonly prefs = inject(TvPrefs);
  private readonly access = inject(TvAccess);
  private readonly session = inject(SessionState);
  private readonly phones = inject(PhoneTvs);
  private readonly pairing = inject(PhonePairing);
  private readonly askLink = inject(TV_LINK_QUESTION);

  /** Quantos segundos a contagem do "Permitir" mostra e espera. */
  allowSeconds = ALLOW_SECONDS;
  /** Quanto cada pedido ao PC ou à TV pode levar antes de o passo desistir e oferecer tentar de novo. */
  waitMs = ADD_WAIT_MS;
  /** Quanto esperar o PC confirmar a troca de TV, e de quanto em quanto conferir. */
  switchMs = ADD_SWITCH_MS;
  switchPollMs = ADD_SWITCH_POLL_MS;
  /** Prazo da primeira procura que confere a troca (cancelada e repetida quando vence) e o maior das seguintes. */
  switchScanMs = ADD_SWITCH_SCAN_MS;
  switchScanMaxMs = ADD_SWITCH_SCAN_MAX_MS;

  readonly step = signal<AddStep>(ADD_STEPS[0]);
  readonly stepNumber = computed(() => ADD_STEPS.indexOf(this.step()) + 1);
  readonly pcs = signal<AddPc[] | null>(null);
  readonly pcsFailed = signal(false);
  readonly pc = signal<AddPc | null>(null);
  readonly scanStatus = signal<AddScanOutcome | null>(null);
  readonly found = signal<AddFoundTv[]>([]);
  readonly tv = signal<AddFoundTv | null>(null);
  readonly phase = signal<AcceptPhase>('creating');
  readonly failure = signal<AddFailure>('failed');
  readonly left = signal(0);
  readonly code = signal('');
  readonly nickname = signal('');
  readonly nameMax = TV_NAME_MAX;
  /** An account that is not the administrator: only its own PCs, and the nickname is only for itself. */
  readonly ownOnly = this.session.isGuest;
  /**
   * The chosen TV is new to the PC, so it will ask to be accepted, and this account may not ask it to: said before
   * anything changes.
   */
  readonly blocked = computed(() => {
    const tv = this.tv();
    if (this.byPhone()) return tv !== null && !this.access.control();
    return tv !== null && !tv.controlled && !this.mayAsk(tv.kind);
  });
  /** Quem conecta a TV é este celular. */
  private readonly byPhone = computed(() => this.pc()?.slug === PHONE_PC);
  /** A TV que aceitou este celular neste passo a passo. */
  private accepted: UniOverTvRef | null = null;
  readonly codeOk = computed(() => isPairCode(this.code()));
  private readonly taken = computed(
    () => new Set((this.store.tvs() ?? []).map((tv) => tv.agentSlug)),
  );
  /** PCs que a API recusou por já terem TV (409), antes de a lista de TVs deste aparelho saber disso. */
  private readonly refused = signal<ReadonlySet<string>>(new Set());
  /**
   * A lista do administrador já mostrou o "Permitir" desta TV como pedido nesta espera: só então a API vê o aceite
   * (o pedido passa a não constar). Uma TV recém-criada costuma nunca aparecer assim.
   */
  private readonly tracked = signal(false);
  /**
   * "Já apertei Permitir" vale quando a API não pode confirmar: durante a contagem, se ela ainda não mostrou o pedido,
   * ou depois que o aviso acabou sem ela mostrar.
   */
  readonly canConfirm = computed(
    () =>
      this.step() === 'accept' &&
      (this.phase() === 'confirm' || (this.phase() === 'waiting' && !this.tracked())),
  );
  private created: { slug: string; id: string } | null = null;
  /** A criação de cada PC neste passo a passo, a caminho ou pronta: voltar não a repete. A que falha sai daqui. */
  private readonly creations = new Map<string, Promise<{ id: string }>>();
  /**
   * As TVs para as quais o PC trocou, ou pode ter trocado sem confirmar a tempo, neste passo a passo: elas sempre pedem o
   * aceite, mesmo num PC que já tinha TV.
   */
  private readonly switched = new Set<string>();
  /** Cada pedido leva o número da vez; voltar ou sair invalida o que ainda estava a caminho. */
  private run = 0;
  /** A vez da leitura da lista de PCs: só a última a pedir mexe na tela. */
  private pcsRun = 0;
  /**
   * Um pedido à API a caminho (procurar, criar, pedir o aviso, parear): o segundo toque não manda outro. Só a vez que
   * mandou o libera; voltar libera na hora.
   */
  private busy = false;
  /** O pedido de código da Android TV (`pair(false)`) ainda sem resposta. */
  private requestingCode = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /**
   * O aval do celular: vale do pedido do aviso (ou do código) até o aceite, a falha, o "voltar" ou a saída. Na Android TV
   * ele passa pela digitação do código, e só acaba quando o pareamento termina.
   */
  private lease: PromptLeaseHandle | null = null;

  ngOnDestroy(): void {
    this.run++;
    this.stopTimer();
    this.dropLease();
    this.dropPair();
    this.code.set('');
  }

  pcState(pc: AddPc): 'ready' | 'off' | 'taken' | 'no-tv' {
    if (pc.tvId === null) return 'no-tv';
    const taken = this.taken().has(pc.slug) || this.refused().has(pc.slug);
    if (taken && this.created?.slug !== pc.slug) return 'taken';
    return pc.online ? 'ready' : 'off';
  }

  /**
   * Todo PC ligado pode ser escolhido: o que já tem TV reconecta a TV dele, sem criar outra nem pedir aceite. Só fica de
   * fora o que a API recusou com uma TV que esta lista não mostra (escolhê-lo de novo daria o mesmo erro).
   */
  pcChoosable(pc: AddPc): boolean {
    return pc.online && pc.tvId !== null && !this.refused().has(pc.slug);
  }

  /** Algum PC da lista pode ser escolhido agora; sem nenhum, a tela oferece reler a lista. */
  readonly anyChoosable = computed(() => (this.pcs() ?? []).some((pc) => this.pcChoosable(pc)));

  /** Some PC of the list has a TV (or may get one), so turning a PC on helps. */
  readonly anyWithTv = computed(() => (this.pcs() ?? []).some((pc) => pc.tvId !== null));

  /** O nome de cada TV achada na tela: os iguais levam um número, na ordem do `id` (a mesma em toda procura). */
  private readonly labels = computed(() => {
    const list = this.found();
    const names = new Set(list.map(ownName));
    const labels = new Map<string, string>();
    for (const name of names) {
      const same = list.filter((tv) => ownName(tv) === name).map((tv) => tv.id);
      if (same.length === 1) {
        labels.set(same[0], name);
        continue;
      }
      let number = 0;
      for (const id of same.sort()) {
        // Um número que já é o nome de outra TV achada fica de fora.
        do number++;
        while (names.has(`${name} ${number}`));
        labels.set(id, `${name} ${number}`);
      }
    }
    return labels;
  });

  tvName(tv: AddFoundTv): string {
    return this.labels().get(tv.id) ?? ownName(tv);
  }

  /** Lê os PCs e já marca o primeiro ligado sem TV; sem nenhum, o primeiro ligado (reconecta a TV dele). */
  async loadPcs(): Promise<void> {
    const read = ++this.pcsRun;
    this.pcsFailed.set(false);
    // Sem a lista antiga na tela: a releitura mostra "Lendo os PCs..." e, se falhar, o aviso de falha.
    this.pcs.set(null);
    try {
      const list = await this.within(this.api.pcs());
      if (read !== this.pcsRun) return;
      this.pcs.set(list);
      this.pc.set(
        list.find((pc) => this.pcState(pc) === 'ready') ??
          list.find((pc) => this.pcChoosable(pc)) ??
          null,
      );
    } catch {
      if (read === this.pcsRun) this.pcsFailed.set(true);
    }
  }

  /** "Começar": sai do "Como funciona" e vai escolher o PC. */
  start(): void {
    this.step.set('pc');
  }

  async scan(): Promise<void> {
    const pc = this.pc();
    if (!pc || !this.pcChoosable(pc) || this.busy) return;
    const run = ++this.run;
    this.scanStatus.set(null);
    this.step.set('scan');
    const result: { status: AddScanOutcome; items: AddFoundTv[] } = await this.send(run, () =>
      this.within(this.api.scan(pc.slug)),
    ).catch((error: unknown) => ({
      status: error instanceof StepTimeout ? 'timeout' : 'failed',
      items: [],
    }));
    if (run !== this.run) return;
    this.scanStatus.set(result.status);
    this.found.set(result.items);
    // A TV que o PC já controla vem marcada; sem ela, a única achada. Qualquer outra pode ser escolhida.
    const only = result.items.length === 1 ? result.items[0] : null;
    this.tv.set(result.items.find((tv) => tv.controlled) ?? only);
    if (result.status === 'ok') this.step.set('found');
  }

  /** Cria a TV (uma vez por PC) e pede o aceite: a Samsung mostra "Permitir"; a Android TV, um código. */
  async accept(): Promise<void> {
    const pc = this.pc();
    const tv = this.tv();
    if (!pc || pc.tvId === null || !tv || this.busy) return;
    const run = ++this.run;
    this.phase.set('creating');
    this.step.set('accept');
    if (this.blocked()) {
      this.fail('permission');
      return;
    }
    if (this.byPhone()) {
      if (ADD_KIND_ACCEPT[tv.kind] === 'code') this.phase.set('show-code');
      else await this.acceptOnTv(run, tv);
      return;
    }
    if (!tv.controlled && !(await this.switchTo(run, pc, tv))) return;
    const fresh = this.switched.has(tv.id);
    const known = pc.tvId
      ? { id: pc.tvId }
      : (this.store.tvs() ?? []).find((item) => item.agentSlug === pc.slug);
    // Uma TV criada aqui ainda espera o aceite, mesmo que a lista já a mostre.
    if (known && !this.creations.has(pc.slug)) {
      this.created = { slug: pc.slug, id: known.id };
      if (!fresh) {
        await this.reconnect(run, known.id, tv.kind);
        return;
      }
    } else {
      try {
        const made = await this.send(run, () => this.createOnce(pc.slug, ownName(tv)));
        if (run !== this.run) return;
        this.created = { slug: pc.slug, id: made.id };
      } catch (error) {
        if (run !== this.run) return;
        this.fail(this.createFailure(error));
        return;
      }
    }
    if (run !== this.run) return;
    // A API sempre cria a TV com "permissão não pedida": o aviso da Samsung sempre é pedido aqui.
    await this.askTv(tv.kind);
  }

  /** The accept each kind asks for, when the account may ask the TV for it. */
  private async askTv(kind: AddTvKind): Promise<void> {
    const how = ADD_KIND_ACCEPT[kind];
    if (!this.mayAsk(kind)) this.fail('permission');
    else if (how === 'code') this.phase.set('show-code');
    else if (how === 'allow') await this.askAllow();
    else this.step.set('done');
  }

  /** "Permitir" is asked with `tv:control`; the code needs the waiting screen, of whoever controls or opens apps. */
  private mayAsk(kind: AddTvKind): boolean {
    const how = ADD_KIND_ACCEPT[kind];
    return how === 'none' || (how === 'allow' ? this.access.control() : this.access.prompt());
  }

  /**
   * O PC passa a controlar a TV escolhida (`tv.select.v1`) e reinicia o conector: o passo espera uma procura mostrá-la
   * como a dele. Uma TV nova para o PC sempre pede o aceite depois (código ou "Permitir"). `false` com a falha na tela.
   */
  private async switchTo(run: number, pc: AddPc, tv: AddFoundTv): Promise<boolean> {
    this.phase.set('switching');
    // Marked before asking: the PC may finish the switch after this step gives up or the person goes back.
    this.switched.add(tv.id);
    let outcome: Exclude<AddSelectStatus, 'ok'> | 'timeout' | 'switch' | 'done';
    try {
      outcome = await this.send(run, async () => {
        const status = await this.within(this.api.select(pc.slug, tv.id));
        if (status !== 'ok') return status;
        const until = Date.now() + this.switchMs;
        let limit = this.switchScanMs;
        for (;;) {
          if (run !== this.run) return 'failed';
          const left = until - Date.now();
          if (left <= 0) return 'switch';
          const ms = Math.min(limit, left);
          const seen = await this.within(this.api.scan(pc.slug, ms), ms).catch((error: unknown) => {
            // Só uma procura que passou do prazo pede mais tempo; a recusada na hora se repete com o mesmo.
            if (error instanceof StepTimeout || error instanceof TimeoutError) {
              limit = Math.min(limit * 2, this.switchScanMaxMs);
            }
            return null;
          });
          if (
            seen?.status === 'ok' &&
            seen.items.some((item) => item.id === tv.id && item.controlled)
          ) {
            return 'done';
          }
          const rest = until - Date.now();
          if (rest <= 0) return 'switch';
          await new Promise((done) => setTimeout(done, Math.min(this.switchPollMs, rest)));
        }
      });
    } catch (error) {
      outcome = error instanceof StepTimeout ? 'timeout' : 'failed';
    }
    if (run !== this.run) return false;
    if (outcome !== 'done') {
      this.fail(outcome === 'not_found' ? 'gone' : outcome);
      return false;
    }
    const now = { ...tv, controlled: true };
    this.found.update((list) =>
      list.map((item) => (item.id === tv.id ? now : { ...item, controlled: false })),
    );
    this.tv.set(now);
    this.phase.set('creating');
    return true;
  }

  /**
   * A TV que este PC já controla guarda a chave (Android), o token (Samsung) ou não precisa de nada (Roku): reconectar
   * nunca pede código nem "Permitir". Só uma Samsung que esqueceu o PC (a API mostra o pedido) pede o aviso de novo, e só
   * uma Android TV que o PC diz não estar pareada (o código nunca foi concluído) pede o código.
   * Sem a leitura da API, ou sem a TV na lista dela (`null`), a falha fica na tela (com "Tentar de novo"): uma TV que
   * esqueceu o PC não aparece conectada.
   */
  private async reconnect(run: number, id: string, kind: AddTvKind): Promise<void> {
    let forgot: boolean | null = false;
    try {
      if (kind !== 'roku') {
        forgot = await this.send(run, () =>
          this.within(kind === 'samsung' ? this.api.permissionNeeded(id) : this.api.notPaired(id)),
        );
      }
    } catch (error) {
      if (run === this.run) this.fail(error instanceof StepTimeout ? 'timeout' : 'failed');
      return;
    }
    if (run !== this.run) return;
    if (forgot === null) this.fail('failed');
    else if (forgot) await this.askTv(kind);
    else this.step.set('done');
  }

  /** O celular pede e espera o aceite na tela da TV (ou nem isso, numa TV que não pergunta nada). */
  private async acceptOnTv(run: number, tv: AddFoundTv): Promise<void> {
    this.phase.set('asking');
    try {
      const method = await this.send(run, () => this.within(this.pairing.start(tv.id)));
      if (run !== this.run) return;
      if (method === 'code') {
        this.phase.set('code');
        return;
      }
      // O app conta o aceite: a pessoa não precisa confirmar nada.
      this.tracked.set(true);
      this.phase.set('waiting');
      this.startTimer();
      const accepted = await this.pairing.accepted(tv.id, this.allowSeconds * 1000);
      if (run !== this.run) return;
      this.stopTimer();
      if (accepted) await this.keepOnPhone(accepted);
      else this.phase.set('expired');
    } catch (error) {
      if (run === this.run) this.failPhone(tv, error);
    }
  }

  /** A TV mostra o código e o celular o entrega: nada passa pelo servidor. */
  private async pairOnPhone(withCode: boolean): Promise<void> {
    const tv = this.tv();
    if (!tv || this.busy || (withCode && !this.codeOk())) return;
    const run = ++this.run;
    const code = this.code();
    if (!withCode) {
      this.requestingCode = true;
      await this.acceptOnTv(run, tv);
      if (run === this.run) this.requestingCode = false;
      return;
    }
    this.phase.set('asking');
    try {
      const accepted = await this.send(run, () => this.within(this.pairing.finish(tv.id, code)));
      if (run === this.run) await this.keepOnPhone(accepted);
    } catch (error) {
      if (run === this.run) this.failPhone(tv, error);
    } finally {
      if (run === this.run) this.code.set('');
    }
  }

  /** Guardada já aqui: sair antes de "Concluir" não perde a TV que aceitou. */
  private async keepOnPhone(tv: UniOverTvRef): Promise<void> {
    this.accepted = tv;
    await this.phones.keep(tv, null);
    this.step.set('done');
  }

  private failPhone(tv: AddFoundTv, error: unknown): void {
    if (error instanceof StepTimeout) {
      this.pairing.cancel(tv.id);
      this.fail('timeout');
      return;
    }
    const why = pairFailureOf(error);
    this.fail(why === 'forbidden' ? 'failed' : why);
  }

  /**
   * A TV pode já ser da conta, por um PC: só a pessoa sabe, e só entre as que podem ser ela. Devolve o id da TV na lista da
   * conta.
   */
  private async linkOnPhone(tv: UniOverTvRef): Promise<string> {
    const own = phoneTvId(tv.id);
    // Pareada de novo, ela segue sendo a TV que já era.
    if (!this.phones.find(own)) return this.phones.linkedTo(tv.id) ?? own;
    const kind = this.tv()?.kind;
    const choices = (this.store.tvs() ?? []).filter(
      (item) =>
        !isPhoneTv(item.id) &&
        this.phones.find(item.id) === null &&
        (item.kind === null || item.kind === kind),
    );
    const chosen = choices.length > 0 ? await this.askLink(choices) : null;
    if (chosen) await this.phones.keep(tv, chosen);
    return chosen ?? own;
  }

  async askAllow(): Promise<void> {
    const tv = this.tv();
    if (this.byPhone() && tv && !this.busy) return this.acceptOnTv(++this.run, tv);
    const id = this.created?.id;
    if (!id || this.busy) return;
    const run = ++this.run;
    this.tracked.set(false);
    this.phase.set('asking');
    const outcome = await this.send(run, async () => {
      // O texto do que vai aparecer na TV já está à vista quando o aval abre e o aviso é pedido.
      const lease = await this.openLeaseWithin(run, id);
      return lease ? this.within(this.permission.ask(id)) : ('failed' as const);
    }).catch((error: unknown) =>
      error instanceof StepTimeout ? ('timeout' as const) : ('failed' as const),
    );
    if (run !== this.run) return;
    if (outcome !== 'asked' && outcome !== 'busy') {
      this.dropLease();
      this.fail(
        outcome === 'unreachable' || outcome === 'unsupported' || outcome === 'timeout'
          ? outcome
          : 'failed',
      );
      return;
    }
    this.phase.set('waiting');
    this.startTimer();
    const lease = this.lease;
    const granted = await this.permission.waitForGrant(this.stillNeeded(id, run), {
      timeoutMs: this.allowSeconds * 1000,
      stop: () => lease?.lost() === true,
    });
    if (run !== this.run) return;
    this.stopTimer();
    this.dropLease();
    if (granted) this.step.set('done');
    else this.phase.set(this.tracked() ? 'expired' : 'confirm');
  }

  /** "Já apertei Permitir" quando a API não pode confirmar o aceite (`canConfirm`): passa ao fim e larga a espera. */
  confirmAllow(): void {
    if (!this.canConfirm()) return;
    this.run++;
    this.stopTimer();
    this.dropLease();
    this.step.set('done');
  }

  /** Android TV: sem código a TV mostra um na tela; com ele o pareamento termina. */
  async pair(withCode: boolean): Promise<void> {
    if (this.byPhone()) return this.pairOnPhone(withCode);
    const id = this.created?.id;
    if (!id || this.busy || (withCode && !this.codeOk())) return;
    const run = ++this.run;
    const code = withCode ? this.code() : undefined;
    this.phase.set('asking');
    this.requestingCode = !withCode;
    try {
      await this.send(run, async () => {
        // O texto do que vai aparecer na TV já está à vista; o aval abre antes do código e segue até o fim do pareamento.
        if (!withCode || !this.lease || this.lease.lost()) {
          if (!(await this.openLeaseWithin(run, id))) throw new LeaseLost();
        }
        return this.within(this.api.pair(id, code));
      });
    } catch (error) {
      if (run !== this.run) return;
      this.dropLease();
      if (error instanceof LeaseLost) {
        this.fail('code');
        return;
      }
      if (error instanceof StepTimeout) {
        // O PC pode seguir esperando o código que nunca chegou: larga esse pareamento antes de pedir outro.
        if (!withCode) this.api.cancelPair(id).catch(() => undefined);
        this.fail('timeout');
        return;
      }
      const why = pairFailureOf(error);
      this.fail(why === 'forbidden' ? 'failed' : why);
      return;
    } finally {
      // Uma vez largada (voltar, sair) não mexe em nada: o código da vez nova pode já estar sendo digitado.
      if (run === this.run) {
        this.requestingCode = false;
        this.code.set('');
      }
    }
    if (run !== this.run) return;
    if (withCode) {
      this.dropLease();
      this.step.set('done');
    } else this.phase.set('code');
  }

  /** Guarda o código digitado já limpo e devolve o texto que o campo deve mostrar. */
  typeCode(raw: string): string {
    const clean = cleanPairCode(raw);
    this.code.set(clean);
    return clean;
  }

  back(): void {
    this.run++;
    this.busy = false;
    this.stopTimer();
    this.dropLease();
    this.dropPair();
    this.code.set('');
    const step = this.step();
    const pc = this.pc();
    // Um PC recusado não segue escolhido: a volta vai direto à escolha do PC.
    const unusable = pc !== null && !this.pcChoosable(pc);
    if (unusable) this.pc.set(null);
    if (step === 'accept' && !unusable) this.step.set('found');
    else this.step.set(step === 'pc' && ADD_SHOW_INTRO ? 'intro' : 'pc');
  }

  /**
   * "Concluir": a lista é relida, a TV nova passa a ser a do controle e o apelido (se houver) fica nela. `false`: há um
   * apelido digitado e ele não foi guardado, porque a lista não trouxe a TV nova.
   */
  async finish(): Promise<boolean> {
    const account = this.session.accountId();
    const id = this.accepted ? await this.linkOnPhone(this.accepted) : this.created?.id;
    if (!id) return true;
    await this.within(this.store.refreshTvs()).catch((error: unknown) => {
      if (!this.nickname().trim()) throw error;
    });
    // The account changed meanwhile: neither the choice nor the nickname belongs to the new one.
    if (account !== this.session.accountId()) return true;
    this.store.selectTv(id);
    const name = this.nickname().trim();
    if (this.store.selectedTv()?.id !== id) return !name;
    if (name) this.prefs.set({ name });
    return true;
  }

  readonly permissionText = $localize`:@@tv.add.fail.permission:Sua conta não pode controlar a TV, e esta TV precisa disso para aceitar o UniOver. Peça a quem administra o app para liberar o controle.`;

  failureText(): string {
    switch (this.failure()) {
      case 'taken':
        return $localize`:@@tv.add.fail.taken:Este PC já tem uma TV. Escolha outro PC.`;
      case 'unreachable':
        return $localize`:@@tv.add.fail.unreachable:A TV não respondeu ao PC. Confira se ela está ligada e na mesma rede.`;
      case 'unsupported':
        return $localize`:@@tv.add.fail.unsupported:O conector deste PC é antigo. Atualize-o e tente de novo.`;
      case 'offline':
        return $localize`:@@tv.add.fail.offline:O PC ficou sem conexão. Confira se ele está ligado e tente de novo.`;
      case 'gone':
        return $localize`:@@tv.add.fail.gone:A TV não apareceu mais na rede do PC. Ligue a TV e procure de novo.`;
      case 'switch':
        return $localize`:@@tv.add.fail.switch:O PC não confirmou a troca de TV. Confira se o PC e a TV estão ligados e tente de novo.`;
      case 'permission':
        return this.permissionText;
      case 'code':
        return $localize`:@@tv.add.fail.code:O código não serviu ou venceu. Peça outro.`;
      case 'stepup':
        return $localize`:@@tv.add.fail.stepup:A passkey não foi confirmada. Nada foi conectado.`;
      case 'wait':
        return $localize`:@@tv.add.fail.wait:Espere alguns segundos e tente de novo.`;
      case 'timeout':
        return $localize`:@@tv.add.fail.timeout:A TV não respondeu a tempo. Confira se a TV e o PC estão ligados e na mesma rede, e tente de novo.`;
      default:
        return $localize`:@@tv.add.fail.generic:Não deu para conectar agora. Tente de novo.`;
    }
  }

  private createOnce(slug: string, name: string): Promise<{ id: string }> {
    let request = this.creations.get(slug);
    if (!request) {
      request = this.api.create(slug, name);
      this.creations.set(slug, request);
      // Runs even when the step that asked was left: a refusal that answers late still counts.
      request.catch((error: unknown) => {
        this.creations.delete(slug);
        if (this.createFailure(error) === 'taken' && !this.taken().has(slug)) this.refuse(slug);
      });
    }
    return request;
  }

  /**
   * Marks a PC the API refused. Off the accept step, which shows the failure itself, it also stops being chosen and the
   * steps that depend on it go back to the PC choice.
   */
  private refuse(slug: string): void {
    this.refused.update((slugs) => new Set([...slugs, slug]));
    const step = this.step();
    if (step === 'accept' || this.pc()?.slug !== slug) return;
    this.pc.set(null);
    if (step !== 'scan' && step !== 'found') return;
    this.run++;
    this.busy = false;
    this.step.set('pc');
  }

  private createFailure(error: unknown): AddFailure {
    const problem = problemOf(error);
    if (problem && isStepUpRequired(problem)) return 'stepup';
    return error instanceof HttpErrorResponse && error.status === 409 ? 'taken' : 'failed';
  }

  /**
   * A TV ainda espera o "Permitir"? Lê a lista de TVs da conta (a lista de pendentes da conta só traz as TVs da
   * própria conta). A API só vê o aceite como o pedido deixando de constar, e só guarda o pedido que o agente anunciou
   * com a TV já criada: numa TV nova o campo fica falso antes, durante e depois do aceite. Por isso só vale como aceite
   * depois de ver o pedido (`tracked`); sem isso a pessoa confirma (`confirmAllow`). TV fora da lista e erro de leitura
   * seguem esperando; outra vez na tela (voltar, sair, novo pedido) larga a espera.
   */
  private stillNeeded(id: string, run: number): () => Promise<boolean> {
    return async () => {
      if (run !== this.run) return false;
      try {
        const needed = await this.within(this.api.permissionNeeded(id));
        if (run !== this.run) return false;
        if (needed === true) this.tracked.set(true);
        else if (needed === false && this.tracked()) return false;
      } catch {
        // sem leitura (ou sem resposta a tempo): segue esperando
      }
      return true;
    };
  }

  /**
   * O pedido, mas com prazo: sem resposta em `ms` (`waitMs` por padrão) ele falha com `StepTimeout` e o passo mostra o
   * que fazer. A resposta que chega depois é ignorada (quem esperava já seguiu).
   */
  private within<T>(request: Promise<T>, ms = this.waitMs): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StepTimeout()), ms);
    });
    return Promise.race([request, limit]).finally(() => clearTimeout(timer));
  }

  /** Manda um pedido por vez: marca `busy` na ida e só a vez que mandou o libera na volta. */
  private async send<T>(run: number, request: () => Promise<T>): Promise<T> {
    this.busy = true;
    try {
      return await request();
    } finally {
      if (run === this.run) this.busy = false;
    }
  }

  /**
   * Abre o aval depois de o texto novo ir à tela. `null` se a vez mudou, ou se o aval já nasceu perdido (aba no fundo):
   * então nada é pedido à TV.
   */
  private async openLeaseWithin(run: number, tvId: string): Promise<PromptLeaseHandle | null> {
    const gate = { gone: false };
    try {
      return await this.within(this.openLease(run, tvId, gate));
    } catch (error) {
      // Um aval que abrir depois do prazo é largado ao chegar.
      gate.gone = true;
      throw error;
    }
  }

  private async openLease(
    run: number,
    tvId: string,
    gate: { gone: boolean },
  ): Promise<PromptLeaseHandle | null> {
    await this.paint();
    if (run !== this.run) return null;
    this.dropLease();
    // Se o aval já nasce perdido, `lease` ainda não existe aqui: o retorno abaixo trata esse caso.
    const made: { lease?: PromptLeaseHandle } = {};
    const lease = await this.leases.hold(tvId, () => {
      if (made.lease !== undefined && this.lease === made.lease) this.lose();
    });
    made.lease = lease;
    if (run !== this.run || gate.gone) {
      lease.release();
      return null;
    }
    this.lease = lease;
    return lease.lost() ? null : lease;
  }

  private dropLease(): void {
    this.lease?.release();
    this.lease = null;
  }

  /**
   * A tela foi para o fundo (ou a página fechou): o aval acabou e a espera para. A Samsung mostra o aviso vencido, com
   * "Tentar de novo"; a Android TV, o código que perdeu a vez.
   */
  private lose(): void {
    if (this.step() !== 'accept') return;
    const phase = this.phase();
    if (phase !== 'asking' && phase !== 'waiting' && phase !== 'code') return;
    this.run++;
    this.busy = false;
    this.stopTimer();
    this.dropLease();
    this.code.set('');
    if (ADD_KIND_ACCEPT[this.tv()?.kind ?? 'samsung'] === 'code') this.fail('code');
    else this.phase.set('expired');
  }

  private fail(why: AddFailure): void {
    this.stopTimer();
    this.failure.set(why);
    this.phase.set('failed');
  }

  private startTimer(): void {
    this.stopTimer();
    this.left.set(this.allowSeconds);
    this.timer = setInterval(() => this.left.update((value) => Math.max(0, value - 1)), 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Saiu com a Android TV mostrando o código: o PC larga o pareamento que esperava. */
  private dropPair(): void {
    const asked = this.phase() === 'code' || (this.phase() === 'asking' && this.requestingCode);
    this.requestingCode = false;
    const tv = this.tv();
    if (this.byPhone()) {
      if (this.step() === 'accept' && tv && (asked || this.phase() === 'waiting')) {
        this.pairing.cancel(tv.id);
      }
      return;
    }
    if (this.step() === 'accept' && asked && this.created) {
      this.api.cancelPair(this.created.id).catch(() => undefined);
    }
  }
}
