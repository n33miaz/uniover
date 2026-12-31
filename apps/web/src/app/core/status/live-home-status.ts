import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Subscription, finalize } from 'rxjs';
import type { TvWatchdogV1Body } from '../api/generated/agent';
import type { components } from '../api/generated/schema';
import { FOLLOWS_JOINED } from '../api/tv-join';
import { problemOf } from '../auth/api-problem';
import { APP_CONFIG } from '../config/app-config';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { ResumeGrace } from '../connectivity/resume-grace';
import { canUseModule } from '../auth/guest-home';
import { PcAvailability } from '../modules/pc-availability';
import { SessionState } from '../session/session-state';
import { StreamEvent, StreamService } from '../sse/stream.service';
import { ClockService } from '../time/clock.service';
import { type DeviceReach, type TvAnswer, pcAnswers, reachOf, tvAnswers } from './device-reach';
import { CachedAgent, HomeAgentCache } from './home-agent-cache';
import { HomeStatus, HomeStatusPort, WatcherState } from './home-status.port';
import { PhoneTvReach } from './phone-tv-reach';
import { DropWatch, GrowingRetry } from './quiet-drop';

export interface HomeStatusConfig {
  /** Intervalo entre leituras do estado enquanto a Início está à vista e a aba visível. */
  readonly pollMs: number;
  /**
   * Quanto tempo o que o vigia contou continua valendo. Ele só fala quando algo acontece (com tudo certo fica em
   * silêncio) e só se escuta com a Início aberta: passado este prazo, o aviso pode já ter sido resolvido sem que
   * ninguém estivesse ouvindo, e o selo volta a "sem dados" em vez de afirmar o que não se sabe.
   */
  readonly watchdogTtlMs: number;
}

export const HOME_STATUS_CONFIG = new InjectionToken<HomeStatusConfig>('HOME_STATUS_CONFIG', {
  providedIn: 'root',
  factory: () => ({ pollMs: 30_000, watchdogTtlMs: 30 * 60_000 }),
});

/** Every TV the account sees, each with its own state. */
const TVS_PATH = `${APP_CONFIG.apiBase}/v1/tv/tvs`;
/** Fluxo de eventos da TV; o cookie de bilhete do `StreamService` é a credencial, nunca um token na URL. */
const EVENTS_PATH = `${APP_CONFIG.apiBase}/v1/tv/events`;
const STATE_EVENT = 'tv.state';
const WATCHDOG_EVENT = 'tv.watchdog';
/** The stream was cut: usually the server being replaced. */
const CUT_EVENT = 'error';
/** A read without an answer for this long is dropped, so the next one can go. */
const READ_LIMIT_MS = 120_000;
const SLOW_RESPONSE_MS = 400;
/** A espera mostrada nunca passa disto: sem resposta até aqui, o brilho para e a tela segue com o que há (sem laço). */
const MAX_LOADING_MS = 8_000;

type TvStateDto = components['schemas']['TvState'];

/** O que o vigia contou por último e quando a Início soube. */
interface Verdict {
  readonly state: Exclude<WatcherState, 'unknown'>;
  readonly receivedAt: number;
}

const NOT_KNOWN: DeviceReach = { agent: 'unknown', agentLinked: null };

/** What an event of the default TV says about its connection; `null` when it does not say. */
function connectionOf(body: unknown): string | null {
  const { agentOnline, agentLinked, link } = (body ?? {}) as Partial<TvStateDto>;
  if (typeof agentOnline !== 'boolean') return null;
  return JSON.stringify([agentOnline, agentLinked !== false, link?.state ?? null]);
}

/**
 * Leitura do evento do vigia. Só decide quando há evidência: erro ou reparo que falhou é aviso; reparo ou
 * recuperação concluídos é "em ordem". Os demais (porta fechada, reparo começando, ADB fora) são passos de uma
 * história que ainda termina em um dos dois, então não mudam a conclusão anterior.
 */
