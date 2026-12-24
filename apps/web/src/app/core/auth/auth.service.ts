import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  Injector,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { Router, UrlTree } from '@angular/router';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { DeviceData } from '../session/device-data';
import { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import {
  ApiProblem,
  isGuestPaused,
  isPermissionDenied,
  isStepUpRequired,
  networkProblem,
  problemOf,
} from './api-problem';
import { AuthApi, MeResponse, TokenResponse } from './auth-api';
import { DEVICE_KEYS, recoveryMessage } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { safeNextUrl } from './next-url';
import { isPublicScreen } from './public-screens';
import { underSessionLock } from './session-lock';
import { SignOutMark } from './sign-out-mark';
import type { StepUpService } from './step-up/step-up.service';

export interface AuthConfig {
  /**
   * Quanto o app espera a primeira renovação antes de abrir a casca em "sessão a confirmar". Curto de propósito:
   * um servidor dormindo pode segurar a resposta por minutos e a tela não pode esperar por isso. A renovação
   * continua em segundo plano e corrige o estado quando termina.
   */
  readonly initTimeoutMs: number;
  /** Espera antes de repetir o refresh que deu 409 (a outra aba acabou de girar o cookie). */
  readonly conflictRetryMs: number;
  /**
   * Espera até a repetição rápida quando a resposta do refresh não chegou (rede, página suspensa). Precisa passar da
   * tolerância de giro simultâneo da API (3 s): antes disso o token antigo ainda é tratado como giro de outra aba (409)
   * e a repetição não adianta. A repetição é a recuperação (desafio, prova, refresh), nunca o mesmo cookie de novo.
   */
  readonly lostResponseRetryMs: number;
  /** Teto das pausas crescentes entre as tentativas de renovar depois de uma que não teve resposta útil. */
  readonly pendingRetryMs: number;
  /** Fração da validade do token em que o refresh é agendado. */
  readonly renewAtRatio: number;
  /** Se o token vence em menos que isto, renovar antes de usar (e ao voltar para a aba). */
  readonly minLeadMs: number;
  /**
   * Idade máxima da última leitura de `/me` para o gatilho "voltei para a tela". A API reavalia as permissões com cache
   * de 30 s: reler antes disso não traria nada novo, só gasto de rede.
   */
  readonly userMaxAgeMs: number;
  /** Piso entre duas leituras de `/me` provocadas por um 403 de acesso: a recusa pode desmentir a tela, mas nunca vira tempestade. */
  readonly userMinGapMs: number;
}

/**
 * Canal entre as abas do mesmo navegador: quem entra avisa as outras, que dividem o cookie de refresh e o conferem; quem
 * sai sem o servidor confirmar também avisa, e elas largam a sessão; quem sai apagando os dados do aparelho avisa as que
 * estão na mesma conta. Só o aviso viaja, nunca o token.
 */
export const SESSION_CHANNEL = 'uniover-session';
/** Piso entre duas tentativas de terminar uma saída pendente ao voltar para a tela. */
const FINISH_GAP_MS = 30_000;
const SIGNED_IN = 'signed-in';
const SIGNED_OUT = 'signed-out';
const DATA_ERASED = 'data-erased';

export const AUTH_CONFIG = new InjectionToken<AuthConfig>('AUTH_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    initTimeoutMs: 3_000,
    conflictRetryMs: 250,
    lostResponseRetryMs: 6_000,
    pendingRetryMs: 15_000,
    renewAtRatio: 0.8,
    minLeadMs: 60_000,
    userMaxAgeMs: 30_000,
    userMinGapMs: 5_000,
  }),
});

/** `renewed`: token novo · `unauthenticated`: o servidor recusou o cookie (sessão acabou) · `unavailable`: sem resposta útil. */
export type RenewOutcome = 'renewed' | 'unauthenticated' | 'unavailable';

/** O que levou a reler a conta: uma renovação de token, a volta da aba para o primeiro plano ou um 403 de acesso. */
export type UserRefreshTrigger = 'renewal' | 'foreground' | 'forbidden';

/** Opções de `authorized`: confirmar com a passkey e reler a conta quando a API recusa por falta de acesso (ambos ligados por padrão). */
interface AuthorizedOptions {
  readonly stepUp?: boolean;
  readonly rereadOnForbidden?: boolean;
}

