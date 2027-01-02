import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { Router, UrlTree } from '@angular/router';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { DeviceData } from '../session/device-data';
import { SessionState } from '../session/session-state';
import {
  ApiProblem,
  isGuestPaused,
  isPermissionDenied,
  isStepUpRequired,
  networkProblem,
  problemOf,
} from './api-problem';
import { AuthApi, GuestInvitePreview, TokenResponse } from './auth-api';
import { AUTH_CONFIG } from './auth-config';
import { AccountReads, UserRefreshTrigger } from './auth.service-account-reads';
import { RenewalTimers } from './auth.service-renewal-timers';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { safeNextUrl } from './next-url';
import { isPublicScreen } from './public-screens';
import { RefreshExchange } from './refresh-exchange';
import { underSessionLock } from './session-lock';
import { SignOutMark } from './sign-out-mark';
import type { StepUpService } from './step-up/step-up.service';

export { AUTH_CONFIG };
export type { AuthConfig } from './auth-config';
export type { UserRefreshTrigger };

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

const LATE = Symbol('late');

const invalidSession = () => new ApiProblem(401, 'unauthenticated', 'Sessão inválida ou expirada.');

/** Espera por `run` só até o limite; o que está em voo não é cortado. */
async function within<T>(run: Promise<T>, limitMs: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), limitMs);
  });
  try {
    return await Promise.race([run, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** `renewed`: token novo · `unauthenticated`: o servidor recusou o cookie (sessão acabou) · `unavailable`: sem resposta útil. */
export type RenewOutcome = 'renewed' | 'unauthenticated' | 'unavailable';

/** Opções de `authorized`: confirmar com a passkey e reler a conta quando a API recusa por falta de acesso (ambos ligados por padrão). */
interface AuthorizedOptions {
  readonly stepUp?: boolean;
  readonly rereadOnForbidden?: boolean;
  /** The account that made the request, for a caller that already asked for a token. */
  readonly account?: string | null;
}

interface LogoutOptions {
  /** Apagar também o que este aparelho guarda da conta. Só a escolha da pessoa no "Sair" liga isto. */
  readonly eraseDeviceData?: boolean;
}

/**
 * Sessão do dono. Regras que moldam este serviço:
 * - o token de acesso só existe em memória (`SessionState`); a continuidade vem do cookie de refresh;
 * - só um 401 do refresh encerra a sessão; rede, 404 e 5xx deixam `pending` e **nunca** apagam dado local;
 * - uma renovação por vez: dentro da aba, uma promessa compartilhada; entre abas, `navigator.locks` (o mesmo bloqueio
 *   das entradas, ver `session-lock.ts`);
 * - o cookie de refresh é do navegador: quando outra aba entra, esta renova e segue a conta dele;
 * - quem pediu para sair não volta sozinho: enquanto o servidor não confirma (`SignOutMark`), nada renova a sessão, e o
 *   único refresh possível é o de `finishSignOut`, que serve só para encerrá-la;
 * - confirmada a saída, o par da chave deste aparelho não vale mais: sem ele e sem o cookie, nada reabre a sessão.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(AuthApi);
  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly config = inject(AUTH_CONFIG);
  private readonly doc = inject(DOCUMENT);
  private readonly marker = inject(REFRESH_MARKER);
  private readonly exchange = inject(RefreshExchange);
  private readonly signOutMark = inject(SignOutMark);
  private readonly deviceKeys = inject(DEVICE_KEYS);
  private readonly deviceData = inject(DeviceData);
  private readonly win = this.doc.defaultView;

  readonly status = this.session.status;
  readonly user = this.session.user;

  private readonly timers = new RenewalTimers(
    this.session,
    this.config,
    () => void this.sharedRenewal(),
  );
  private readonly account = new AccountReads(
    this.session,
    this.api,
    this.config,
    () =>
      this.authorized((token) => this.api.me(token), {
        stepUp: false,
        rereadOnForbidden: false,
      }),
    () => this.sessionEpoch,
  );
  private initPromise: Promise<void> | null = null;
  private renewing: Promise<RenewOutcome> | null = null;
  /** A saída pendente sendo terminada no servidor (todo gatilho a divide) e quando a última tentativa começou. */
  private finishing: Promise<boolean> | null = null;
  private lastFinishAt = Number.NEGATIVE_INFINITY;
  /** Muda ao encerrar a sessão: uma leitura que volta depois disso não pode devolver a conta que acabou de sair. */
  private sessionEpoch = 0;
  /** The screens opened before the session was confirmed: if it is refused, they have to close. */
  private openedEarly = false;
  private readonly channel: BroadcastChannel | null;

  constructor() {
    const onForeground = () => {
      if (this.doc.visibilityState !== 'visible') return;
      if (this.signOutMark.isSet() && Date.now() - this.lastFinishAt >= FINISH_GAP_MS)
        void this.finishSignOut();
      const status = this.session.status();
      const expiring = this.session.bearer(Date.now() + this.config.minLeadMs) === null;
      // Renovar já relê a conta; só quando o token ainda dura é que a volta para a tela relê por conta própria.
      if (status === 'pending' || (status === 'authenticated' && expiring))
        void this.sharedRenewal();
      else if (status === 'authenticated') void this.refreshUser('foreground');
    };
    // Página restaurada do cache de ida e volta do navegador: nem sempre vem acompanhada de `visibilitychange`.
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) onForeground();
    };
    const onOnline = () => {
      void this.finishSignOut();
      this.renewOnReturn();
    };
    // O servidor voltou a responder a alguém: a renovação que esperava a próxima pausa sai já.
    const connectivity = this.injector.get(ConnectivityService);
    let answering = true;
    effect(() => {
      const ok = (connectivity.serverState?.() ?? 'ok') === 'ok';
      const back = ok && !answering;
      answering = ok;
      if (back) untracked(() => this.renewOnReturn());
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
      this.timers.stopTimers();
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

  /**
   * What a guard waits for. A device that knows who was here last opens at once, as `pending`, with what it keeps of that
   * account: the confirmation goes on, every request waits for its token, and a refusal leads to the sign-in page. Anyone
   * else waits for `init`.
   */
  admit(): Promise<void> {
    const confirmed = this.init();
    if (!this.session.remembered()) return confirmed;
    if (this.session.status() === 'unknown') {
      this.openedEarly = true;
      this.session.setPending();
    }
    return Promise.resolve();
  }

  async login(email: string, password: string, factor?: string): Promise<void> {
    const tokens =
      factor === undefined
        ? await this.api.login(email, password)
        : await this.api.login(email, password, factor);
    await this.signInWithTokens(tokens);
  }

  /** Asks if the invite of an account can still be used, before anything is typed. */
  previewInvite(token: string): Promise<GuestInvitePreview> {
    return this.api.previewInvite(token);
  }

  /** Aceita o convite do dono e já abre a sessão do convidado (mesmo caminho do login depois da resposta). */
  async acceptInvite(token: string, email: string, password: string): Promise<void> {
    await this.signInWithTokens(await this.api.acceptInvite(token, email, password));
  }

  /** The same for the link of a family. */
  async acceptFamilyInvite(
    token: string,
    name: string,
    email: string,
    password: string,
  ): Promise<void> {
    await this.signInWithTokens(await this.api.acceptFamilyInvite(token, name, email, password));
  }

  /**
   * Abre a sessão com os tokens de uma entrada que acabou de dar certo (senha, convite ou QR confirmado no celular): o
   * token de acesso fica em memória, a renovação é agendada e a conta é lida. O cookie de refresh já veio na resposta.
   */
  async signInWithTokens(tokens: TokenResponse): Promise<void> {
    // Sessão nova (família nova): a dúvida de uma renovação anterior não vale mais; fica a de o cookie novo ser gravado.
    this.marker.settle();
    this.session.setToken(tokens.accessToken, tokens.expiresIn);
    this.timers.scheduleRenewal(tokens.expiresIn);
    this.timers.stopPendingRetry();
    this.channel?.postMessage(SIGNED_IN);
    // A conta que entrou volta a usar os dados dela: o que ela tinha por apagar deixa de valer.
    if (this.session.accountId() !== null) void this.deviceData.resume();
    await this.account.load(tokens.accessToken);
  }

  /**
   * Encerra a sessão neste aparelho. Zera só a memória: IndexedDB e filas locais ficam como estão, a não ser que a pessoa
   * tenha escolhido apagá-los (`eraseDeviceData`), o que acontece por último e não depende do servidor. Devolve
   * `false` se o servidor não confirmou (sem rede, ou sem resposta em `logoutWaitMs`): o cookie de refresh ainda vale, então a marca fica e o aparelho não
   * renova mais nada até `finishSignOut` conseguir ou alguém entrar com uma credencial.
   */
  async logout(options: LogoutOptions = {}): Promise<boolean> {
    const erasing = options.eraseDeviceData === true ? this.session.accountId() : null;
    if (erasing !== null) await this.deviceData.prepare(erasing);
    let confirmed = true;
    if (this.session.status() !== 'anonymous') {
      // Antes do pedido: se a página fechar no meio dele, a próxima abertura já sabe que a pessoa saiu.
      this.signOutMark.set();
      confirmed = (await within(this.askToEnd(), this.config.logoutWaitMs)) === true;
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

  /**
   * Renova o token de acesso. Uma por vez na aba e entre abas; chamadas simultâneas dividem o resultado. Só a espera tem limite
   * (`renewWaitMs`), fora do bloqueio: passado ele o resultado é `unavailable`, com o silêncio de uma queda, e a renovação segue
   * aberta. Cortá-la ou começar outra perderia o cookie que ela talvez já tenha girado, e a pessoa sairia da conta.
   */
  async renew(): Promise<RenewOutcome> {
    const before = this.session.bearer();
    const epoch = this.sessionEpoch;
    const outcome = await within(this.sharedRenewal(), this.config.renewWaitMs);
    if (outcome !== LATE) return outcome;
    // O token novo já chegou: o que ainda demora é a leitura da conta.
    const current = this.session.bearer();
    if (current && current !== before) return 'renewed';
    if (epoch !== this.sessionEpoch) return 'unauthenticated';
    if (this.session.status() !== 'anonymous') this.timers.holdSession();
    return 'unavailable';
  }

  /**
   * A rede ou o servidor voltou: tenta já a renovação que esperava. A que está em voo pode ter saído antes da volta;
   * se ela ficar sem resposta, vai outra, em vez de o sinal se perder até o fim da próxima pausa.
   */
  private renewOnReturn(): void {
    const inFlight = this.renewing;
    if (!inFlight) {
      this.timers.renewIfWaiting();
      return;
    }
    void inFlight.then((outcome) => {
      if (outcome === 'unavailable') this.timers.renewIfWaiting();
    });
  }

  /** A renovação em voo, ou uma nova: quem só a dispara, sem esperar por ela, vem direto aqui. */
  private sharedRenewal(): Promise<RenewOutcome> {
    this.renewing ??= this.renewUnderLock().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  /**
   * Executa uma chamada autenticada: garante token válido, renova **uma** vez e repete se vier 401, e, se vier
   * 403 de confirmação pendente, pede a passkey e repete **uma** vez. Nunca entra em laço.
   *
   * A repetição é só da conta que fez a primeira tentativa (`isSessionOf`): se a sessão saiu ou passou a ser de outra,
   * nada é reenviado e quem chamou recebe a primeira recusa.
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
    const asker = options.account ?? this.session.sessionAccountId();
    const token = await this.validToken();
    // The renewal may bring the account another tab signed in: nothing is sent, and it reads as an ended session.
    // Not `isSessionOf`: its stored hint changes only with `/me`, which would then refuse to read the new account.
    if (asker !== null && this.session.sessionAccountId() !== asker) throw invalidSession();
    const owner = this.session.sessionAccountId();
    // Sem conta conhecida (token sem `sub` e `/me` por vir) não há com o que comparar.
    const sameAccount = () => owner === null || this.session.isSessionOf(owner);
    try {
      return await call(token);
    } catch (error) {
      const problem = problemOf(error);
      if (!problem) throw error;

      if (problem.status === 401) {
        // Outra chamada pode já ter renovado enquanto esta voava: então basta repetir com o token novo.
        const current = this.session.bearer();
        if (current && current !== token) {
          if (!sameAccount()) throw error;
          return final(call(current));
        }
        const outcome = await this.renew();
        if (!sameAccount()) throw error;
        const fresh = this.session.bearer();
        // Quem diz se a sessão acabou é a renovação: sem resposta dela, este 401 só quer dizer "ainda não sei".
        if (outcome === 'unavailable') throw networkProblem();
        if (outcome !== 'renewed' || !fresh) throw error;
        return final(call(fresh));
      }

      if ((options.stepUp ?? true) && isStepUpRequired(problem) && problem.action) {
        // Sem o diálogo (pedaço que não carregou: sem rede ou cache antigo) a confirmação fica indisponível: sobe o 403 original.
        const stepUp = await this.loadStepUp();
        const { action, target } = problem;
        if (!stepUp || !(await (target ? stepUp.confirm(action, target) : stepUp.confirm(action))))
          throw error;
        // Antes e depois: o diálogo demora, e o token pedido agora pode vir de uma renovação que trouxe outra conta.
        const again = sameAccount() ? await this.validToken() : null;
        if (again === null || !sameAccount()) throw error;
        return final(call(again));
      }
      this.noteDenied(error, options);
      throw error;
    }
  }

  /** Relê a conta (`GET /me`); os gatilhos e os tetos estão em `AccountReads.refresh`. Nunca rejeita. */
  refreshUser(trigger: UserRefreshTrigger, freshToken?: string): Promise<void> {
    return this.account.refresh(trigger, freshToken);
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

  /** Espera, com teto, o usuário de uma sessão confirmada (ver `AccountReads.ensure`). */
  ensureUser(): Promise<void> {
    return this.account.ensure();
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
      if (this.session.status() !== 'unknown') void this.sharedRenewal();
      return;
    }
    void inFlight.then(() => void this.sharedRenewal());
  }

  private origin(): string {
    return this.win?.location.origin ?? 'http://localhost';
  }

  private async validToken(): Promise<string> {
    const token = this.session.bearer(Date.now() + this.config.minLeadMs);
    if (token) return token;
    if (this.session.status() === 'anonymous') {
      throw invalidSession();
    }
    const outcome = await this.renew();
    // Se a renovação falhou mas o token ainda dura alguns segundos, ele serve.
    const usable = this.session.bearer();
    if (usable) return usable;
    throw outcome === 'unauthenticated' ? invalidSession() : networkProblem();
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
    // The renewal of a remembered account does not wait for `/me`, and who waits here still counts on it.
    const confirmed = this.sharedRenewal().then(() => this.account.settled());
    const winner = await Promise.race([confirmed, timeout]);
    clearTimeout(timer);
    const status = this.session.status();
    if (winner === 'timeout' && (status === 'unknown' || status === 'pending')) {
      this.session.setPending();
      this.timers.scheduleRetry();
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
    this.timers.stopTimers();
    this.sessionEpoch++;
    this.session.clear('anonymous');
  }

  /** O pedido de fim de quem toca em "Sair": com o token em memória; se não há um ou ele não vale mais, com um só para isso. */
  private async askToEnd(): Promise<boolean> {
    const token = this.session.bearer();
    if (token) {
      try {
        await this.api.logout(token);
        void this.signOutConfirmed();
        return true;
      } catch (error) {
        if (problemOf(error)?.status !== 401) return false;
      }
    }
    return this.finishSignOut();
  }

  /** Corre sob o bloqueio entre abas. Confere a marca antes de cada pedido: outra aba pode ter terminado, ou entrado de novo. */
  private async endOnServer(): Promise<boolean> {
    // A leitura do par vem antes da pergunta: o que outra aba acabou de gravar demora um instante a chegar a esta.
    await this.deviceKeys.hasKey().catch(() => true);
    if (!this.signOutMark.isSet()) return true;
    this.lastFinishAt = Date.now();
    let token: string;
    try {
      token = (await this.exchange.refreshOnce(this.config.conflictRetryMs)).accessToken;
    } catch (error) {
      const status = problemOf(error)?.status;
      // O servidor recusou o cookie: a sessão já não existe.
      const gone = status === 401 || status === 403;
      if (gone) await this.signOutConfirmed();
      return gone;
    }
    if (!this.signOutMark.isSet()) return true;
    try {
      await this.api.logout(token);
    } catch {
      return false;
    }
    await this.signOutConfirmed();
    return true;
  }

  /**
   * O servidor encerrou a sessão: a marca sai e o par deixa de valer, nesta ordem. Uma aba que já não vê o par também já não vê a
   * marca, e não pede o fim de novo.
   */
  private async signOutConfirmed(): Promise<void> {
    this.signOutMark.clear();
    await this.deviceKeys.discard().catch(() => undefined);
  }

  private async doRenew(): Promise<RenewOutcome> {
    const wasKnown = this.session.status() !== 'unknown';
    // A renovação demora a voltar; se a sessão foi encerrada nesse meio-tempo (Sair), o resultado é de uma sessão que
    // não existe mais e não pode recriá-la nem apagar o que veio depois.
    const epoch = this.sessionEpoch;
    const before = this.session.bearer();
    // Só a primeira falha sem resposta ganha a repetição rápida; depois dela, só o intervalo do estado "a confirmar".
    const firstAttempt = !this.marker.isPending();
    try {
      const tokens = await this.exchange.refreshOnce(this.config.conflictRetryMs);
      if (epoch !== this.sessionEpoch) return 'unauthenticated';
      // Outra aba saiu enquanto a resposta vinha: este token não abre mais nada.
      if (this.signOutMark.isSet()) {
        this.leaveMarked();
        return 'unauthenticated';
      }
      this.session.setToken(tokens.accessToken, tokens.expiresIn);
      this.timers.scheduleRenewal(tokens.expiresIn);
      this.timers.stopPendingRetry();
      // Toda renovação relê a conta. Sem usuário carregado nem lembrado a leitura é aqui mesmo (os guardas dependem dele);
      // nos outros casos ela segue em segundo plano: os pedidos que esperam o token saem ao lado dela, e não depois.
      if (!this.session.user()) {
        const read = this.account.load(tokens.accessToken);
        if (!this.session.remembered()) await read;
      } else void this.refreshUser('renewal', tokens.accessToken);
      return 'renewed';
    } catch (error) {
      if (epoch !== this.sessionEpoch) return 'unauthenticated';
      if (error instanceof ApiProblem && error.status === 401) {
        // Uma entrada deu certo enquanto a recusa vinha (navegador sem bloqueio entre abas): a recusa é da sessão anterior.
        const current = this.session.bearer();
        if (current && current !== before) return 'renewed';
        this.endLocally();
        if (isGuestPaused(error)) this.session.markPaused();
        if (wasKnown || this.openedEarly) this.redirectToLogin();
        return 'unauthenticated';
      }
      // Rede, 404, 5xx, 429, 409 repetido: não dá para confirmar, mas nada se apaga.
      this.timers.holdSession();
      // Sem resposta, o servidor pode ter girado o token (a página foi suspensa no meio): volta logo depois da
      // tolerância de giro, pela recuperação. Nas demais a pausa cresce a cada falha.
      const lost = firstAttempt && error instanceof ApiProblem && error.status === 0;
      this.timers.scheduleRetry(lost ? this.config.lostResponseRetryMs : undefined, true);
      return 'unavailable';
    }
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