function verdictOf(body: unknown): Verdict['state'] | null {
  if (!body || typeof body !== 'object') return null;
  const { kind, severity } = body as Partial<Pick<TvWatchdogV1Body, 'kind' | 'severity'>>;
  if (severity === 'error' || kind === 'repair_failed') return 'alert';
  if (kind === 'repaired' || kind === 'recovered') return 'ok';
  return null;
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/**
 * Estado real da casa para a Início: se algum PC ou TV que a conta pode usar responde. As TVs vêm da lista delas, os PCs do
 * `PcAvailability`, e as TVs que este celular alcança sozinho, do app. O fluxo diz quando reler a lista antes da hora e traz
 * o vigia, `tv.watchdog`, que não aparece por outra porta.
 *
 * Nada roda em segundo plano: a Início chama `watch()` ao aparecer e solta ao sair. Enquanto houver quem acompanhe,
 * a aba estiver visível, houver rede e a sessão for a do dono ou a de um convidado com a TV ou o PC (lista de
 * permissões conhecida), lê o estado na hora, de novo a cada `pollMs` e mantém o fluxo aberto; qualquer condição que
 * falte cancela a leitura em voo, o intervalo e o fluxo. O Render dorme sem tráfego, então uma conexão aberta fora da
 * tela seria a única coisa a mantê-lo acordado.
 *
 * O servidor só lista o que a conta pode usar. Ao trocar de conta, tudo o que se sabia (estado, vínculo, lembrança) é
 * descartado antes da primeira leitura da nova.
 */
@Injectable({ providedIn: 'root' })
export class LiveHomeStatus extends HomeStatusPort {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionState);
  private readonly connectivity = inject(ConnectivityService);
  private readonly resumeGrace = inject(ResumeGrace);
  private readonly stream = inject(StreamService);
  private readonly clock = inject(ClockService);
  private readonly config = inject(HOME_STATUS_CONFIG);
  private readonly doc = inject(DOCUMENT);
  private readonly pcs = inject(PcAvailability);
  private readonly phone = inject(PhoneTvReach);
  private readonly agentCache = new HomeAgentCache(this.doc);
  /** A conta a quem pertence o que está em memória; `undefined` até a primeira adoção. */
  private account: string | null | undefined = undefined;
  /** O que se lembrava do agente desta conta ao adotá-la: com ele a Início não mostra espera. */
  private cachedAgent: CachedAgent | null = null;

  private readonly drop = new DropWatch();
  /** Asks again sooner than the poll while a drop lasts. */
  private readonly rereads = new GrowingRetry(() => this.reread?.());
  private reread: (() => void) | null = null;

  private readonly watchers = signal(0);
  private readonly visible = signal(this.doc.visibilityState !== 'hidden');
  /** What the home shows: the last readings that count, or what was remembered of the account before them. */
  private readonly shown = signal<DeviceReach>(NOT_KNOWN);
  private readonly tvList = signal<readonly TvAnswer[] | null>(null);
  /** PC states of reads up to this one are from before the service went down. */
  private readonly oldPcReads = signal(0);
  /** A read of the PCs ended for this account, with an answer or not. */
  private pcsTried = false;
  private pcRead: { account?: string | null; at: number } | null = null;
  /** The home has just opened: it reads the PCs itself, for their card. */
  private opening = false;
  /** The last connection the stream told of the default TV. */
  private connection: string | null = null;
  readonly loading = signal(false);
  private readonly serviceDown = signal(false);
  private readonly verdict = signal<Verdict | null>(null);

  /** What the account may use is known: before that nothing is asked and nothing is said. */
  private readonly identified = computed(() => {
    if (!this.session.isAuthenticated()) return false;
    const role = this.session.role();
    return role === 'owner' || (role === 'guest' && this.session.knownPermissions() !== null);
  });
  private readonly usesTvs = computed(() => this.mayUse('tv'));
  private readonly usesPcs = computed(() => this.mayUse('pc'));

  private readonly inView = computed(() => this.watchers() > 0 && this.visible());
  private readonly active = computed(
    () => this.inView() && this.connectivity.online() && (this.usesTvs() || this.usesPcs()),
  );

  /** The readings of now, before the patience with a short drop. */
  private readonly readings = computed(() => {
    const known = this.identified();
    const down = this.serviceDown();
    const status = this.pcs.lastRead() > this.oldPcReads() ? this.pcs.status() : null;
    return {
      pcs: !known || (down && this.usesPcs()) ? null : this.usesPcs() ? pcAnswers(status) : [],
      tvs: !known || (down && this.usesTvs()) ? null : this.usesTvs() ? this.tvList() : [],
      phone: this.usesTvs() ? this.phone.tvs() : [],
    };
  });

  /** O vigia roda dentro do agente: sem agente ligado não há o que dizer, e a evidência velha deixa de valer. */
  private readonly watcher = computed<WatcherState>(() => {
    const verdict = this.verdict();
    if (!verdict || this.shown().agent !== 'online') return 'unknown';
    // Ler o relógio (que avança a cada 30 s) faz o prazo vencer sozinho, sem um temporizador próprio.
    const age = this.clock.now().getTime() - verdict.receivedAt;
    return age <= this.config.watchdogTtlMs ? verdict.state : 'unknown';
  });

  /**
   * Antes de haver um token, a última conta do aparelho já pode dizer que não tem agente: a Início não promete um. Ligado ou
   * desligado não se antecipa aqui, porque sem resposta do servidor ninguém sabe.
   */
  private readonly knownUnlinked = computed(
    () =>
      this.session.sessionAccountId() === null &&
      this.agentCache.read(this.session.accountId()) === 'none',
  );

  readonly status = computed<HomeStatus>(() => ({
    userName: this.session.displayName(),
    watcher: this.watcher(),
    serviceDown: this.serviceDown(),
    ...this.shown(),
    ...(this.knownUnlinked() ? { agentLinked: false } : {}),
  }));

  constructor() {
    super();

    const onVisibility = () => this.visible.set(this.doc.visibilityState !== 'hidden');
    this.doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() =>
      this.doc.removeEventListener('visibilitychange', onVisibility),
    );

    // O que se lembra da conta atual já é o ponto de partida na criação: a Início pinta sem esperar a rede.
    this.adopt(this.session.sessionAccountId());
    this.agentCache.dropLegacy();

    // Cada vez que as condições mudam, o que estava em andamento é cancelado e, se ainda valem, recomeça. A conta vem
    // primeiro: ao trocar de conta (mesmo sem passar por "sair") o estado da anterior é descartado antes da nova leitura.
    effect((onCleanup) => {
      const account = this.session.sessionAccountId();
      untracked(() => this.adopt(account));
      if (!this.active()) return;
      const tvs = this.usesTvs();
      const pcs = this.usesPcs();
      onCleanup(untracked(() => this.run(tvs, pcs)));
    });

    // The app tells its TVs with or without the server.
    effect(() => {
      this.session.sessionAccountId();
      if (this.inView() && this.usesTvs()) untracked(() => void this.phone.read());
    });

    effect(() => {
      this.readings();
      untracked(() => this.settle());
    });

    // Without the TVs nothing here fails when the service does not answer: the connection of the app tells it.
    effect(() => {
      if (!this.active() || this.usesTvs()) return;
      if (this.connectivity.serverState() === 'waking') untracked(() => this.unanswered());
    });

    // Sessão encerrada (sair da conta, refresh recusado): esquece o que sabia da casa.
    effect(() => {
      if (this.session.status() === 'anonymous') untracked(() => this.forget());
    });
  }

  watch(): () => void {
    this.visible.set(this.doc.visibilityState !== 'hidden');
    this.opening = this.watchers() === 0;
    this.watchers.update((count) => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.watchers.update((count) => Math.max(0, count - 1));
    };
  }

  private mayUse(id: 'tv' | 'pc'): boolean {
    const { session } = this;
    return this.identified() && canUseModule(session.role(), session.knownPermissions(), id);
  }

  /** Começa a consultar e a ouvir; devolve o que cancela tudo (a leitura em voo, o intervalo e o fluxo). */
  private run(tvs: boolean, pcs: boolean): () => void {
    const work = new Subscription();
    let read: { readonly request: Subscription; readonly at: number } | null = null;
    let answered = !tvs;
    let giveUp: number | undefined;
    const slowResponse = window.setTimeout(() => {
      // Sem estado lembrado, sem estado em mãos e sem saber que a conta não tem agente: só então vale mostrar a espera.
      if (answered || this.cachedAgent !== null) return;
      if (this.shown().agent !== 'unknown' || this.shown().agentLinked === false) return;
      this.loading.set(true);
      giveUp = window.setTimeout(() => this.loading.set(false), MAX_LOADING_MS - SLOW_RESPONSE_MS);
    }, SLOW_RESPONSE_MS);
    const stopWaiting = () => {
      window.clearTimeout(slowResponse);
      window.clearTimeout(giveUp);
      this.loading.set(false);
    };
    const settleInitial = () => {
      answered = true;
      stopWaiting();
    };

    const readTvs = () => {
      // A leitura anterior ainda não voltou (servidor acordando): não empilha outra por cima, e nem espera por ela para sempre.
      if (read !== null) {
        if (Date.now() - read.at < READ_LIMIT_MS) return;
        read.request.unsubscribe();
      }
      const request = new Subscription();
      const mine = { request, at: Date.now() };
      read = mine;
      work.add(request);
      request.add(
        this.http
          .get<unknown>(TVS_PATH, { params: FOLLOWS_JOINED })
          .pipe(
            finalize(() => {
              if (read === mine) read = null;
              work.remove(request);
            }),
          )
          .subscribe({
            next: (body) => {
              this.onTvs(body);
              settleInitial();
            },
            error: (error: unknown) => {
              this.onFailure(error);
              settleInitial();
            },
          }),
      );
    };

    const refresh = () => {
      if (tvs) readTvs();
      if (pcs) void this.readPcs(tvs);
    };
    this.connection = null;
    this.reread = refresh;
    if (tvs) readTvs();
    if (pcs && !this.opening) void this.readPcs(tvs);
    this.opening = false;
    const timer = setInterval(refresh, this.config.pollMs);
    work.add(() => clearInterval(timer));
    const events = [STATE_EVENT, WATCHDOG_EVENT, CUT_EVENT];
    if (tvs) work.add(this.stream.open(EVENTS_PATH, events).subscribe((e) => this.onEvent(e)));
    return () => {
      stopWaiting();
      this.reread = null;
      this.rereads.stop();
      work.unsubscribe();
    };
  }

  private onTvs(body: unknown): void {
    this.tvList.update((known) => tvAnswers(body) ?? known);
    this.answered();
  }

  /** The PCs are read with the TVs; an account without TVs learns from them that the service is back. */
  private async readPcs(tvs: boolean): Promise<void> {
    const account = this.account;
    const last = this.pcRead;
    if (last && last.account === account && Date.now() - last.at < READ_LIMIT_MS) return;
    const mine = { account, at: Date.now() };
    this.pcRead = mine;
    const answered = await this.pcs.refresh();
    if (this.pcRead !== mine) return;
    this.pcRead = null;
    if (this.account !== account) return;
    this.pcsTried = true;
    if (!tvs && answered) this.answered();
    else if (!tvs && this.connectivity.serverState() === 'waking') this.unanswered();
    else this.settle();
  }

  /** The API answered, whatever it said. */
  private answered(): void {
    this.serviceDown.set(false);
    this.drop.back();
    if (!this.settle()) return;
    this.drop.settled();
    this.rereads.stop();
  }

  /**
   * A server that has just started says that the PC is off until it reaches it: right after a drop, a PC that was connected
   * stays so and the state is asked again soon. Then it returns `false`.
   */
  private settle(): boolean {
    const readings = untracked(this.readings);
    const next = reachOf(readings);
    const before = untracked(this.shown);
    // Half of an answer does not replace what was known, and an account with nothing linked waits for no service.
    const half = readings.tvs === null || (readings.pcs === null && !this.pcsTried);
    const keeps = untracked(this.serviceDown) ? before.agentLinked === false : half;
    if (next.agent !== 'online' && keeps) return true;
    if (next.agent === 'offline' && before.agent === 'online' && this.drop.returning) {
      this.rereads.plan();
      return false;
    }
    this.shown.set(next);
    this.agentCache.write(this.account, next.agentLinked === false ? 'none' : next.agent);
    return true;
  }

  /** No answer from the service: what was known goes on through a short drop, and then nothing can be said. */
  private unanswered(): void {
    this.drop.trouble();
    this.rereads.plan();
    if (untracked(this.shown).agent !== 'unknown' && this.drop.silent) return;
    this.tvList.set(null);
    this.oldPcReads.set(this.pcs.readsStarted());
    this.serviceDown.set(true);
    this.settle();
  }

  /**
   * Só vira "serviço fora do ar" quando a API não respondeu: sem resposta com a rede do aparelho de pé, ou o 502/503/504
   * do proxy do servidor dormindo ou caído. Sem internet no aparelho, o erro não diz nada sobre a API e fica de fora. Qualquer
   * outra resposta (401, 404, 429...) prova que a API está de pé: não há queda. Com 403 ou 404 a conta não enxerga TV nenhuma
   * (só um PC mantém o ponto); com 401 o estado lembrado é descartado; nos demais, o último estado continua valendo.
   */
  private onFailure(error: unknown): void {
    const problem = problemOf(error);
    if (!problem) return;
    // Logo ao voltar ao app a leitura pode sair numa conexão já derrubada: o que se sabia da casa segue valendo, e a próxima
    // leitura (ou o fluxo) confirma. Nada de "serviço fora" por uma falha da volta.
    if (problem.isNetwork && this.resumeGrace.active()) return;
    const unanswered = problem.isNetwork
      ? this.connectivity.online()
      : problem.status >= 502 && problem.status <= 504;
    if (unanswered) {
      this.unanswered();
    } else if (!problem.isNetwork) {
      this.serviceDown.set(false);
      // A API respondeu que esta conta não tem (ou deixou de ter) a TV: o que se lembrava do agente já não vale, e
      // continuar a mostrá-lo afirmaria algo sobre uma TV que a conta não enxerga.
      if (problem.status === 403 || problem.status === 404) {
        this.tvList.set([]);
        this.settle();
      } else if (problem.status === 401) {
        this.tvList.set(null);
        this.shown.set(NOT_KNOWN);
        this.cachedAgent = null;
        this.agentCache.forget(this.account);
      }
    }
  }

  private onEvent(event: StreamEvent): void {
    if (event.type === CUT_EVENT) {
      this.drop.trouble();
      return;
    }
    // Um evento chegando prova que a API está de pé.
    const wasDown = this.serviceDown();
    this.serviceDown.set(false);
    this.drop.back();
    const body = parseJson(event.data);
    switch (event.type) {
      case STATE_EVENT: {
        const connection = connectionOf(body);
        if (connection === null) return;
        const changed = this.connection !== null && this.connection !== connection;
        this.connection = connection;
        // The event does not name its TV: the list says the state of each one.
        if (changed || wasDown) this.reread?.();
        return;
      }
      case WATCHDOG_EVENT: {
        const state = verdictOf(body);
        if (state) this.verdict.set({ state, receivedAt: Date.now() });
        return;
      }
    }
  }

  /** Passa para a conta dada: o que era da anterior não vale para esta, e a lembrança desta (se houver) vira o ponto de partida. */
  private adopt(account: string | null): void {
    if (this.account === account) return;
    this.account = account;
    this.cachedAgent = this.agentCache.read(account);
    this.tvList.set(null);
    this.pcsTried = false;
    // Red is only for a reading that ended: a remembered "off" waits for it.
    this.shown.set({
      agent: this.cachedAgent === 'online' ? 'online' : 'unknown',
      agentLinked: this.cachedAgent === 'none' ? false : null,
    });
    this.serviceDown.set(false);
    this.verdict.set(null);
    this.loading.set(false);
  }

  private forget(): void {
    this.account = null;
    this.cachedAgent = null;
    this.tvList.set(null);
    this.pcsTried = false;
    this.shown.set(NOT_KNOWN);
    this.serviceDown.set(false);
    this.verdict.set(null);
    this.loading.set(false);
  }
}
