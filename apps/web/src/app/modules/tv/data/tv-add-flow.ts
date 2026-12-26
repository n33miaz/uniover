import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { readNativeShell } from '../../../core/native/native-shell';
import { isAndroid } from '../../../core/pwa/install-env';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { TvAccess } from './tv-access';
import { PhonePairing } from './transport/phone-pairing';
import { PhoneTvAccount } from './transport/phone-tv-account';
import { PhoneTvs, isDeviceTv, phoneTvId } from './transport/phone-tvs';
import { TV_LINK_QUESTION } from './transport/tv-link-question';
import type { UniOverTvRef } from '../../../core/native/native-plugins';
import { AddFoundTv, AddPc, AddTvKind, PHONE_PC, TvAddApi } from './tv-add-api';
import { AddFailure, addFailureText, createFailureOf } from './tv-add-failure';
import { StepTimeout, SwitchOutcome, switchPcTv, withDeadline } from './tv-add-flow-switch';
import {
  ADD_CODE_MS,
  ADD_KIND_ACCEPT,
  ADD_SWITCH_MS,
  ADD_SWITCH_POLL_MS,
  ADD_SWITCH_SCAN_MAX_MS,
  ADD_SWITCH_SCAN_MS,
  ADD_WAIT_MS,
  ALLOW_SECONDS,
  AcceptPhase,
  AddScanOutcome,
  AddStep,
  addScreenOf,
  foundTvLabels,
  ownName,
} from './tv-add-steps';
import { cleanPairCode, isPairCode, pairFailureOf } from './tv-pair';
import { TV_NAME_MAX, TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

export type { AddFailure } from './tv-add-failure';

export {
  ADD_CODE_MS,
  ADD_KIND_ACCEPT,
  ADD_SCREENS,
  ADD_SWITCH_MS,
  ADD_SWITCH_POLL_MS,
  ADD_SWITCH_SCAN_MAX_MS,
  ADD_SWITCH_SCAN_MS,
  ADD_WAIT_MS,
  ALLOW_SECONDS,
} from './tv-add-steps';
export type { AcceptPhase, AddScanOutcome, AddStep } from './tv-add-steps';

/** O aval abriu já perdido (a tela foi para o fundo): nada foi pedido à TV. */
class LeaseLost extends Error {}

/**
 * O estado do passo a passo "Conectar nova TV", sem tela: vai nos `providers` do componente que o
 * mostra. Abre procurando pelo melhor caminho que houver (`open`): este celular, ou um PC ligado da conta
 * (`tv.discover.v1`). A pessoa toca numa TV achada que ainda não está conectada (`choose`; o PC passa a controlá-la:
 * `tv.select.v1`), a TV é criada (passkey) e aceita nela: o "Permitir" da Samsung com contagem e "tentar de novo" quando
 * vence, ou o código da Android TV (`tv.pair.v1`). No fim, o apelido opcional; `finish` passa o controle para a TV nova.
 *
 * Para quem não é o administrador a TV do próprio PC já existe (parear o PC a criou, `AddPc.tvId`): nada é criado, e o PC
 * próprio sem TV fica fora da escolha. Num PC compartilhado com a conta (`AddPc.shared`) a TV é criada, e só enquanto ele
 * não controla nenhuma (`AddPc.inUse`).
 *
 * No app, "Este celular" vem na lista dos PCs: ele mesmo procura e pareia a TV, sem PC e sem aval. No fim a pessoa diz se
 * essa TV já é uma das que um PC da conta controla; se não é, ela entra na conta sozinha (`PhoneTvAccount`).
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
  private readonly account = inject(PhoneTvAccount);
  private readonly env = inject(INSTALL_ENV);

  /** An Android device: the app is what connects a TV on it, with no PC. */
  readonly android = isAndroid(this.env);
  /** The page is already inside the app. */
  readonly inApp = readNativeShell(this.env.userAgent) !== null;

  /** Quantos segundos a contagem do "Permitir" mostra e espera. */
  allowSeconds = ALLOW_SECONDS;
  /** Quanto cada pedido ao PC ou à TV pode levar antes de o passo desistir e oferecer tentar de novo. */
  waitMs = ADD_WAIT_MS;
  /** Quanto o código na tela da TV vale: depois disso o passo diz que venceu e oferece pedir outro. */
  codeMs = ADD_CODE_MS;
  /** Quanto esperar o PC confirmar a troca de TV, e de quanto em quanto conferir. */
  switchMs = ADD_SWITCH_MS;
  switchPollMs = ADD_SWITCH_POLL_MS;
  /** Prazo da primeira procura que confere a troca (cancelada e repetida quando vence) e o maior das seguintes. */
  switchScanMs = ADD_SWITCH_SCAN_MS;
  switchScanMaxMs = ADD_SWITCH_SCAN_MAX_MS;

  readonly step = signal<AddStep>('scan');
  readonly screen = computed(() => addScreenOf(this.step()));
  readonly pcs = signal<AddPc[] | null>(null);
  readonly pcsFailed = signal(false);
  readonly pc = signal<AddPc | null>(null);
  readonly scanStatus = signal<AddScanOutcome | null>(null);
  /** The TVs that answered and are not connected yet. */
  readonly found = signal<AddFoundTv[]>([]);
  /** TVs answered, and every one of them is already connected. */
  readonly allConnected = signal(false);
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
  private readonly blocked = computed(() => {
    const tv = this.tv();
    if (this.byPhone()) return tv !== null && !this.access.control();
    return tv !== null && !tv.controlled && !this.mayAsk(tv.kind);
  });
  /** Quem conecta a TV é este celular. */
  readonly byPhone = computed(() => this.pc()?.slug === PHONE_PC);
  /** A TV que este celular conecta fica também na conta: dito antes de qualquer coisa sair. */
  readonly savesInAccount = computed(() => this.byPhone() && this.phones.savesInAccount());
  /** A TV que aceitou este celular neste passo a passo. */
  private accepted: UniOverTvRef | null = null;
  /** Enquanto a pessoa ainda pode dizer qual TV é, ela não entra na conta. */
  private release: () => void = () => undefined;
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
  /** The last search showed the PC controlling a TV, of the account or not. */
  private controls = false;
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
  private codeTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * O aval do celular: vale do pedido do aviso (ou do código) até o aceite, a falha, o "voltar" ou a saída. Na Android TV
   * ele passa pela digitação do código, e só acaba quando o pareamento termina.
   */
  private lease: PromptLeaseHandle | null = null;

  ngOnDestroy(): void {
    this.run++;
    this.pcsRun++;
    this.stopTimer();
    this.dropLease();
    this.dropPair();
    this.code.set('');
    this.release();
    // Left before "Concluir": the TV already paired enters the account with the next list, asked for now.
    if (this.accepted && this.phones.find(phoneTvId(this.accepted.id)))
      void this.store.refreshTvs();
  }

  pcState(pc: AddPc): 'ready' | 'off' | 'taken' | 'no-tv' {
    const refused = this.refused().has(pc.slug);
    if (pc.shared) return pc.inUse || refused ? 'taken' : pc.online ? 'ready' : 'off';
    if (pc.tvId === null) return 'no-tv';
    const taken = this.taken().has(pc.slug) || refused;
    if (taken && this.created?.slug !== pc.slug) return 'taken';
    return pc.online ? 'ready' : 'off';
  }

  /**
   * Todo PC ligado da própria conta pode ser escolhido: o que já tem TV reconecta a TV dele, sem criar outra nem pedir
   * aceite. Só fica de fora o que a API recusou com uma TV que esta lista não mostra (escolhê-lo de novo daria o mesmo
   * erro). Um PC compartilhado só serve enquanto não controla TV nenhuma.
   */
  pcChoosable(pc: AddPc): boolean {
    if (!pc.online || this.refused().has(pc.slug)) return false;
    return pc.shared ? !pc.inUse : pc.tvId !== null;
  }

  /** The list was read and nothing in it can connect a TV now: the screen says what works on this device. */
  readonly noWay = computed(() => {
    const list = this.pcs();
    return list !== null && !list.some((pc) => this.pcChoosable(pc));
  });

  /** The best way besides the one in use, to offer when that one fails. */
  readonly otherWay = computed(() => this.bestWay(this.pc()));

  /**
   * This phone, when the app can do it; then an own PC that is on, first one without a TV (it leaves none behind); a PC
   * shared with the account comes last.
   */
  private bestWay(except: AddPc | null = null): AddPc | null {
    const usable = (this.pcs() ?? []).filter(
      (pc) => pc.slug !== except?.slug && this.pcChoosable(pc),
    );
    const own = usable.filter((pc) => !pc.shared);
    return own.find((pc) => this.pcState(pc) === 'ready') ?? own[0] ?? usable[0] ?? null;
  }

  /** O nome de cada TV achada na tela: os iguais levam um número, na ordem do `id` (a mesma em toda procura). */
  private readonly labels = computed(() => foundTvLabels(this.found()));

  tvName(tv: AddFoundTv): string {
    return this.labels().get(tv.id) ?? ownName(tv);
  }

  /** Lê quem pode conectar e procura pelo melhor caminho, sem nenhum toque. */
  async open(): Promise<void> {
    await this.loadPcs();
    await this.scan();
  }

  /** Lê os PCs e já escolhe o melhor caminho (`bestWay`). */
  async loadPcs(): Promise<void> {
    const read = ++this.pcsRun;
    this.pcsFailed.set(false);
    // Sem a lista antiga na tela: a releitura mostra a procura e, se falhar, o aviso de falha.
    this.pcs.set(null);
    this.pc.set(null);
    this.scanStatus.set(null);
    try {
      const list = await this.within(this.api.pcs());
      if (read !== this.pcsRun) return;
      this.pcs.set(list);
      this.pc.set(this.bestWay());
    } catch {
      if (read === this.pcsRun) this.pcsFailed.set(true);
    }
  }

  /** Procura por este caminho: a procura que estava no meio é largada. */
  async use(pc: AddPc): Promise<void> {
    if (!this.pcChoosable(pc)) return;
    this.run++;
    this.busy = false;
    this.pc.set(pc);
    await this.scan();
  }

  /** O caminho em uso não serve mais: procura pelo melhor dos outros, ou a tela diz o que funciona neste aparelho. */
  private restart(): void {
    this.run++;
    this.busy = false;
    this.pc.set(this.bestWay());
    this.found.set([]);
    this.step.set('scan');
    void this.scan();
  }

  async scan(): Promise<void> {
    const pc = this.pc();
    if (!pc || !this.pcChoosable(pc) || this.busy) return;
    const run = ++this.run;
    this.scanStatus.set(null);
    this.tv.set(null);
    this.step.set('scan');
    const result: { status: AddScanOutcome; items: AddFoundTv[]; left: AddFoundTv[] } =
      await this.send(run, async () => {
        const seen = await this.within(this.api.scan(pc.slug));
        return { ...seen, left: await this.notConnected(pc, seen.items) };
      }).catch((error: unknown) => ({
        status: error instanceof StepTimeout ? 'timeout' : 'failed',
        items: [],
        left: [],
      }));
    if (run !== this.run) return;
    const { status, items, left } = result;
    this.scanStatus.set(status);
    this.found.set(left);
    this.allConnected.set(items.length > 0 && left.length === 0);
    this.controls = items.some((tv) => tv.controlled);
    if (status === 'ok') this.step.set('found');
  }

  private async notConnected(pc: AddPc, items: readonly AddFoundTv[]): Promise<AddFoundTv[]> {
    // The setup guide opens this flow before anyone reads the TVs of the account.
    if (this.store.tvs() === null && !pc.tvId && items.some((tv) => tv.controlled)) {
      await this.within(this.store.refreshTvs()).catch(() => undefined);
    }
    const connected = await Promise.all(items.map((tv) => this.isConnected(pc, tv)));
    return items.filter((_, at) => !connected[at]);
  }

  /**
   * The account has this TV by the chosen way and it asks nothing of the person. Only a proof counts, never the name: a TV
   * nobody can tell, or whose pairing could not be read, is not connected.
   */
  private async isConnected(pc: AddPc, tv: AddFoundTv): Promise<boolean> {
    if (pc.slug === PHONE_PC) {
      const own = this.phones.find(this.phones.linkedTo(tv.id) ?? phoneTvId(tv.id));
      return own !== null && !own.status.needsPairing;
    }
    const id = this.tvOf(pc);
    // One created or switched to in this flow still waits for the accept, whatever the API says.
    if (!tv.controlled || !id || this.creations.has(pc.slug) || this.switched.has(tv.id)) {
      return false;
    }
    return (await this.forgot(id, tv.kind).catch(() => null)) === false;
  }

  /** The TV of the account this PC controls. A shared PC has none to give: its TV is always created. */
  private tvOf(pc: AddPc): string | undefined {
    if (pc.shared) return undefined;
    return pc.tvId ?? this.store.tvs()?.find((item) => item.agentSlug === pc.slug)?.id;
  }

  /** A pessoa tocou numa TV: conecta, ou pergunta antes se o PC pode deixar a TV que controla agora. */
  async choose(tv: AddFoundTv): Promise<void> {
    if (this.busy) return;
    this.tv.set(tv);
    if (this.asksSwap(tv) && !this.blocked()) this.step.set('swap');
    else await this.accept();
  }

  /** Only a PC of the account itself changes TV, and one switched to here was already asked about. */
  private asksSwap(tv: AddFoundTv): boolean {
    const pc = this.pc();
    if (!pc || pc.shared || this.byPhone() || tv.controlled || this.switched.has(tv.id)) {
      return false;
    }
    return this.controls || this.creations.has(pc.slug) || this.tvOf(pc) !== undefined;
  }

  /** Cria a TV (uma vez por PC) e pede o aceite: a Samsung mostra "Permitir"; a Android TV, um código. */
  async accept(): Promise<void> {
    const pc = this.pc();
    const tv = this.tv();
    if (!pc || !this.pcChoosable(pc) || !tv || this.busy) return;
    const run = ++this.run;
    this.phase.set('creating');
    this.step.set('accept');
    if (this.blocked()) {
      this.fail('permission');
      return;
    }
    if (this.byPhone()) {
      if (ADD_KIND_ACCEPT[tv.kind] === 'code') await this.pairOnPhone(false);
      else await this.acceptOnTv(run, tv);
      return;
    }
    if (!tv.controlled && !(await this.switchTo(run, pc, tv))) return;
    const fresh = this.switched.has(tv.id);
    const known = this.tvOf(pc);
    // Uma TV criada aqui ainda espera o aceite, mesmo que a lista já a mostre.
    if (known && !this.creations.has(pc.slug)) {
      this.created = { slug: pc.slug, id: known };
      if (!fresh) {
        await this.reconnect(run, known, tv.kind);
        return;
      }
    } else {
      try {
        const made = await this.send(run, () => this.createOnce(pc, ownName(tv)));
        if (run !== this.run) return;
        this.created = { slug: pc.slug, id: made.id };
      } catch (error) {
        if (run !== this.run) return;
        this.fail(createFailureOf(error));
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
    else if (how === 'code') await this.pair(false);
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
    let outcome: SwitchOutcome | 'timeout';
    try {
      outcome = await this.send(run, () =>
        switchPcTv(this.api, pc.slug, tv.id, this, () => run === this.run),
      );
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
    this.controls = true;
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
    let forgot: boolean | null;
    try {
      forgot = await this.send(run, () => this.forgot(id, kind));
    } catch (error) {
      if (run === this.run) this.fail(error instanceof StepTimeout ? 'timeout' : 'failed');
      return;
    }
    if (run !== this.run) return;
    if (forgot === null) this.fail('failed');
    else if (forgot) await this.askTv(kind);
    else this.step.set('done');
  }

  /** The TV needs the person again; `null` when the API does not list it. A Roku has nothing to forget. */
  private async forgot(id: string, kind: AddTvKind): Promise<boolean | null> {
    if (kind === 'roku') return false;
    return this.within(kind === 'samsung' ? this.api.permissionNeeded(id) : this.api.notPaired(id));
  }

  /** O celular pede e espera o aceite na tela da TV (ou nem isso, numa TV que não pergunta nada). */
  private async acceptOnTv(run: number, tv: AddFoundTv): Promise<void> {
    this.phase.set('asking');
    try {
      const method = await this.send(run, () => this.within(this.pairing.start(tv.id)));
      if (run !== this.run) return;
      if (method === 'code') {
        this.waitForCode();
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
    this.release();
    this.release = this.account.hold(tv.id);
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
    // Among the TVs without a PC of the account itself, the server knows which one it is.
    const told = (await this.phones.accountHash(tv.id)) !== null;
    const choices = (this.store.tvs() ?? []).filter(
      (item) =>
        !isDeviceTv(item.id) &&
        !(told && item.appOnly && item.isOwner) &&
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
    } else this.waitForCode();
  }

  /** A TV mostra o código: a pessoa tem o tempo dele para digitar. */
  private waitForCode(): void {
    this.phase.set('code');
    const run = this.run;
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => {
      if (run !== this.run) return;
      this.run++;
      this.dropLease();
      this.dropPair();
      this.code.set('');
      this.fail('code');
    }, this.codeMs);
  }

  /** Guarda o código digitado já limpo e devolve o texto que o campo deve mostrar. */
  typeCode(raw: string): string {
    const clean = cleanPairCode(raw);
    this.code.set(clean);
    return clean;
  }

  /** Volta às TVs achadas, da pergunta ou do aceite. */
  back(): void {
    this.run++;
    this.busy = false;
    this.stopTimer();
    this.dropLease();
    this.dropPair();
    this.code.set('');
    const pc = this.pc();
    // Um PC recusado não segue escolhido: a volta procura por outro.
    if (pc && this.pcChoosable(pc)) this.step.set('found');
    else this.restart();
  }

  /**
   * "Concluir": a lista é relida, a TV nova passa a ser a do controle e o apelido (se houver) fica nela. `false`: há um
   * apelido digitado e ele não foi guardado, porque a lista não trouxe a TV nova.
   */
  async finish(): Promise<boolean> {
    const account = this.session.accountId();
    const paired = this.accepted;
    const chosen = paired ? await this.linkOnPhone(paired) : this.created?.id;
    if (!chosen) return true;
    this.release();
    await this.within(this.store.refreshTvs()).catch((error: unknown) => {
      if (!this.nickname().trim()) throw error;
    });
    // The account changed meanwhile: neither the choice nor the nickname belongs to the new one.
    if (account !== this.session.accountId()) return true;
    // A TV do celular pode ter entrado na conta com esta mesma lista.
    const id = (paired && this.phones.linkedTo(paired.id)) ?? chosen;
    this.store.selectTv(id);
    const name = this.nickname().trim();
    if (this.store.selectedTv()?.id !== id) return !name;
    if (name) this.prefs.set({ name });
    return true;
  }

  readonly failureText = computed(() => addFailureText(this.failure()));

  private createOnce({ slug, shared }: AddPc, name: string): Promise<{ id: string }> {
    let request = this.creations.get(slug);
    if (!request) {
      request = this.api.create(slug, name);
      this.creations.set(slug, request);
      // Runs even when the step that asked was left: a refusal that answers late still counts.
      request.catch((error: unknown) => {
        this.creations.delete(slug);
        if (createFailureOf(error) === 'taken' && (shared || !this.taken().has(slug))) {
          this.refuse(slug);
        }
      });
    }
    return request;
  }

  /**
   * Marks a PC the API refused. Off the accept step, which shows the failure itself, it also stops being chosen and the
   * search goes on with another way.
   */
  private refuse(slug: string): void {
    this.refused.update((slugs) => new Set([...slugs, slug]));
    const step = this.step();
    if (step !== 'accept' && step !== 'done' && this.pc()?.slug === slug) this.restart();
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

  /** O pedido com o prazo de cada passo (`waitMs`): sem resposta a tempo ele falha com `StepTimeout`. */
  private within<T>(request: Promise<T>): Promise<T> {
    return withDeadline(request, this.waitMs);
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
    clearTimeout(this.codeTimer);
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