interface LogoutOptions {
  /** Apagar também o que este aparelho guarda da conta. Só a escolha da pessoa no "Sair" liga isto. */
  readonly eraseDeviceData?: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sessão do dono. Regras que moldam este serviço:
 * - o token de acesso só existe em memória (`SessionState`); a continuidade vem do cookie de refresh;
 * - só um 401 do refresh encerra a sessão; rede, 404 e 5xx deixam `pending` e **nunca** apagam dado local;
 * - uma renovação por vez: dentro da aba, uma promessa compartilhada; entre abas, `navigator.locks` (o mesmo bloqueio
 *   das entradas, ver `session-lock.ts`);
 * - o cookie de refresh é do navegador: quando outra aba entra, esta renova e segue a conta dele;
 * - quem pediu para sair não volta sozinho: enquanto o servidor não confirma (`SignOutMark`), nada renova a sessão, e o
 *   único refresh possível é o de `finishSignOut`, que serve só para encerrá-la.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(AuthApi);
  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly config = inject(AUTH_CONFIG);
  private readonly doc = inject(DOCUMENT);
  private readonly deviceKeys = inject(DEVICE_KEYS);
  private readonly marker = inject(REFRESH_MARKER);
  private readonly signOutMark = inject(SignOutMark);
  private readonly deviceData = inject(DeviceData);
  private readonly win = this.doc.defaultView;

  readonly status = this.session.status;
  readonly user = this.session.user;

  private initPromise: Promise<void> | null = null;
  private renewing: Promise<RenewOutcome> | null = null;
  /** A saída pendente sendo terminada no servidor (todo gatilho a divide) e quando a última tentativa começou. */
  private finishing: Promise<boolean> | null = null;
  private lastFinishAt = Number.NEGATIVE_INFINITY;
  private renewTimer: ReturnType<typeof setTimeout> | undefined;
  /** A próxima tentativa depois de uma renovação sem resposta útil, e quantas já falharam seguidas. */
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failedRenewals = 0;
  /** O fim do silêncio de uma queda: só depois dele a sessão que valia passa a "a confirmar". */
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private quietUntil: number | null = null;
  /** A leitura de `/me` em voo (todo gatilho a divide) e o instante em que a última começou (falha também conta). */
  private userRead: Promise<void> | null = null;
  private lastUserReadAt = Number.NEGATIVE_INFINITY;
  /** Intervalo mínimo para o próximo gatilho de 403: curto até uma leitura provocada por 403 voltar sem mudança. */
  private forbiddenGapMs = this.config.userMinGapMs;
  /** Muda ao encerrar a sessão: uma leitura que volta depois disso não pode devolver a conta que acabou de sair. */
  private sessionEpoch = 0;
  private readonly channel: BroadcastChannel | null;

