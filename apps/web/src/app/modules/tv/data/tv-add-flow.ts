import { Injectable, Injector, OnDestroy, computed, inject, signal } from '@angular/core';
import { readNativeShell } from '../../../core/native/native-shell';
import { isAndroid } from '../../../core/pwa/install-env';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvAccess } from './tv-access';
import { PhonePairing } from './transport/phone-pairing';
import { PhoneTvAccount } from './transport/phone-tv-account';
import { PhoneTvs, familyKind, phoneTvId } from './transport/phone-tvs';
import { TV_LINK_QUESTION } from './transport/tv-link-question';
import type { UniOverTvRef } from '../../../core/native/native-plugins';
import { AddFoundTv, AddPc, AddTvKind, PHONE_PC, TvAddApi } from './tv-add-api';
import {
  AddFailure,
  addFailureText,
  createFailureOf,
  isTvOff,
  phoneAnswerFailure,
} from './tv-add-failure';
import { TvAddAccepted } from './tv-add-flow-accepted';
import { wayByPhone } from './tv-add-flow-by-phone';
import { finishWithCode } from './tv-add-flow-code';
import { TvAddConnected } from './tv-add-flow-connected';
import { TvAddCreations } from './tv-add-flow-creations';
import { StepTimeout, SwitchOutcome, switchPcTv, withDeadline } from './tv-add-flow-switch';
import { TvAddLease } from './tv-add-lease';
import { PcClaims, PcState, bestPc, pcChoosable, pcState } from './tv-add-pc-choice';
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
  private readonly store = inject(TvStore);
  private readonly prefs = inject(TvPrefs);
  private readonly access = inject(TvAccess);
  private readonly session = inject(SessionState);
  private readonly phones = inject(PhoneTvs);
  private readonly pairing = inject(PhonePairing);
  private readonly env = inject(INSTALL_ENV);
  private readonly injector = inject(Injector);

  /** Whose pairings a late answer of the TV must not touch, even after a change of account. */
  private readonly account = this.session.accountId();

  /** An Android device: the app is what connects a TV on it, with no PC. */
  readonly android = isAndroid(this.env);
  /** The page is already inside the app. */
  readonly inApp = readNativeShell(this.env.userAgent) !== null;

  /** The TV the flow was opened for, to choose it again: the search starts by its PC. */
  forTv: string | undefined;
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
  /** The last code did not match, and the TV still shows the right one. */
  readonly mistyped = signal(false);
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
  /** A TV que aceitou este celular (`TvAddAccepted`). */
  private readonly accepted = new TvAddAccepted(
    this.phones,
    inject(PhoneTvAccount),
    inject(TV_LINK_QUESTION),
    this.store.tvs,
  );
  readonly codeOk = computed(() => isPairCode(this.code()));
  private readonly taken = computed(
    () => new Set((this.store.tvs() ?? []).map((tv) => tv.agentSlug)),
  );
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
  /** The TV each PC creates, once, and the PCs the API refused (`TvAddCreations`). */
  private readonly creations = new TvAddCreations(
    this.api,
    () => this.taken(),
    (slug) => this.leaveRefused(slug),
  );
  /**
   * As TVs para as quais o PC trocou, ou pode ter trocado sem confirmar a tempo, neste passo a passo: elas sempre pedem o
   * aceite, mesmo num PC que já tinha TV.
   */
  private readonly switched = new Set<string>();
  /** Which TVs are already connected (`TvAddConnected`). */
  private readonly connected = new TvAddConnected(
    this.api,
    this.store,
    this.phones,
    this,
    (slug, tvId) => this.creations.has(slug) || this.switched.has(tvId),
  );
  /** Cada pedido leva o número da vez; voltar ou sair invalida o que ainda estava a caminho. */
  private run = 0;
  /** The turn of the search this phone still makes: its TVs are already on the screen, and one may be chosen. */
  private phoneRun = -1;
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
  private codeEnds = 0;
  private codeTimer: ReturnType<typeof setTimeout> | undefined;
  /** O aval do celular (`TvAddLease`). */
  private readonly lease = new TvAddLease(inject(TvPromptLease), inject(WAIT_FOR_PAINT), () =>
    this.lose(),
  );

  ngOnDestroy(): void {
    this.run++;
    this.pcsRun++;
    this.stopTimer();
    this.lease.drop();
    this.dropPair();
    this.code.set('');
    this.accepted.release();
    // Left before "Concluir": the TV already paired enters the account with the next list, asked for now.
    if (this.accepted.tv && this.phones.find(phoneTvId(this.accepted.tv.id)))
      void this.store.refreshTvs();
  }

  pcState(pc: AddPc): PcState {
    return pcState(pc, this.pcClaims());
  }

  pcChoosable(pc: AddPc): boolean {
    return pcChoosable(pc, this.creations.refused());
  }

  /** The list was read and nothing in it can connect a TV now: the screen says what works on this device. */
  readonly noWay = computed(() => {
    const list = this.pcs();
    return list !== null && !list.some((pc) => this.pcChoosable(pc));
  });

  /** The best way besides the one in use, to offer when that one fails. */
  readonly otherWay = computed(() => this.bestWay(this.pc()));

  private bestWay(except: AddPc | null = null): AddPc | null {
    return bestPc(this.pcs() ?? [], this.pcClaims(), except);
  }

  private pcClaims(): PcClaims {
    return { taken: this.taken(), refused: this.creations.refused(), created: this.created?.slug };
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
      const own = this.forTv === undefined ? null : await this.pcOfTv(list, this.forTv);
      if (read !== this.pcsRun) return;
      this.pcs.set(list);
      this.pc.set(own ?? this.bestWay());
    } catch {
      if (read === this.pcsRun) this.pcsFailed.set(true);
    }
  }

  /** The PC of that TV, while it can be chosen. */
  private async pcOfTv(list: readonly AddPc[], tvId: string): Promise<AddPc | null> {
    if (this.store.tvs() === null) {
      await this.within(this.store.refreshTvs()).catch(() => undefined);
    }
    const slug = this.store.tvs()?.find((tv) => tv.id === tvId)?.agentSlug;
    const own = list.find((pc) => pc.tvId === tvId || pc.slug === slug);
    return own && this.pcChoosable(own) ? own : null;
  }

  /** Procura por este caminho: a procura que estava no meio é largada. */
  async use(pc: AddPc): Promise<void> {
    // The app makes one search at a time, and this one still goes on.
    if (!this.pcChoosable(pc) || (this.searching && pc.slug === PHONE_PC)) return;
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
    this.found.set([]);
    this.allConnected.set(false);
    this.step.set('scan');
    const result: { status: AddScanOutcome; items: AddFoundTv[]; left: AddFoundTv[] } =
      await this.send(run, async () => {
        const seen = await this.within(this.search(run, pc));
        return { ...seen, left: await this.connected.without(pc, seen.items) };
      }).catch((error: unknown) => ({
        status: error instanceof StepTimeout ? 'timeout' : 'failed',
        items: [],
        left: [],
      }));
    if (run !== this.run) return;
    this.phoneRun = -1;
    const { status, items, left } = result;
    // A search that fails after it showed some TVs takes none of them away.
    if (status !== 'ok' && this.found().length > 0) return;
    this.scanStatus.set(status);
    this.found.set(left);
    this.allConnected.set(items.length > 0 && left.length === 0);
    this.controls = items.some((tv) => tv.controlled);
    if (status === 'ok') this.step.set('found');
  }

  private get searching(): boolean {
    return this.phoneRun === this.run;
  }

  /** A PC tells its TVs at the end; this phone, also each one as soon as it finds it. */
  private async search(run: number, { slug }: AddPc) {
    if (slug !== PHONE_PC) return this.api.scan(slug);
    this.phoneRun = run;
    const stop = this.pairing.follow((tv) => this.show(tv));
    try {
      return await this.api.scan(slug);
    } finally {
      stop();
    }
  }

  /** Puts a TV of the search still going at the end of the list, or its late name where it already is. */
  private show({ id, family, name = null }: UniOverTvRef): void {
    const kind = familyKind(family);
    if (!this.searching || !kind || this.connected.onPhone(id)) return;
    const tv = { id, kind, name, controlled: false };
    this.found.update((list) =>
      list.some((item) => item.id === id)
        ? list.map((item) => (item.id === id ? tv : item))
        : [...list, tv],
    );
    this.step.set('found');
  }

  /** A pessoa tocou numa TV: conecta, ou pergunta antes se o PC pode deixar a TV que controla agora. */
  async choose(tv: AddFoundTv): Promise<void> {
    if (this.searching) {
      // The app ends the search when the pairing starts.
      this.run++;
      this.busy = false;
    }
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
    return this.controls || this.creations.has(pc.slug) || this.connected.tvOf(pc) !== undefined;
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
    const known = this.connected.tvOf(pc);
    // Uma TV criada aqui ainda espera o aceite, mesmo que a lista já a mostre.
    if (known && !this.creations.has(pc.slug)) {
      this.created = { slug: pc.slug, id: known };
      if (!fresh) {
        await this.reconnect(run, known, tv.kind);
        return;
      }
    } else {
      try {
        const made = await this.send(run, () => this.creations.once(pc, ownName(tv)));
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
      await this.failOnPc(run, outcome === 'not_found' ? 'gone' : outcome);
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
      forgot = await this.send(run, () => this.connected.forgot(id, kind));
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
        this.waitForCode();
        return;
      }
      // O app conta o aceite: a pessoa não precisa confirmar nada.
      this.tracked.set(true);
      this.phase.set('waiting');
      this.startTimer();
      const answer = await this.pairing.answer(tv.id, this.allowSeconds * 1000);
      if (run !== this.run) return;
      this.stopTimer();
      const why = phoneAnswerFailure(answer.error);
      if (answer.tv) await this.keepOnPhone(answer.tv);
      else if (why) this.fail(why);
      else this.expire();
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
    let gaveUp = false;
    try {
      const finishing = finishWithCode(this.phones.plugin(), tv.id, code);
      // An answer after the person left, even past the deadline, leaves no pairing behind.
      void finishing.then(
        (late) => late && (gaveUp || run !== this.run) && this.discard(late),
        () => undefined,
      );
      const accepted = await this.send(run, () => this.within(finishing));
      if (run !== this.run) return;
      if (accepted) await this.keepOnPhone(accepted);
      else this.waitForCode(true);
    } catch (error) {
      gaveUp = error instanceof StepTimeout;
      if (run === this.run) this.failPhone(tv, error);
    } finally {
      if (run === this.run) this.code.set('');
    }
  }

  private async keepOnPhone(tv: UniOverTvRef): Promise<void> {
    await this.accepted.keep(tv);
    this.step.set('done');
  }

  private failPhone(tv: AddFoundTv, error: unknown): void {
    if (error instanceof StepTimeout) {
      this.abandon(tv.id);
      this.fail('timeout');
      return;
    }
    const why = isTvOff(error) ? 'standby' : pairFailureOf(error);
    this.fail(why === 'forbidden' ? 'failed' : why);
  }

  /** The PC did not reach the TV: this phone asks it, when it does. The person chooses nothing. */
  private async failOnPc(run: number, why: AddFailure): Promise<void> {
    const wanted = this.tv();
    this.phase.set('creating');
    const way =
      wanted &&
      (await this.send(run, () =>
        this.within(wayByPhone(this.api, this.pcs() ?? [], wanted, why)),
      ).catch(() => null));
    if (run !== this.run) return;
    if (!way) {
      this.fail(why);
      return;
    }
    this.tell(why);
    this.pc.set(way.pc);
    this.tv.set(way.tv);
    await this.accept();
  }

  /** Gives up the pairing of a TV: one that accepts anyway is forgotten. */
  private abandon(foundId: string): void {
    this.pairing.cancel(foundId, (tv) => this.discard(tv));
  }

  private discard(tv: UniOverTvRef): void {
    this.phones.discard(tv.id, this.account);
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
      const lease = await this.lease.open(id, this.waitMs, () => run === this.run);
      return lease ? this.within(this.permission.ask(id)) : ('failed' as const);
    }).catch((error: unknown) =>
      error instanceof StepTimeout ? ('timeout' as const) : ('failed' as const),
    );
    if (run !== this.run) return;
    if (outcome !== 'asked' && outcome !== 'busy') {
      this.lease.drop();
      await this.failOnPc(
        run,
        outcome === 'unreachable' ||
          outcome === 'standby' ||
          outcome === 'unsupported' ||
          outcome === 'timeout'
          ? outcome
          : 'failed',
      );
      return;
    }
    this.phase.set('waiting');
    this.startTimer();
    const lease = this.lease.held;
    const granted = await this.permission.waitForGrant(this.stillNeeded(id, run), {
      timeoutMs: this.allowSeconds * 1000,
      stop: () => lease?.lost() === true,
    });
    if (run !== this.run) return;
    this.stopTimer();
    this.lease.drop();
    if (granted) this.step.set('done');
    else if (this.tracked()) this.expire();
    else this.phase.set('confirm');
  }

  /** "Já apertei Permitir" quando a API não pode confirmar o aceite (`canConfirm`): passa ao fim e larga a espera. */
  confirmAllow(): void {
    if (!this.canConfirm()) return;
    this.run++;
    this.stopTimer();
    this.lease.drop();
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
        if (!withCode || !this.lease.held || this.lease.held.lost()) {
          const opened = await this.lease.open(id, this.waitMs, () => run === this.run);
          if (!opened) throw new LeaseLost();
        }
        return this.within(this.api.pair(id, code));
      });
    } catch (error) {
      if (run !== this.run) return;
      this.lease.drop();
      if (error instanceof LeaseLost) {
        this.fail('code');
        return;
      }
      if (error instanceof StepTimeout) {
        // O PC pode seguir esperando o código que nunca chegou: larga esse pareamento antes de pedir outro.
        if (!withCode) this.api.cancelPair(id).catch(() => undefined);
        if (withCode) this.fail('timeout');
        else await this.failOnPc(run, 'timeout');
        return;
      }
      const why = pairFailureOf(error);
      const failure = why === 'forbidden' ? 'failed' : why;
      // With the code typed the PC reached the TV before.
      if (withCode) this.fail(failure);
      else await this.failOnPc(run, failure);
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
      this.lease.drop();
      this.step.set('done');
    } else this.waitForCode();
  }

  /** A TV mostra o código: a pessoa tem o tempo dele para digitar. `again`: é o mesmo código, com o tempo que resta. */
  private waitForCode(again = false): void {
    this.phase.set('code');
    this.mistyped.set(again);
    if (!again) this.codeEnds = Date.now() + this.codeMs;
    const run = this.run;
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => {
      if (run !== this.run) return;
      this.run++;
      this.lease.drop();
      this.dropPair();
      this.code.set('');
      this.fail('code');
    }, this.codeEnds - Date.now());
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
    this.lease.drop();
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
    const paired = this.accepted.tv;
    const chosen = paired ? await this.accepted.link(paired, this.tv()?.kind) : this.created?.id;
    if (!chosen) return true;
    this.accepted.release();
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

  /** What the code screen says about a mistyped code. */
  readonly mistypedText = addFailureText('code').title;

  readonly failureText = computed(() => {
    const tv = this.tv();
    return addFailureText(this.failure(), tv ? this.tvName(tv) : undefined);
  });

  /**
   * A PC the API refused: off the accept step, which shows the failure itself, it stops being chosen and the search goes
   * on with another way.
   */
  private leaveRefused(slug: string): void {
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
    this.lease.drop();
    this.code.set('');
    if (ADD_KIND_ACCEPT[this.tv()?.kind ?? 'samsung'] === 'code') this.fail('code');
    else this.expire();
  }

  private expire(): void {
    this.tell('expired');
    this.phase.set('expired');
  }

  /** Only the code of the failure leaves the device: no TV, PC or account in it. */
  private tell(why: AddFailure | 'expired'): void {
    this.injector.get(ClientTelemetry).record({
      kind: 'command-failure',
      module: 'tv',
      code: `tv_accept_${why.replace('-', '_')}`,
    });
  }

  private fail(why: AddFailure): void {
    this.tell(why);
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
      // The TV may still accept: asked and not answered, waiting, or past the countdown. A full code may be on its way,
      // and a mistyped one leaves the TV waiting.
      const open =
        asked || ['asking', 'waiting', 'expired'].includes(this.phase()) || this.codeOk();
      if (this.step() === 'accept' && tv && open) {
        this.abandon(tv.id);
      }
      return;
    }
    if (this.step() === 'accept' && asked && this.created) {
      this.api.cancelPair(this.created.id).catch(() => undefined);
    }
  }
}