  constructor() {
    const onForeground = () => {
      if (this.doc.visibilityState !== 'visible') return;
      if (this.signOutMark.isSet() && Date.now() - this.lastFinishAt >= FINISH_GAP_MS)
        void this.finishSignOut();
      const status = this.session.status();
      const expiring = this.session.bearer(Date.now() + this.config.minLeadMs) === null;
      // Renovar já relê a conta; só quando o token ainda dura é que a volta para a tela relê por conta própria.
      if (status === 'pending' || (status === 'authenticated' && expiring)) void this.renew();
      else if (status === 'authenticated') void this.refreshUser('foreground');
    };
    // Página restaurada do cache de ida e volta do navegador: nem sempre vem acompanhada de `visibilitychange`.
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) onForeground();
    };
    const onOnline = () => {
      void this.finishSignOut();
      this.renewIfWaiting();
    };
    // O servidor voltou a responder a alguém: a renovação que esperava a próxima pausa sai já.
    const connectivity = this.injector.get(ConnectivityService);
    let answering = true;
    effect(() => {
      const ok = (connectivity.serverState?.() ?? 'ok') === 'ok';
      const back = ok && !answering;
      answering = ok;
      if (back) untracked(() => this.renewIfWaiting());
    });
    this.doc.addEventListener('visibilitychange', onForeground);
    this.win?.addEventListener('pageshow', onPageShow);
    this.win?.addEventListener('online', onOnline);
    // Outra aba entrou: esta, ainda sem sessão (ou sem confirmar a dela), confere o cookie que agora existe.
    this.channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel(SESSION_CHANNEL) : null;
    this.channel?.addEventListener('message', (event) => {
      if (event.data === SIGNED_IN) this.followSignIn();
      // Conferida na hora: um aviso atrasado não derruba quem já entrou de novo (a entrada apaga a marca).
      else if (event.data === SIGNED_OUT && this.signOutMark.isSet()) this.leaveMarked();
      else if (event.data === DATA_ERASED) this.leaveErased();
    });
    inject(DestroyRef).onDestroy(() => {
      this.channel?.close();
      this.doc.removeEventListener('visibilitychange', onForeground);
      this.win?.removeEventListener('pageshow', onPageShow);
      this.win?.removeEventListener('online', onOnline);
      this.stopTimers();
    });
  }

  /**
   * Primeira confirmação da sessão pelo cookie de refresh. Idempotente (uma só promessa) e limitada no tempo:
   * 200 → `authenticated`; 401 → `anonymous`; qualquer outra coisa ou demora → `pending`. Com uma saída por confirmar é
   * `anonymous` na hora, sem renovar: a saída termina em segundo plano.
   */
  init(): Promise<void> {
    this.initPromise ??= this.runInit();
    return this.initPromise;
  }

  async login(email: string, password: string, factor?: string): Promise<void> {
    const tokens =
      factor === undefined
        ? await this.api.login(email, password)
        : await this.api.login(email, password, factor);
    await this.signInWithTokens(tokens);
  }

  /** Aceita o convite do dono e já abre a sessão do convidado (mesmo caminho do login depois da resposta). */
  async acceptInvite(token: string, email: string, password: string): Promise<void> {
    await this.signInWithTokens(await this.api.acceptInvite(token, email, password));
  }

  /**
   * Abre a sessão com os tokens de uma entrada que acabou de dar certo (senha, convite ou QR confirmado no celular): o
   * token de acesso fica em memória, a renovação é agendada e a conta é lida. O cookie de refresh já veio na resposta.
   */
  async signInWithTokens(tokens: TokenResponse): Promise<void> {
    // Sessão nova (família nova): a incerteza de uma renovação da sessão anterior não vale mais.
    this.marker.clear();
    this.session.setToken(tokens.accessToken, tokens.expiresIn);
    this.scheduleRenewal(tokens.expiresIn);
    this.stopPendingRetry();
    this.channel?.postMessage(SIGNED_IN);
    // A conta que entrou volta a usar os dados dela: o que ela tinha por apagar deixa de valer.
    if (this.session.accountId() !== null) void this.deviceData.resume();
    await this.loadUser(tokens.accessToken);
  }

  /**
   * Encerra a sessão neste aparelho. Zera só a memória: IndexedDB e filas locais ficam como estão, a não ser que a pessoa
   * tenha escolhido apagá-los (`eraseDeviceData`), o que acontece por último e não depende do servidor. Devolve
   * `false` se o servidor não confirmou (sem rede): o cookie de refresh ainda vale, então a marca fica e o aparelho não
   * renova mais nada até `finishSignOut` conseguir ou alguém entrar com uma credencial.
   */
  async logout(options: LogoutOptions = {}): Promise<boolean> {
    const erasing = options.eraseDeviceData === true ? this.session.accountId() : null;
    if (erasing !== null) await this.deviceData.prepare(erasing);
    let confirmed = true;
    if (this.session.status() !== 'anonymous') {
      // Antes do pedido: se a página fechar no meio dele, a próxima abertura já sabe que a pessoa saiu.
      this.signOutMark.set();
      confirmed = await this.askToEnd();
    }
    this.endLocally();
    // Sem confirmação, a marca de uma renovação perdida fica: é ela que faz a próxima tentativa ir pela recuperação.
    if (confirmed) this.marker.clear();
    else this.channel?.postMessage(SIGNED_OUT);
    if (erasing !== null) this.channel?.postMessage(DATA_ERASED);
    try {
      await this.router.navigate(['/entrar'], { replaceUrl: true });
    } finally {
      // Com as telas da conta já fechadas, cada uma largou o banco que usava.
      if (erasing !== null) await this.deviceData.erase(erasing);
    }
    return confirmed;
  }

  /**
   * Termina no servidor a saída que ele ainda não confirmou. Devolve `true` se não há (ou não há mais) saída pendente. O
   * servidor só encerra uma sessão com um token de acesso, e o app reaberto não tem um: faz uma renovação cujo token vive
   * só aqui, para este pedido. Uma tentativa por vez na aba e entre abas; se falhar, a marca fica para a próxima abertura
   * ou para quando a conexão voltar. Nunca rejeita.
   */
  finishSignOut(): Promise<boolean> {
    if (!this.signOutMark.isSet()) return Promise.resolve(true);
    this.finishing ??= underSessionLock(this.win?.navigator?.locks, () =>
      this.endOnServer(),
    ).finally(() => {
      this.finishing = null;
    });
    return this.finishing;
  }

  /** Renova o token de acesso. Uma por vez na aba e entre abas; chamadas simultâneas dividem o resultado. */
  renew(): Promise<RenewOutcome> {
    this.renewing ??= this.renewUnderLock().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  /**
   * Executa uma chamada autenticada: garante token válido, renova **uma** vez e repete se vier 401, e, se vier
   * 403 de confirmação pendente, pede a passkey e repete **uma** vez. Nunca entra em laço.
   *
   * Um 403 de acesso (a conta não tem o papel ou a permissão da rota) também faz a conta ser relida em segundo plano
   * (`refreshUser('forbidden')`), para a tela parar de oferecer o que a API recusa; o erro sobe igual, sem esperar.
   */
  async authorized<T>(
    call: (token: string) => Promise<T>,
    options: AuthorizedOptions = {},
  ): Promise<T> {
    // A repetição também pode ser recusada por acesso: só o resultado final de cada chamada é observado.
    const final = (run: Promise<T>): Promise<T> =>
      run.catch((error: unknown) => {
        this.noteDenied(error, options);
        throw error;
      });
    const token = await this.validToken();
    try {
      return await call(token);
    } catch (error) {
      const problem = problemOf(error);
      if (!problem) throw error;

      if (problem.status === 401) {
        // Outra chamada pode já ter renovado enquanto esta voava: então basta repetir com o token novo.
        const current = this.session.bearer();
        if (current && current !== token) return final(call(current));
        const outcome = await this.renew();
        const fresh = this.session.bearer();
        // Quem diz se a sessão acabou é a renovação: sem resposta dela, este 401 só quer dizer "ainda não sei".
        if (outcome === 'unavailable') throw networkProblem();
        if (outcome !== 'renewed' || !fresh) throw error;
        return final(call(fresh));
      }

      if ((options.stepUp ?? true) && isStepUpRequired(problem) && problem.action) {
        // Sem o diálogo (pedaço que não carregou: sem rede ou cache antigo) a confirmação fica indisponível: sobe o 403 original.
        const stepUp = await this.loadStepUp();
        if (!stepUp || !(await stepUp.confirm(problem.action))) throw error;
        return final(call(await this.validToken()));
      }
      this.noteDenied(error, options);
      throw error;
    }
  }

  /**
   * Relê a conta (`GET /me`) para o nome, o papel e as permissões da tela acompanharem o servidor, que reavalia as
   * permissões a cada 30 s. É o único caminho dos três gatilhos: todos dividem a mesma leitura em voo e o mesmo teto de
   * idade, então nunca há tempestade de leituras nem polling de intervalo curto.
   * - `renewal`: sempre lê (renovar é raro e já trocou o token); entra na leitura que já estiver em voo.
   * - `foreground`: só se a última tentativa tem mais de `userMaxAgeMs`.
   * - `forbidden`: só depois do piso `userMinGapMs`. Se a leitura anterior provocada por um 403 voltou sem mudança, o 403
   *   não era permissão desatualizada (rota de administrador para um convidado, por exemplo): o teto volta a ser o
   *   inteiro até uma leitura trazer mudança. O administrador tem tudo, então nunca relê por 403.
   *
   * Mudou o conjunto de permissões (comparado pelo conteúdo)? O sinal troca uma vez; igual, não avisa ninguém. Falhar
   * (rede, 5xx) mantém o último valor, não derruba a sessão e deixa o próximo gatilho tentar de novo. Um 401 segue o
   * caminho de sempre da sessão vencida (renova; se o refresh também recusar, volta ao login). `freshToken` é o token
   * recém-emitido da renovação: lê com ele, sem passar pela validação que poderia renovar de novo. Nunca rejeita.
   */
  refreshUser(trigger: UserRefreshTrigger, freshToken?: string): Promise<void> {
    if (this.userRead) return this.userRead;
    if (this.session.status() !== 'authenticated') return Promise.resolve();
    if (trigger === 'forbidden' && this.session.role() === 'owner') return Promise.resolve();
    const gap =
      trigger === 'renewal'
        ? 0
        : trigger === 'foreground'
          ? this.config.userMaxAgeMs
          : this.forbiddenGapMs;
    if (Date.now() - this.lastUserReadAt < gap) return Promise.resolve();

    const read: Promise<void> = this.fetchUser(trigger, () =>
      freshToken
        ? this.api.me(freshToken)
        : this.authorized((token) => this.api.me(token), {
            stepUp: false,
            rereadOnForbidden: false,
          }),
    ).finally(() => {
      if (this.userRead === read) this.userRead = null;
    });
    this.userRead = read;
    return read;
  }

  /** Token válido agora (renovando se preciso) ou `null`: para quem prefere seguir sem ele a falhar. */
  async accessToken(): Promise<string | null> {
    try {
      return await this.validToken();
    } catch {
      return null;
    }
  }

  /** Árvore de URL do login para o guarda; `next` só entra se for um caminho seguro da própria origem. */
  loginUrlTree(returnTo: string): UrlTree {
    const next = safeNextUrl(returnTo, this.origin());
    return this.router.createUrlTree(['/entrar'], {
      queryParams: next && next !== '/' ? { next } : {},
    });
  }

  /** Mesmo caminho do login, para a pergunta do nome: o destino original vai em `next` e a pessoa volta a ele depois. */
  welcomeUrlTree(returnTo: string): UrlTree {
    const next = safeNextUrl(returnTo, this.origin());
    return this.router.createUrlTree(['/boas-vindas'], {
      queryParams: next && next !== '/' ? { next } : {},
    });
  }

  /**
   * O nome que a pessoa escolheu (a API o confirma). O usuário da sessão passa a ser o devolvido pela API: o nome novo
   * aparece na saudação da Início sem recarregar. Erro (400 por campo, 403, 429, sem rede) sobe para a tela mostrar; nada
   * é navegado nem guardado quando falha.
   */
  async updateDisplayName(displayName: string): Promise<void> {
    const me = await this.authorized((token) => this.api.updateMe(token, displayName), {
      stepUp: false,
    });
    this.session.setUser(me);
  }

  /**
   * Garante que o usuário da sessão esteja carregado quando há sessão confirmada: se a leitura logo depois do login
   * falhou (o servidor oscilou), tenta de novo uma vez. Falhar de novo não é erro: sem usuário, o guarda deixa a pessoa
   * seguir (rede ruim nunca a prende) e a pergunta do nome vem na próxima vez.
   *
   * A espera tem teto (metade do prazo da primeira confirmação): a primeira tela depende deste guarda, e uma leitura
   * de `/me` lenta (o banco acordando, o servidor dormindo) deixava a navegação parada, sem nenhum conteúdo, por tanto
   * tempo quanto a API levasse. Passado o teto o guarda libera a tela; a leitura segue em voo (é a mesma, sem pedido
   * a mais) e o nome entra na saudação quando chegar.
   */
  async ensureUser(): Promise<void> {
    if (this.session.user() || this.session.status() !== 'authenticated') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.round(this.config.initTimeoutMs / 2));
    });
    // Falhar de novo não é erro (`fetchUser` engole): sem usuário a sessão vale do mesmo jeito (ver acima).
    await Promise.race([this.refreshUser('renewal'), patience]);
    clearTimeout(timer);
  }

  /**
   * Outra aba entrou e o cookie de refresh, um só para o navegador, agora é o dela. Esta aba o segue mesmo com sessão
   * aberta: duas entradas ao mesmo tempo (senha numa aba, QR noutra) deixam o cookie com a última resposta, e uma aba que
   * ficasse com o token da outra conta passaria a ser dessa conta só ao renovar ou recarregar. A troca de conta na
   * renovação já é tratada pela sessão (`SessionState.setToken`). Uma renovação em voo pode ter saído antes do cookie
   * novo (e voltar com um 401 ou uma conta velhos): o aviso espera ela terminar e renova de novo. Sem renovação em voo e
   * sem a primeira confirmação feita (`unknown`), nada a fazer: ela ainda vai ler o cookie.
   */
  private followSignIn(): void {
    const inFlight = this.renewing;
    if (!inFlight) {
      if (this.session.status() !== 'unknown') void this.renew();
      return;
    }
    void inFlight.then(() => void this.renew());
  }

  private origin(): string {
    return this.win?.location.origin ?? 'http://localhost';
  }

  private async validToken(): Promise<string> {
    const token = this.session.bearer(Date.now() + this.config.minLeadMs);
    if (token) return token;
    if (this.session.status() === 'anonymous') {
      throw new ApiProblem(401, 'unauthenticated', 'Sessão inválida ou expirada.');
    }
    const outcome = await this.renew();
    // Se a renovação falhou mas o token ainda dura alguns segundos, ele serve.
    const usable = this.session.bearer();
    if (usable) return usable;
    throw outcome === 'unauthenticated'
      ? new ApiProblem(401, 'unauthenticated', 'Sessão inválida ou expirada.')
      : networkProblem();
  }

  private async runInit(): Promise<void> {
    const leaving = this.signOutMark.isSet();
    if (leaving) this.leaveMarked();
    void this.deviceData.resume();
    if (leaving) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.config.initTimeoutMs);
    });
    const winner = await Promise.race([this.renew(), timeout]);
    clearTimeout(timer);
    if (winner === 'timeout' && this.session.status() === 'unknown') {
      this.session.setPending();
      this.scheduleRetry();
    }
  }

  private renewUnderLock(): Promise<RenewOutcome> {
    return underSessionLock(this.win?.navigator?.locks, async () => {
      if (!this.signOutMark.isSet()) return this.doRenew();
      this.leaveMarked();
      return 'unauthenticated';
    });
  }

  /** A pessoa saiu deste navegador (nesta aba, noutra ou antes de o app abrir): larga a sessão e termina a saída. */
  private leaveMarked(): void {
    const status = this.session.status();
    if (status === 'anonymous') return;
    this.endLocally();
    // Em `unknown` ninguém está numa tela ainda: quem leva ao login é o guarda.
    if (status !== 'unknown') this.redirectToLogin();
    // Sem esperar: quem chama pode estar com o bloqueio entre abas, que esta tentativa também pede.
    void this.finishSignOut();
  }

  /** Outra aba saiu apagando os dados do aparelho: só larga a sessão quem está na mesma conta, para não os recriar. */
  private leaveErased(): void {
    const accountId = this.session.accountId();
    if (accountId === null || !this.deviceData.isErasing(accountId)) return;
    this.endLocally();
    this.redirectToLogin();
  }

  /** Esquece a sessão na memória desta aba; o que ainda estiver em voo por ela não vale mais. */
  private endLocally(): void {
    this.stopTimers();
    this.sessionEpoch++;
    this.session.clear('anonymous');
  }

  /** O pedido de fim de quem toca em "Sair": com o token em memória; se não há um ou ele não vale mais, com um só para isso. */
  private async askToEnd(): Promise<boolean> {
    const token = this.session.bearer();
    if (token) {
      try {
        await this.api.logout(token);
        this.signOutMark.clear();
        return true;
      } catch (error) {
        if (problemOf(error)?.status !== 401) return false;
      }
    }
    return this.finishSignOut();
  }

  /** Corre sob o bloqueio entre abas. Confere a marca antes de cada pedido: outra aba pode ter terminado, ou entrado de novo. */
  private async endOnServer(): Promise<boolean> {
    if (!this.signOutMark.isSet()) return true;
    this.lastFinishAt = Date.now();
    let token: string;
    try {
      token = (await this.refreshOnce()).accessToken;
    } catch (error) {
      const status = problemOf(error)?.status;
      // O servidor recusou o cookie: a sessão já não existe.
      const gone = status === 401 || status === 403;
      if (gone) this.signOutMark.clear();
      return gone;
    }
    if (!this.signOutMark.isSet()) return true;
    try {
      await this.api.logout(token);
    } catch {
      return false;
    }
    this.signOutMark.clear();
    return true;
  }

  private async doRenew(): Promise<RenewOutcome> {
    const wasKnown = this.session.status() !== 'unknown';
    // A renovação demora a voltar; se a sessão foi encerrada nesse meio-tempo (Sair), o resultado é de uma sessão que
    // não existe mais e não pode recriá-la nem apagar o que veio depois.
    const epoch = this.sessionEpoch;
    // Só a primeira falha sem resposta ganha a repetição rápida; depois dela, só o intervalo do estado "a confirmar".
    const firstAttempt = !this.marker.isSet();
    try {
      const tokens = await this.refreshOnce();
      if (epoch !== this.sessionEpoch) return 'unauthenticated';
      // Outra aba saiu enquanto a resposta vinha: este token não abre mais nada.
      if (this.signOutMark.isSet()) {
        this.leaveMarked();
        return 'unauthenticated';
      }
      this.session.setToken(tokens.accessToken, tokens.expiresIn);
      this.scheduleRenewal(tokens.expiresIn);
      this.stopPendingRetry();
      // Toda renovação relê a conta. Sem usuário carregado a leitura é aqui mesmo (os guardas dependem dele); com
      // usuário ela segue em segundo plano, para a renovação, que roda sob o bloqueio entre abas, não esperar por ela.
      if (!this.session.user()) await this.loadUser(tokens.accessToken);
      else void this.refreshUser('renewal', tokens.accessToken);
      return 'renewed';
    } catch (error) {
      if (epoch !== this.sessionEpoch) return 'unauthenticated';
      if (error instanceof ApiProblem && error.status === 401) {
        this.endLocally();
        if (isGuestPaused(error)) this.session.markPaused();
        if (wasKnown) this.redirectToLogin();
        return 'unauthenticated';
      }
      // Rede, 404, 5xx, 429, 409 repetido: não dá para confirmar, mas nada se apaga.
      this.holdSession();
      // Sem resposta, o servidor pode ter girado o token (a página foi suspensa no meio): volta logo depois da
      // tolerância de giro, pela recuperação. Nas demais a pausa cresce a cada falha.
      const lost = firstAttempt && error instanceof ApiProblem && error.status === 0;
      this.scheduleRetry(lost ? this.config.lostResponseRetryMs : undefined, true);
      return 'unavailable';
    }
  }

  /**
   * Um refresh. Há dois caminhos, escolhidos pela marca de "renovação sem fim conhecido":
   * - comum: gira o cookie. Sem resposta (rede, página suspensa), o servidor pode ter girado e o cookie novo se perdeu:
   *   a marca fica de pé e nenhuma repetição usa mais o mesmo cookie como um refresh comum;
   * - recuperação (marca de pé: nesta página, em outra aba ou antes de a página ser descartada): em vez de apresentar um
   *   cookie que talvez já tenha girado, pede um desafio à API, assina com a chave do aparelho e só então renova.
   * Sem chave no aparelho a recuperação cai no refresh comum (a API revoga um token já girado, a regra estrita). Se o
   * armazenamento da chave falhou, o desafio diz se ela é mesmo precisa: sendo, a sessão fica "a confirmar" até ele voltar.
   * Nada aqui repete em laço: cada 409 tem uma repetição curta, e o resto fica com a repetição agendada do `doRenew`.
   */
  private refreshOnce(): Promise<TokenResponse> {
    return this.marker.isSet() ? this.recover() : this.plainRefresh();
  }

  private async plainRefresh(): Promise<TokenResponse> {
    this.marker.set();
    try {
      return await this.settled(this.api.refresh(), true);
    } catch (error) {
      if (!(
        error instanceof ApiProblem &&
        error.status === 409 &&
        error.kind === 'refresh-conflict'
      ))
        throw error;
      // Duas abas giraram o cookie juntas: o cookie novo já deve estar no navegador. A página pode ter sido suspensa nesta
      // espera, então a repetição pergunta antes de reapresentar o cookie.
      await sleep(this.config.conflictRetryMs);
      return this.recover();
    }
  }

  private async recover(canAskAgain = true): Promise<TokenResponse> {
    // Armazenamento que falhou não é aparelho sem chave: segue até saber se ela é precisa.
    const mayHaveKey = await this.deviceKeys.hasKey().catch(() => true);
    if (!mayHaveKey) return this.settled(this.api.refresh(), true);

    const challenge = await this.settled(this.api.refreshChallenge(), false);
    if (!challenge.challenge || !challenge.familyId) {
      // O token não girou (o pedido nem chegou ao servidor): um refresh comum basta.
      return this.settled(this.api.refresh(), true);
    }
    const message = recoveryMessage(challenge.familyId, challenge.challenge);
    // Se a chave não pôde ser lida, `sign` rejeita e nada é enviado: o cookie já girou e sem prova encerraria a sessão.
    const proof = message ? await this.deviceKeys.sign(message) : null;
    try {
      return await this.settled(
        this.api.refresh(proof ? { challenge: challenge.challenge, proof } : undefined),
        true,
      );
    } catch (error) {
      // O desafio venceu com a página suspensa: a API não encerra a sessão, pede outro.
      if (canAskAgain && error instanceof ApiProblem && error.status === 409)
        return this.recover(false);
      throw error;
    }
  }

  /**
   * Só uma resposta definitiva do servidor apaga a marca: 200 do refresh (`clearOnSuccess`) ou 401 (a sessão acabou).
   * Rede, 409, 429 e 5xx deixam a marca: a próxima tentativa continua pela recuperação.
   */
  private async settled<T>(call: Promise<T>, clearOnSuccess: boolean): Promise<T> {
    try {
      const result = await call;
      if (clearOnSuccess) this.marker.clear();
      return result;
    } catch (error) {
      if (error instanceof ApiProblem && error.status === 401) this.marker.clear();
      throw error;
    }
  }

  /** Primeira leitura da conta com o token recém-emitido (login, convite, primeira renovação). */
  private loadUser(token: string): Promise<void> {
    // Fica registrada como a leitura em voo: quem pedir a conta enquanto ela não volta (o guarda de boas-vindas) entra
    // nela em vez de abrir uma segunda leitura.
    const read: Promise<void> = this.fetchUser(null, () => this.api.me(token)).finally(() => {
      if (this.userRead === read) this.userRead = null;
    });
    this.userRead = read;
    return read;
  }

  /**
   * Faz a leitura de `/me` e aplica o resultado; é onde toda leitura passa. Marca o início da tentativa (falha também
   * conta para o teto) e engole qualquer erro: o nome e as permissões são conforto, sem a leitura fica o último valor e
   * a sessão vale do mesmo jeito. Descarta a resposta de uma sessão que já foi encerrada.
   */
  private async fetchUser(
    trigger: UserRefreshTrigger | null,
    read: () => Promise<MeResponse>,
  ): Promise<void> {
    this.lastUserReadAt = Date.now();
    const epoch = this.sessionEpoch;
    let me: MeResponse;
    try {
      me = await read();
    } catch {
      // Sem resposta útil a leitura de um 403 também não trouxe mudança: o próximo 403 espera o teto inteiro.
      if (trigger === 'forbidden') this.forbiddenGapMs = this.config.userMaxAgeMs;
      return;
    }
    if (epoch !== this.sessionEpoch) return;
    const changed = this.session.setUser(me);
    if (changed) this.forbiddenGapMs = this.config.userMinGapMs;
    else if (trigger === 'forbidden') this.forbiddenGapMs = this.config.userMaxAgeMs;
  }

  /** O pedaço do diálogo de confirmação (separado só para os testes simularem a falha do carregamento). */
  private importStepUp() {
    return import('./step-up/step-up.service');
  }

  /** O diálogo de confirmação carrega sob demanda; falhar em carregá-lo não pode trocar o erro da chamada por um de pedaço. */
  private async loadStepUp(): Promise<StepUpService | null> {
    try {
      const { StepUpService } = await this.importStepUp();
      return this.injector.get(StepUpService);
    } catch {
      return null;
    }
  }

  /** Recusa de acesso (e não a da passkey): a tela pode estar oferecendo o que a conta perdeu; relê a conta uma vez. */
  private noteDenied(error: unknown, options: AuthorizedOptions): void {
    if (options.rereadOnForbidden === false) return;
    const problem = problemOf(error);
    if (problem && isPermissionDenied(problem)) void this.refreshUser('forbidden');
  }

  private scheduleRenewal(expiresInSeconds: number): void {
    clearTimeout(this.renewTimer);
    const delay = Math.max(1_000, Math.round(expiresInSeconds * 1_000 * this.config.renewAtRatio));
    this.renewTimer = setTimeout(() => void this.renew(), delay);
  }

  /**
   * A renovação não teve resposta útil. Uma sessão que valia segue valendo por `QUIET_DROP_MS` (uma troca do servidor cabe
   * aí, e nenhuma tela muda); passado o prazo, ou sem sessão confirmada antes, fica "a confirmar".
   */
  private holdSession(): void {
    if (this.session.status() !== 'authenticated') {
      this.session.setPending();
      return;
    }
    if (this.quietUntil !== null) return;
    this.quietUntil = Date.now() + QUIET_DROP_MS;
    this.quietTimer = setTimeout(() => this.session.setPending(), QUIET_DROP_MS);
  }

  /** Agenda a próxima tentativa, com o token ainda valendo ou não: nenhuma falha passageira deixa a sessão sem renovação. */
  private scheduleRetry(delay?: number, replace = false): void {
    if (this.retryTimer !== undefined && !replace) return;
    clearTimeout(this.retryTimer);
    const wait = delay ?? Math.min(1_000 * 2 ** ++this.failedRenewals, this.config.pendingRetryMs);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      // O silêncio acabou com o token ainda valendo, e ele venceu depois: agora sim a sessão fica "a confirmar".
      if (this.quietUntil !== null && Date.now() >= this.quietUntil) this.session.setPending();
      if (this.session.status() !== 'anonymous') void this.renew();
    }, wait);
  }

  /** Uma renovação espera a próxima tentativa (ou a sessão está por confirmar): tenta já. */
  private renewIfWaiting(): void {
    if (this.retryTimer !== undefined || this.session.status() === 'pending') void this.renew();
  }

  private stopPendingRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.failedRenewals = 0;
    clearTimeout(this.quietTimer);
    this.quietTimer = undefined;
    this.quietUntil = null;
  }

  private stopTimers(): void {
    clearTimeout(this.renewTimer);
    this.renewTimer = undefined;
    this.stopPendingRetry();
  }

  /** A sessão acabou: só sai da tela quem está numa que exige sessão, ou a caminho de uma. */
  private redirectToLogin(): void {
    const going = this.router.getCurrentNavigation();
    const url = going
      ? this.router.serializeUrl(going.finalUrl ?? going.extractedUrl)
      : this.router.url;
    if (isPublicScreen(url)) return;
    // Sem o fragmento: no `next` ele viraria consulta, que vai ao servidor, e é no fragmento que os links levam segredos.
    void this.router.navigateByUrl(this.loginUrlTree(url.split('#')[0]), { replaceUrl: true });
  }
}
