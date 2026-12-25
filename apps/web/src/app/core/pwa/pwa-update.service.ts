import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { registerServiceWorker } from './register-sw';
import { withScopeSlash } from './scope-location.strategy';
import { askWorkerForOtherWindows } from './ask-worker-windows';
import { askWorkerServesShell } from './ask-worker-shell';
import { serverHasNewerPage } from './page-freshness';
import { PageLeaving } from './page-leaving';
import {
  type UpdateConfirmation,
  differsOnlyInFragment,
  guardLeftMs,
  readStamp,
  removeKey,
  writeStamp,
} from './pwa-update-helpers';
import {
  AUTO_APPLY_GUARD_MS,
  AUTO_APPLY_KEY,
  AUTO_APPLY_RETRY_MS,
  AUTO_RECOVERY_GUARD_MS,
  CHUNK_RECOVERY_KEY,
  FIRST_CONTENT_WATCHDOG_MS,
  HELD_NAVIGATION_RESUME_MS,
  LAST_RELOAD_KEY,
  PWA_ENABLED,
  SHOW_UPDATE_NOTICE,
  TAB_LOCK_NAME,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_CHECK_RETRY_MS,
  UPDATE_CHECK_THROTTLE_MS,
  UPDATE_FLAG_MAX_AGE_MS,
  UPDATE_POLL_MS,
  UPDATE_REFRESHING_KEY,
  UPDATE_WATCHDOG_KEY,
  UPDATE_WRITES_WAIT_MS,
} from './pwa-update-options';
import {
  OTHER_TABS_ANSWER_TIMEOUT_MS,
  answerTabBusyQueries,
  askOtherTabs,
  askOtherTabsInUse,
} from './tab-busy';
import {
  type TimeLimit,
  clearRuntimeCaches,
  dropStaleWorker,
  pendingWorkerOutcome,
} from './stale-worker-cleanup';
import { UnsavedWork } from './unsaved-work';
import { type UpdateCause, type UpdateDecision, decideUpdate, idleLeftMs } from './update-decision';
import { takeOverNewWorker } from './worker-takeover';

export { UPDATE_TAP_NOTICE_KEY } from './pwa-update-helpers';
export * from './pwa-update-options';
export { UPDATE_ACTIVATE_TIMEOUT_MS, UPDATE_INSTALL_TIMEOUT_MS } from './worker-takeover';

/** Quanto a comparação da página aberta com a do servidor espera na entrada (o servidor pode estar acordando). */
const OLD_PAGE_CHECK_TIMEOUT_MS = 8_000;
/** O que conta como a pessoa usando a tela (a rolagem de qualquer lista chega pela captura na janela). */
const USE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
const WRITES_POLL_MS = 100;

/** O que recarrega esta página sem ativar worker nenhum. */
type ReloadCause = Exclude<UpdateCause, 'worker' | 'entry'>;

/** A guarda contra laço de cada causa; a de `worker` ainda soma a da última recarga (`look`). */
const GUARDS: Record<UpdateCause, readonly [key: string, ms: number]> = {
  worker: [AUTO_APPLY_KEY, AUTO_APPLY_GUARD_MS],
  entry: [LAST_RELOAD_KEY, AUTO_APPLY_GUARD_MS],
  takeover: [LAST_RELOAD_KEY, AUTO_RECOVERY_GUARD_MS],
  missing: [CHUNK_RECOVERY_KEY, AUTO_RECOVERY_GUARD_MS],
  blank: [UPDATE_WATCHDOG_KEY, AUTO_RECOVERY_GUARD_MS],
};

/**
 * Cuida do ciclo de vida do service worker: registra, avisa quando há versão nova esperando e, quando o
 * usuário aceita, troca de verdade: espera o worker novo assumir a página, limpa os caches de execução que podem ter
 * conteúdo velho e só então recarrega, uma vez. O mesmo caminho serve para se recuperar de uma casca antiga que pede
 * um pedaço de código que já não existe (ver `chunk-error.ts`).
 *
 * Quando a versão nova entra é decisão de `decideUpdate`; aqui só se observa a situação e se age. O worker que espera ativa pela
 * decisão (`applyWorker`), pelo toque no aviso, quando ligado (`applyUpdate`), ou na próxima abertura a frio, que é do navegador
 * (o worker nunca chama `skipWaiting` por conta própria, ver `sw.ts`). As recargas de recuperação (`reloadFor`) nunca ativam um
 * worker que espera, e o último recurso (desfazer registro e precache) só roda com uma única aba aberta.
 */
@Injectable({ providedIn: 'root' })
export class PwaUpdateService {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly enabled = inject(PWA_ENABLED);
  private readonly unsaved = inject(UnsavedWork);
  private readonly showNotice = inject(SHOW_UPDATE_NOTICE);
  /** O último toque, tecla ou rolagem nesta aba (nenhum desde a abertura: nunca). */
  private lastUseAt = -Infinity;
  /** Conta os toques, teclas e rolagens: diz se a tela foi usada desde um instante, sem depender do relógio. */
  private useCount = 0;
  private workerTimer: number | undefined;
  private readonly destroyRef = inject(DestroyRef);
  private registration: ServiceWorkerRegistration | undefined;
  private started = false;
  /** The app was torn down: whatever still waits must not touch the page, its storage or the workers any more. */
  private destroyed = false;
  private registering = false;
  private applying = false;
  private reloading = false;
  private lastUpdateCheckAt: number | null = null;
  private checkRetryTimer: number | undefined;
  private watchdogTimer: number | undefined;
  /** A causa da recarga que espera (`undefined`: nenhuma espera). */
  private deferred: ReloadCause | undefined;
  /** Um pedaço de código falhou durante uma troca em curso; se ela terminar sem recarregar, a recuperação acontece depois. */
  private missedInSwap: { target: string | undefined } | undefined;
  private deferredTimer: number | undefined;
  /** O aviso de versão nova foi aceso só por um adiamento (nenhum worker novo o pediu). */
  private noticeFromDeferral = false;
  /** Já há uma espera pelo fim das escritas para tentar a recarga adiada de novo. */
  private waitingForWrites = false;
  /** Conferindo se há outra aba antes do último recurso. */
  private checking = false;
  /** Decidindo o que fazer com o toque (esperando escritas, perguntando às outras abas). */
  private deciding = false;
  /** A página já tinha um worker no comando (a primeira instalação, que assume a página, não é troca). */
  private controlled = false;
  /** Perguntando ao worker e às outras janelas antes de trocar sozinho (uma pergunta por vez). */
  private asking = false;
  /** Navegações concluídas até agora: a primeira é a abertura do app, não um momento para trocar a casca. */
  private navigationsSeen = 0;
  /** A saída da página (`beforeunload`, `pagehide`, `pageshow`); sem janela, não há o que observar. */
  private readonly pageLeaving: PageLeaving | undefined;
  /** Os scripts de módulo que estavam no HTML ao abrir: a casca. Os que entram depois não dizem nada sobre ela. */
  private readonly bootScripts: readonly string[];
  private readonly router = inject(Router);
  /** Para onde a recarga vai quando a recuperação nasceu de uma navegação que falhou (senão, recarrega onde está). */
  private resumeUrl: string | undefined;
  /** Quando o destino acima foi guardado (vale por `HELD_NAVIGATION_RESUME_MS`). */
  private resumeAt = 0;
  private readonly watchedWorkers = new WeakSet<ServiceWorker>();
  private readonly bootRefreshing = signal(false);

  readonly updateReady = signal(false);
  /** A casca atual precisa ser trocada, mas a recarga está adiada até um momento seguro (o toque no aviso segue valendo). */
  readonly mandatoryReload = signal(false);
  /** A recarga adiada não tem nada a salvar aqui: o que a segura é outra aba do app que pode estar aberta. */
  readonly reloadHeldByTabs = signal(false);
  readonly applyingUpdate = signal(false);
  /**
   * A atualização pedida não terminou: o worker novo não assumiu a página e recarregar só devolveria a versão antiga (e o
   * aviso, em laço). O aviso diz isso uma vez e oferece "Tentar de Novo"; nada tenta de novo sozinho.
   */
  readonly updateError = signal(false);
  /** A atualização não terminou porque há outra aba do app aberta (o aviso pede para fechá-la). */
  readonly updateHeldByTabs = signal(false);
  /** O toque no aviso com trabalho não salvo (nesta aba ou noutra) abre a confirmação antes de recarregar. */
  readonly confirmingUpdate = signal<UpdateConfirmation | null>(null);
  /**
   * Uma navegação falhou (pedaço de código que a versão nova levou) enquanto a recarga está adiada por trabalho não salvo:
   * o aviso passa a dizer o motivo ("salve para continuar") em vez de a navegação simplesmente não acontecer.
   */
  readonly navigationBlocked = signal(false);
  /**
   * Uma navegação falhou com a recarga adiada só porque há trabalho em curso que não pede confirmação (um treino aberto, a fila
   * enviando): o aviso diz que a versão nova espera a pessoa terminar, sem pedir para salvar nada.
   */
  readonly navigationHeld = signal(false);
  /** O toque está decidindo (esperando escritas, perguntando às outras abas): o botão mostra "Atualizando…" sem o esqueleto. */
  readonly updateDeciding = signal(false);
  /**
   * O esqueleto de página inteira fica de pé do toque em "Atualizar" até o primeiro conteúdo da página nova (a recarga
   * recomeça o app, então a marca atravessa a recarga pelo `sessionStorage`).
   */
  readonly showSkeleton = computed(() => this.applyingUpdate() || this.bootRefreshing());
  /** A faixa de atualização está à vista: só com o aviso ligado (`SHOW_UPDATE_NOTICE`). No padrão ela nunca aparece. */
  readonly noticeVisible = computed(() => this.showNotice && this.updateReady());

  constructor() {
    this.destroyRef.onDestroy(() => (this.destroyed = true));
    const win = this.win;
    if (!win) {
      this.bootScripts = [];
      return;
    }
    this.bootScripts = Array.from(
      win.document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'),
    ).map((script) => script.src);
    const navigations = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) this.onNavigated();
    });
    const onReturn = () => {
      if (win.document.visibilityState === 'visible') void this.retryDeferred(true);
    };
    win.document.addEventListener('visibilitychange', onReturn);
    this.destroyRef.onDestroy(() => {
      navigations.unsubscribe();
      win.document.removeEventListener('visibilitychange', onReturn);
      win.clearTimeout(this.workerTimer);
      win.clearTimeout(this.deferredTimer);
    });
    this.pageLeaving = new PageLeaving(
      win,
      this.bootScripts,
      this.destroyRef,
      (promise, ms) => this.withTimeout(promise, ms),
      (target) => this.recoverNow(target),
    );
    const at = readStamp(win, UPDATE_REFRESHING_KEY);
    removeKey(win, UPDATE_REFRESHING_KEY);
    if (at !== null && Date.now() - at < UPDATE_FLAG_MAX_AGE_MS) {
      this.bootRefreshing.set(true);
      this.watchdogTimer = win.setTimeout(() => this.firstContentLate(), FIRST_CONTENT_WATCHDOG_MS);
    }
  }

  /** Chamado na inicialização do app; não bloqueia a primeira tela. */
  start(): void {
    const win = this.win;
    if (this.started || !win || !this.enabled) return;
    this.started = true;
    this.holdTabLock(win);
    this.destroyRef.onDestroy(() => {
      win.clearTimeout(this.checkRetryTimer);
    });
    const onUse = () => {
      this.lastUseAt = Date.now();
      this.useCount++;
    };
    const useOptions = { capture: true, passive: true };
    for (const type of USE_EVENTS) win.addEventListener(type, onUse, useOptions);
    this.destroyRef.onDestroy(() => {
      for (const type of USE_EVENTS) win.removeEventListener(type, onUse, useOptions);
    });
    // As outras abas perguntam, antes de um toque delas, se esta tem trabalho não salvo.
    // A pergunta do toque só conta o que pede confirmação; a da troca automática (`strict`) conta qualquer trabalho em curso
    // e também a janela à vista em uso.
    this.destroyRef.onDestroy(
      answerTabBusyQueries(win, (strict) =>
        strict ? this.unsaved.hasUnsaved() || this.inUse() : this.unsaved.needsConfirmation(),
      ),
    );
    const container = win.navigator.serviceWorker;
    this.controlled = container?.controller != null;
    // Permanente: um worker novo pode assumir esta aba por pedido de outra.
    const onControl = () => this.onControllerChange(win);
    container?.addEventListener('controllerchange', onControl);
    this.destroyRef.onDestroy(() => container?.removeEventListener('controllerchange', onControl));
    const run = () => this.checkForUpdate(win);
    const enter = () => {
      run();
      void this.reloadIfPageIsOld(win);
    };
    if (win.document.readyState === 'complete') enter();
    else win.addEventListener('load', enter, { once: true });
    // Uma primeira tentativa offline não impede a próxima: a conexão e a volta à aba são novas oportunidades.
    win.addEventListener('online', run);
    const onVisibility = () => {
      if (win.document.visibilityState === 'visible') enter();
      // A aba saindo de cena é o melhor momento para trocar a casca: ninguém vê a recarga.
      else void this.applyWorker(false);
    };
    win.document.addEventListener('visibilitychange', onVisibility);
    // Uma aba que fica aberta o dia todo também acha a versão nova (a volta à aba e a conexão não bastam).
    const poll = win.setInterval(() => {
      if (win.document.visibilityState === 'visible') run();
    }, UPDATE_POLL_MS);
    this.destroyRef.onDestroy(() => {
      win.clearInterval(poll);
      win.removeEventListener('online', run);
      win.removeEventListener('load', enter);
      win.document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  /** O que se vê agora, para a decisão. `seen`: o que só se sabe perguntando (sem ele, conta como livre). */
  private look(
    cause: UpdateCause,
    atPause: boolean,
    seen: { sameVersion?: boolean; windowBusy?: boolean } = {},
  ): UpdateDecision {
    const win = this.win;
    const waiting = this.registration?.waiting ?? null;
    const controller = win?.navigator.serviceWorker?.controller ?? null;
    const guard = ([key, ms]: readonly [string, number]) => (win ? guardLeftMs(win, key, ms) : 0);
    const newer = {
      // Sem worker no comando é a primeira instalação; com o próprio worker esperando no comando, ele é a versão atual.
      worker: waiting !== null && controller !== null && controller !== waiting,
      entry: controller !== null,
      takeover: seen.sameVersion !== true,
      missing: true,
      blank: true,
    };
    return decideUpdate({
      cause,
      newer: !this.destroyed && newer[cause],
      tapOnly: this.showNotice,
      leaving: this.pageLeaving?.gone ?? false,
      stepRunning:
        this.applying ||
        this.deciding ||
        this.reloading ||
        this.checking ||
        this.confirmingUpdate() !== null,
      opening: this.bootRefreshing(),
      // Uma janela que acabou de recarregar só recebe na hora o worker da versão que ela já mostra (não pede outra recarga).
      guardMs: Math.max(
        guard(GUARDS[cause]),
        cause === 'worker' && seen.sameVersion === false ? guard(GUARDS.entry) : 0,
      ),
      working: this.unsaved.hasUnsaved(),
      atPause,
      windowBusy: seen.windowBusy ?? false,
      ...this.screen(),
    });
  }

  private screen() {
    return {
      visible: this.win?.document.visibilityState === 'visible',
      sinceUseMs: Date.now() - this.lastUseAt,
    };
  }

  private inUse(): boolean {
    return idleLeftMs(this.screen()) > 0;
  }

  /**
   * Troca sozinha o worker que espera, se a decisão deixa, ou confere de novo no prazo que ela dá. O resto é o caminho do toque
   * (`proceed`): o worker assume a página, os caches de execução saem e a página recarrega uma vez.
   */
  private async applyWorker(atPause: boolean): Promise<void> {
    const win = this.win;
    const waiting = this.registration?.waiting;
    if (!win || this.asking) return;
    let decision = this.look('worker', atPause);
    if (decision.act === 'apply' && waiting) {
      this.asking = true;
      try {
        const sameVersion =
          guardLeftMs(win, ...GUARDS.entry) === 0 || (await this.workerServesThisPage(waiting));
        decision = this.look('worker', atPause, { sameVersion });
        if (decision.act === 'apply') {
          const windowBusy = await this.otherWindowInUse(win, waiting);
          // A página seguiu usável durante a consulta: decide de novo. Daqui até o `SKIP_WAITING` não há `await`, então nenhum
          // toque, tecla ou pedido entra entre os dois.
          decision = this.look('worker', atPause, { sameVersion, windowBusy });
        }
        if (decision.act === 'apply' && this.registration?.waiting === waiting) {
          writeStamp(win, AUTO_APPLY_KEY);
          this.proceed(true);
        }
      } finally {
        this.asking = false;
      }
    }
    win.clearTimeout(this.workerTimer);
    if (decision.act === 'never' || this.destroyed) return;
    this.workerTimer = win.setTimeout(
      () => void this.applyWorker(false),
      decision.act === 'wait' ? decision.maxMs : AUTO_APPLY_RETRY_MS,
    );
  }

  /**
   * Outra janela do app tem trabalho em curso ou está em uso? Quantas existem vem do worker que vai ser ativado (enxerga até a
   * janela de uma versão anterior, que não segura o bloqueio de abas) e do bloqueio; a conta serve só para não esperar o prazo
   * inteiro quando todas já disseram "livre" e, sem outra janela, para nem perguntar.
   */
  private async otherWindowInUse(win: Window, waiting: ServiceWorker): Promise<boolean> {
    const windows = await askWorkerForOtherWindows(win, waiting);
    const locks = await this.otherTabCount();
    const expected = Math.max(windows ?? 0, locks ?? 0);
    const alone = (windows !== null || locks !== null) && expected === 0;
    return !alone && (await askOtherTabsInUse(win, expected));
  }

  /**
   * Na abertura do app e na volta a ele: se o servidor já entrega outra página, recarrega na hora. O worker antigo busca a
   * página na rede (ver sw-navigation.ts), e o novo assume depois sem outra recarga.
   */
  private async reloadIfPageIsOld(win: Window): Promise<void> {
    if (this.look('entry', true).act !== 'apply') return;
    const paths = this.bootScripts.map((src) => new URL(src, win.location.href).pathname);
    if (!(await serverHasNewerPage(win, paths, OLD_PAGE_CHECK_TIMEOUT_MS))) return;
    if (this.look('entry', true).act === 'apply') this.reload();
  }

  /**
   * O toque no aviso. Antes de ativar o worker novo (que muda TODAS as abas e tira o precache antigo):
   * - texto digitado ou editor sujo nesta aba: pede confirmação (`mine`);
   * - escritas em voo: espera até `UPDATE_WRITES_WAIT_MS` terminarem, sem perguntar, e confere de novo se a espera trouxe texto
   *   não salvo de volta (um salvamento que falhou);
   * - outra aba com trabalho não salvo (pergunta por `BroadcastChannel`, ~500 ms; quem não responde conta como limpa): pede
   *   confirmação (`other-tab`);
   * - o treino aberto não pede nada: a sessão fica gravada no aparelho.
   * Sem nada disso, atualiza direto. Durante a decisão o botão fica em "Atualizando…" (`updateDeciding`), sem o esqueleto de
   * página inteira e sem piscar. Devolve a promessa da decisão (a troca em si não é esperada).
   */
  applyUpdate(): Promise<void> {
    if (this.applying || this.deciding) return Promise.resolve();
    return this.decideTap();
  }

  private async decideTap(): Promise<void> {
    const win = this.win;
    this.deciding = true;
    this.updateDeciding.set(true);
    this.updateError.set(false);
    let ask: UpdateConfirmation | null = null;
    try {
      if (this.unsaved.needsConfirmation()) {
        ask = 'mine';
      } else {
        if (this.unsaved.isWriting()) {
          await this.waitForWrites(win);
          if (this.unsaved.needsConfirmation()) ask = 'mine';
        }
        // Uma aba só (pelo bloqueio compartilhado) dispensa a pergunta e os 500 ms dela.
        if (
          !ask &&
          win &&
          (await this.otherTabsMayBeOpen()) &&
          (await askOtherTabs(win, OTHER_TABS_ANSWER_TIMEOUT_MS))
        ) {
          ask = 'other-tab';
        }
        // A página segue usável durante a decisão: confere de novo logo antes de trocar.
        if (!ask && this.unsaved.needsConfirmation()) ask = 'mine';
      }
    } finally {
      this.deciding = false;
    }
    if (ask) {
      this.updateDeciding.set(false);
      this.confirmingUpdate.set(ask);
      return;
    }
    this.proceed();
  }

  /** Espera as escritas em voo acabarem (confere a cada 100 ms), no máximo `UPDATE_WRITES_WAIT_MS`. */
  private async waitForWrites(win: Window | null): Promise<void> {
    if (!win) return;
    const until = Date.now() + UPDATE_WRITES_WAIT_MS;
    while (this.unsaved.isWriting() && Date.now() < until) {
      await new Promise<void>((resolve) => win.setTimeout(resolve, WRITES_POLL_MS));
    }
  }

  /**
   * A pessoa confirmou o diálogo. Aceitou perder o texto digitado, não um pedido que ainda está saindo: espera as escritas em
   * voo terminarem (no máximo `UPDATE_WRITES_WAIT_MS`) antes de trocar a casca. Devolve a promessa dessa espera.
   */
  async confirmUpdate(): Promise<void> {
    if (this.applying || this.deciding) return;
    // O que estava sujo quando a pessoa aceitou: ela aceitou perder isso, não o que ficar sujo durante a espera.
    const acceptedDirty = new Set(this.unsaved.dirtySources());
    this.confirmingUpdate.set(null);
    this.deciding = true;
    this.updateDeciding.set(true);
    try {
      await this.waitForWrites(this.win);
    } finally {
      this.deciding = false;
    }
    // Se durante a espera algo novo ficou sujo (um editor que não estava sujo quando a pessoa aceitou), pergunta de novo.
    if (this.unsaved.dirtySources().some((source) => !acceptedDirty.has(source))) {
      this.updateDeciding.set(false);
      this.confirmingUpdate.set('mine');
      return;
    }
    this.proceed();
  }

  /**
   * Decidido: troca a casca de verdade e termina recarregando a página. `automatic`: a troca sem toque, que não cobre a tela
   * com o esqueleto antes de o worker novo assumir (uma troca que não pega devolve a tela como estava, sem piscar).
   */
  private proceed(automatic = false): void {
    if (this.destroyed) return;
    this.confirmingUpdate.set(null);
    this.updateError.set(false);
    this.updateHeldByTabs.set(false);
    this.cancelDeferral();
    // Pelo toque, `refreshByTap` liga `applyingUpdate` na hora, então não há intervalo em que o botão volte a "Atualizar".
    void this.refreshByTap(automatic);
    this.updateDeciding.set(false);
  }

  /** A pessoa preferiu continuar o que estava fazendo. */
  cancelUpdate(): void {
    this.confirmingUpdate.set(null);
  }

  /**
   * A navegação terminou com sucesso: a pessoa seguiu em frente, então um alvo guardado de uma navegação que tinha falhado
   * já não vale; é também um momento seguro. Com uma recarga adiada, ela dispara se a tela estiver limpa.
   */
  onNavigated(): void {
    this.pageLeaving?.cancelGrace();
    this.resumeUrl = undefined;
    this.missedInSwap = undefined;
    this.navigationBlocked.set(false);
    this.navigationHeld.set(false);
    void this.retryDeferred(true);
    // A abertura do app não é um momento para trocar a casca: só as navegações seguintes.
    if (++this.navigationsSeen > 1) void this.applyWorker(true);
  }

  /**
   * Uma rota ou importação falhou porque o pedaço de código não existe mais (a casca aberta é de uma versão que o
   * servidor já trocou). Recarrega a página, no máximo uma vez por janela (a guarda no `sessionStorage` impede laço), mas só
   * com a tela limpa: nunca por cima de trabalho não salvo (adia e deixa o aviso à vista). Não ativa worker, não desfaz
   * registro e não apaga cache: com o worker antigo ainda no comando, o precache antigo serve os pedaços antigos. `target` é a
   * rota que o usuário tentava abrir: o roteador volta ao endereço anterior quando a navegação falha, então a recarga vai
   * direto ao alvo em vez de largá-lo na tela de antes. Com a página saindo (`pagehide`), não faz nada (a falha é só a
   * importação abortada pela navegação). Com a saída só começada (`beforeunload`, sem `pagehide` nem `pageshow` depois),
   * espera `LEAVING_GRACE_MS` pelo `pagehide` e, em qualquer caso, só recarrega se a casca estiver confirmadamente velha (uma
   * confirmação só, desfeita por `pagehide`, `pageshow` e navegação concluída). Com uma troca em curso, guarda o alvo: a
   * recarga dela o abre ou, se ela terminar sem recarregar, a recuperação recomeça (`recoverMissed`). Devolve `true` se há
   * uma recuperação em curso (ou começou agora) e `false` se a guarda a negou, para o erro seguir o caminho normal.
   */
  recoverFromStaleShell(target?: string): boolean {
    if (this.leftToSwap(target)) return true;
    const win = this.win;
    if (!win) return false;
    // A página está saindo: o pedaço que falhou foi abortado pela navegação da pessoa, não perdido pelo deploy.
    if (this.pageLeaving?.gone) return true;
    if (this.pageLeaving?.started) {
      this.pageLeaving.confirmBeforeRecovering(target);
      return true;
    }
    return this.recoverNow(target);
  }

  /** A recuperação em si, já sem dúvida de que a página fica: guarda de laço, trabalho não salvo e recarga. */
  private recoverNow(target: string | undefined): boolean {
    if (this.leftToSwap(target)) return true;
    // Uma recarga que só espera por outra versão no comando não adia a recuperação: o pedaço ausente já falhou.
    const held = this.deferred;
    const cause = held === undefined || held === 'takeover' ? 'missing' : held;
    if (!this.win || this.look(cause, true).act === 'never') return false;
    this.rememberTarget(target);
    void this.reloadFor(cause, true).then((started) => {
      if (!started) this.explainBlockedNavigation();
    });
    return true;
  }

  /** Guarda para onde a próxima recarga vai. Só caminhos do próprio app: nada de `//host` nem de esquema. */
  private rememberTarget(target: string | undefined): void {
    if (!target?.startsWith('/') || target.startsWith('//')) return;
    this.resumeUrl = withScopeSlash(target);
    this.resumeAt = Date.now();
  }

  /**
   * Há uma troca (ou recarga) em curso, que cuida da falha? O alvo fica guardado; a mesma falha chega de novo sem endereço
   * pelo tratador global de erros, e não apaga o que já se sabia.
   */
  private leftToSwap(target: string | undefined): boolean {
    if (this.reloading) return true;
    if (!this.applying && !this.checking) return false;
    if (!this.pageLeaving?.gone) {
      this.missedInSwap = { target: target ?? this.missedInSwap?.target };
      this.rememberTarget(target);
    }
    return true;
  }

  /** A troca terminou sem recarregar: recupera a falha que ficou por conta dela. */
  private recoverMissed(): void {
    const missed = this.missedInSwap;
    this.missedInSwap = undefined;
    if (missed) this.recoverFromStaleShell(missed.target);
  }

  /** A primeira página real da casca nova apareceu: o esqueleto pode sair e o vigia da carga é desarmado. */
  markContentReady(): void {
    // O vigia adiou (outra aba aberta, trabalho não salvo) e o conteúdo apareceu mesmo assim: não há mais o que recuperar. O
    // adiamento cai, e o aviso cai com ele se foi só ele que o acendeu.
    if (this.deferred === 'blank') {
      this.deferred = undefined;
      this.navigationBlocked.set(false);
      this.navigationHeld.set(false);
      this.clearPendingReload();
      if (this.noticeFromDeferral) this.updateReady.set(false);
      this.noticeFromDeferral = false;
    }
    if (!this.bootRefreshing()) return;
    if (this.watchdogTimer !== undefined) this.win?.clearTimeout(this.watchdogTimer);
    this.watchdogTimer = undefined;
    this.bootRefreshing.set(false);
  }

  /**
   * Vigia da carga: a casca nova subiu e nada de conteúdo no prazo (um pedaço de código velho, uma rede travada).
   * Tenta de novo, uma única vez, escalando para o último recurso (desfazer o worker velho); na segunda desiste e libera a
   * tela para a pessoa ver o que houver.
   */
  private firstContentLate(): void {
    this.watchdogTimer = undefined;
    if (!this.bootRefreshing()) return;
    void this.reloadFor('blank', true).then((started) => {
      // Adiada: a tela volta para a pessoa enquanto espera um momento seguro.
      if (!started) this.bootRefreshing.set(false);
    });
  }

  /**
   * Um worker novo assumiu a página sem que esta aba o tivesse pedido (a pessoa tocou no aviso em outra aba, ou outra aba
   * abriu a frio). Se esta página já é da versão dele (abriu pela rede, ou recarregou na entrada), fica como está. Senão a
   * casca dela é velha e o precache antigo já saiu, então o próximo pedaço de código vai falhar: recarrega. A primeira
   * instalação (sem controlador antes) não é troca.
   */
  private onControllerChange(win: Window): void {
    const wasControlled = this.controlled;
    const controller = win.navigator.serviceWorker.controller;
    this.controlled = controller !== null;
    if (!wasControlled || this.applying || this.reloading) return;
    void this.workerServesThisPage(controller).then((sameVersion) => {
      // While the worker answered: another one took over (its own event decides), or a reload already started.
      if (win.navigator.serviceWorker?.controller !== controller) return;
      if (this.destroyed || this.applying || this.reloading) return;
      if (!sameVersion) void this.reloadFor('takeover', false);
      else if (!this.deferred && !this.registration?.waiting) this.updateReady.set(false);
    });
  }

  /**
   * Recarrega esta página sem ativar worker nenhum, se a decisão deixa; senão a recarga espera (`defer`). A guarda de laço só é
   * gravada quando a recarga acontece. A causa `blank` é o último recurso (desfazer o registro e apagar o precache, para a página
   * vir da rede): só sem outra aba aberta, porque desfazer o precache quebra os pedaços das outras. Devolve `true` se começou.
   */
  private async reloadFor(cause: ReloadCause, atPause: boolean): Promise<boolean> {
    const win = this.win;
    if (!win) return false;
    let decision = this.look(cause, atPause);
    const lastResort = cause === 'blank' && decision.act === 'apply';
    if (lastResort) {
      this.checking = true;
      const windowBusy = await this.otherTabsMayBeOpen().finally(() => (this.checking = false));
      decision = this.look(cause, atPause, { windowBusy });
    }
    if (decision.act !== 'apply') {
      if (decision.act === 'wait') this.defer(win, cause, decision);
      if (lastResort) this.recoverMissed();
      return false;
    }
    this.cancelDeferral();
    // A guarda de `takeover` é a da própria recarga, que `reload` grava.
    if (cause !== 'takeover') writeStamp(win, GUARDS[cause][0]);
    if (lastResort) {
      // Agora é de verdade: o esqueleto só entra daqui em diante.
      this.applying = true;
      this.applyingUpdate.set(true);
      await clearRuntimeCaches(this.win, this.limit);
      await this.dropStaleWorker();
    }
    this.reload();
    return true;
  }

  /**
   * Guarda a recarga que espera e acende o aviso de versão nova (escondido por padrão). Ela é conferida de novo nos momentos em
   * que a pessoa segue em frente (navegação concluída ou tentada, volta à aba) e no prazo da decisão.
   */
  private defer(
    win: Window,
    cause: ReloadCause,
    { until, maxMs }: Extract<UpdateDecision, { act: 'wait' }>,
  ): void {
    // Se o aviso só aparece por causa deste adiamento, ele sai junto com o adiamento.
    if (cause === 'takeover') this.noticeFromDeferral = false;
    else if (!this.updateReady()) this.noticeFromDeferral = true;
    this.updateReady.set(true);
    this.mandatoryReload.set(true);
    this.reloadHeldByTabs.set(until === 'windows-free');
    // Outra versão no comando não tira a vez de uma recuperação que já esperava.
    if (cause !== 'takeover' || this.deferred === undefined) this.deferred = cause;
    win.clearTimeout(this.deferredTimer);
    this.deferredTimer = win.setTimeout(() => void this.retryDeferred(false), maxMs);
  }

  /** Decide de novo sobre a recarga que espera, se há uma. */
  private async retryDeferred(atPause: boolean): Promise<void> {
    if (this.deferred) await this.reloadFor(this.deferred, atPause);
  }

  /** Um worker novo acendeu o aviso: ele não depende mais de nenhum adiamento. */
  private raiseForNewWorker(): void {
    this.noticeFromDeferral = false;
    this.updateReady.set(true);
    void this.applyWorker(false);
  }

  /**
   * Depois de uma navegação que falhou com a recarga adiada: se a tela tem algo a salvar ou descartar, o aviso (quando ligado)
   * diz por quê. Se só há uma escrita em voo, não há nada a salvar: a recarga é tentada de novo assim que ela terminar.
   */
  private explainBlockedNavigation(): void {
    if (this.unsaved.needsConfirmation()) {
      this.navigationBlocked.set(true);
      return;
    }
    // Treino aberto, fila enviando, segredo só na memória ou uso ao vivo: nada a salvar, mas a navegação não acontece; o aviso
    // diz que a versão nova espera.
    if (this.unsaved.isInUse()) this.navigationHeld.set(true);
    if (!this.unsaved.hasUnsaved() || this.waitingForWrites) return;
    this.waitingForWrites = true;
    this.unsaved.afterWrites(() => {
      this.waitingForWrites = false;
      void this.retryDeferred(true);
    });
  }

  private cancelDeferral(): void {
    this.deferred = undefined;
    this.clearPendingReload();
  }

  private clearPendingReload(): void {
    this.mandatoryReload.set(false);
    this.reloadHeldByTabs.set(false);
  }

  /**
   * Procura outra aba do app aberta, pelo bloqueio compartilhado que cada aba segura enquanto vive (`start`). Sem Web Locks,
   * ou sem resposta, não dá para garantir que não há outra: conta como "pode haver".
   */
  private async otherTabsMayBeOpen(): Promise<boolean> {
    const others = await this.otherTabCount();
    return others === null || others > 0;
  }

  /** Quantas outras abas do app estão abertas (pelo bloqueio compartilhado), ou `null` se não dá para contar. */
  private async otherTabCount(): Promise<number | null> {
    const locks = this.win?.navigator.locks;
    if (!locks || typeof locks.query !== 'function') return null;
    try {
      const snapshot = await this.withTimeout(locks.query(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      if (!snapshot) return null;
      const held = (snapshot.held ?? []).filter((lock) => lock.name === TAB_LOCK_NAME).length;
      return Math.max(0, held - 1);
    } catch {
      return null;
    }
  }

  /** Cada aba segura este bloqueio compartilhado pelo tempo em que vive: é o jeito de contar as abas abertas. */
  private holdTabLock(win: Window): void {
    const locks = win.navigator.locks;
    if (!locks || typeof locks.request !== 'function') return;
    let release: (() => void) | undefined;
    const acquire = () =>
      locks
        .request(
          TAB_LOCK_NAME,
          { mode: 'shared' },
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        )
        .catch(() => undefined);
    void acquire();
    // Uma página que segura um bloqueio pode ficar de fora do cache de voltar/avançar: larga ao sair e pega de novo se voltar.
    win.addEventListener('pagehide', () => {
      release?.();
      release = undefined;
    });
    win.addEventListener('pageshow', (event) => {
      if ((event as PageTransitionEvent).persisted && release === undefined) void acquire();
    });
  }

  /**
   * O toque confirmado: faz o worker novo assumir a página, limpa os caches de execução e recarrega (último recurso: se o
   * worker não assumiu, desfaz o registro para a recarga vir da rede). É a única via que ativa um worker que espera.
   *
   * A página só recarrega quando a recarga traz a versão nova. Se o worker novo não assumiu e o registro não pôde ser desfeito
   * (outra aba aberta, rede fora), recarregar sob o worker antigo devolveria a casca antiga com o mesmo aviso, e cada toque
   * repetiria isso. Então a tela volta para a pessoa com o aviso de que não deu (`updateError`), sem recarga e sem nova
   * tentativa automática. O pedido de troca continua de pé no worker: se ele assumir depois, a página recarrega sozinha, uma
   * vez (`onControllerChange`).
   */
  private async refreshByTap(automatic = false): Promise<void> {
    this.applying = true;
    const usesBefore = this.useCount;
    const controllerBefore = this.win?.navigator.serviceWorker?.controller;
    // The worker can take over after its wait expired, during the steps below: `onControllerChange` ignores it then.
    const tookOverLate = () => this.win?.navigator.serviceWorker?.controller !== controllerBefore;
    if (!automatic) this.applyingUpdate.set(true);
    let tookOver = false;
    try {
      tookOver = await takeOverNewWorker(this.win, this.registration, (promise, ms) =>
        this.withTimeout(promise, ms),
      );
    } catch {
      // Um tropeço aqui conta como "não assumiu": o último recurso abaixo decide.
    }
    // A página abriu pela rede já na versão do worker que acabou de assumir (ver sw-navigation.ts): recarregar só a
    // repetiria. Fica como está, sem esqueleto e sem segunda recarga; nada a adiar, então nenhum trabalho em curso corre risco.
    // The same holds when the wait expired and the page is already of the version still waiting: it takes over when it can.
    const newWorker = tookOver
      ? this.win?.navigator.serviceWorker?.controller
      : this.registration?.waiting;
    if (await this.workerServesThisPage(newWorker)) {
      this.finishWithoutReload();
      return;
    }
    // Sem toque, a tela seguiu usável durante a espera pelo worker: o que foi digitado nela, ou um toque, tecla ou rolagem
    // desde o começo da troca, a para antes de qualquer coisa ser desfeita (o worker antigo e o precache que abre o app sem
    // rede ficam). Com o worker novo no comando, a recarga fica adiada para o próximo momento seguro (tela limpa, navegação ou
    // tela parada); sem ele, o worker novo segue esperando e a troca automática tenta de novo depois da guarda. O toque numa
    // tela que não abriu não conta como uso: é a recarga que a abre.
    const usedMeanwhile = () =>
      this.useCount !== usesBefore && this.missedInSwap?.target === undefined && this.inUse();
    const busyMeanwhile = () => automatic && (this.unsaved.hasUnsaved() || usedMeanwhile());
    const holdForUse = (newShellReady: boolean): void => {
      this.applying = false;
      if (newShellReady || tookOverLate()) void this.reloadFor('takeover', false);
      // O registro já saiu e a recarga ficou para depois: sem worker o app não abre offline, então registra de novo.
      if (this.win && this.enabled && !this.registration) void this.register(this.win);
      this.recoverMissed();
    };
    if (busyMeanwhile()) {
      holdForUse(tookOver);
      return;
    }
    await clearRuntimeCaches(this.win, this.limit);
    let reloadReady = tookOver;
    if (!tookOver) {
      // Desfazer o registro e o precache quebra os pedaços das outras abas: só com uma aba aberta (ver `otherTabsMayBeOpen`).
      const others = await this.otherTabsMayBeOpen();
      const outcome = others
        ? pendingWorkerOutcome(this.registration)
        : await this.dropStaleWorker(() => !busyMeanwhile());
      reloadReady = outcome !== 'kept' || tookOverLate();
      if (!reloadReady && busyMeanwhile()) {
        holdForUse(false);
        return;
      }
      if (!reloadReady) {
        this.failUpdate(others);
        return;
      }
    }
    if (busyMeanwhile()) {
      holdForUse(reloadReady);
      return;
    }
    // A recarga vai acontecer: o esqueleto cobre a troca a partir daqui (pelo toque, ele já estava de pé).
    this.applyingUpdate.set(true);
    this.reload();
  }

  /** O `worker` guarda os scripts de módulo desta página (ela é da versão dele)? Sem resposta no prazo: não. */
  private async workerServesThisPage(worker: ServiceWorker | null | undefined): Promise<boolean> {
    const win = this.win;
    if (!win || !worker || this.bootScripts.length === 0) return false;
    const paths = this.bootScripts.map((src) => new URL(src, win.location.href).pathname);
    return askWorkerServesShell(win, worker, paths);
  }

  /** A troca terminou sem recarga: a página já é a versão do worker novo. */
  private finishWithoutReload(): void {
    this.applying = false;
    this.applyingUpdate.set(false);
    this.noticeFromDeferral = false;
    this.updateReady.set(false);
    this.cancelDeferral();
    this.recoverMissed();
  }

  /** A atualização não terminou: devolve a tela, com o aviso dizendo isso uma vez. */
  private failUpdate(heldByTabs: boolean): void {
    this.applying = false;
    this.applyingUpdate.set(false);
    this.noticeFromDeferral = false;
    this.updateReady.set(true);
    this.updateHeldByTabs.set(heldByTabs);
    this.updateError.set(true);
    this.recoverMissed();
  }

  /**
   * Resolve com o valor da promessa ou, passado o prazo, com `undefined` (a espera nunca trava a atualização). Once the app is
   * torn down it never settles, so an abandoned swap stops at the step it was waiting for.
   */
  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    const win = this.win;
    if (!win) return promise;
    return new Promise((resolve) => {
      const settle = (value: T | undefined) => {
        win.clearTimeout(timer);
        if (!this.destroyed) resolve(value);
      };
      const timer = win.setTimeout(() => settle(undefined), ms);
      promise.then(settle, () => settle(undefined));
    });
  }

  /** `withTimeout` as the time limit of the cleanup helpers. */
  private readonly limit: TimeLimit = (promise, ms) => this.withTimeout(promise, ms);

  private dropStaleWorker(stillWanted?: () => boolean) {
    const forget = () => (this.registration = undefined);
    return dropStaleWorker(this.win, this.registration, this.limit, forget, stillWanted);
  }

  private async register(win: Window): Promise<void> {
    if (this.registering || this.registration) return;
    this.registering = true;
    let registration: ServiceWorkerRegistration | undefined;
    try {
      registration = await registerServiceWorker(win, this.enabled);
    } catch {
      // A rede pode estar indisponível na abertura; os eventos de conexão tentam novamente sem afetar a tela.
      return;
    } finally {
      this.registering = false;
    }
    if (!registration || this.destroyed) return;
    this.registration = registration;
    const container = win.navigator.serviceWorker;

    // "Versão nova" é um worker que não é o que comanda a página, com outro já no comando. Sem controlador é a primeira
    // instalação (não há versão anterior a trocar); e o worker que já assumiu a página (`controller === worker`) é a
    // versão atual, mesmo que o aviso da instalação dele chegue depois de ele ter assumido.
    const isNewer = (worker: ServiceWorker): boolean => {
      const controller = container.controller;
      return controller !== null && controller !== worker;
    };
    const checkWaiting = () => {
      if (registration.waiting && isNewer(registration.waiting)) this.raiseForNewWorker();
    };
    const watchInstalling = () => {
      const incoming = registration.installing;
      if (!incoming || this.watchedWorkers.has(incoming)) return;
      this.watchedWorkers.add(incoming);
      const checkInstalled = () => {
        if (incoming.state === 'installed' && isNewer(incoming)) this.raiseForNewWorker();
      };
      incoming.addEventListener('statechange', checkInstalled);
      // The installing worker can finish before updatefound listeners are attached.
      checkInstalled();
    };
    registration.addEventListener('updatefound', watchInstalling);
    // register() may resolve after updatefound, so inspect both states already in progress.
    watchInstalling();
    checkWaiting();
    // Busca de versão nova já na entrada: o registro de um worker já ativo não busca nada sozinho (a primeira instalação, sim).
    if (registration.active) {
      this.searchUpdate(win, registration);
    }
    // Pede armazenamento durável para o navegador não limpar a casca e os dados locais por falta de uso.
    void win.navigator.storage?.persist?.().catch(() => undefined);
  }

  /** Registra quando ainda não há worker; depois disso, pede uma atualização no máximo uma vez por minuto. */
  private checkForUpdate(win: Window): void {
    if (!this.registration) {
      void this.register(win);
      return;
    }
    const now = Date.now();
    if (this.lastUpdateCheckAt !== null && now - this.lastUpdateCheckAt < UPDATE_CHECK_THROTTLE_MS)
      return;
    this.searchUpdate(win, this.registration);
  }

  /** Busca a versão nova. Uma busca que falhou não conta para o intervalo mínimo: repete logo, com a aba à vista. */
  private searchUpdate(win: Window, registration: ServiceWorkerRegistration): void {
    this.lastUpdateCheckAt = Date.now();
    registration.update().catch(() => {
      if (this.destroyed) return;
      this.lastUpdateCheckAt = null;
      // Sem rede, o evento `online` é quem busca de novo.
      if (this.checkRetryTimer !== undefined || win.navigator.onLine === false) return;
      this.checkRetryTimer = win.setTimeout(() => {
        this.checkRetryTimer = undefined;
        if (win.document.visibilityState === 'visible') this.checkForUpdate(win);
      }, UPDATE_CHECK_RETRY_MS);
    });
  }

  /**
   * Um único caminho de recarregamento. A marca no `sessionStorage` faz a página nova nascer já com o esqueleto, para o
   * fundo vazio nunca aparecer entre o fim da casca velha e o primeiro conteúdo da nova.
   */
  private reload(): void {
    if (this.reloading || this.destroyed) return;
    this.reloading = true;
    const win = this.win;
    try {
      const location = win?.location;
      if (!win || !location) throw new Error('Janela indisponível para recarregar.');
      writeStamp(win, UPDATE_REFRESHING_KEY);
      writeStamp(win, LAST_RELOAD_KEY);
      const current = `${location.pathname}${location.search}${location.hash}`;
      const resume =
        Date.now() - this.resumeAt <= HELD_NAVIGATION_RESUME_MS ? this.resumeUrl : undefined;
      const target = resume ?? withScopeSlash(current);
      // Sem destino guardado (ou guardado há tempo demais), recarrega o endereço atual; se ele for a raiz de um módulo sem a
      // barra final, vai para a forma com barra, que fica dentro do escopo do app instalado.
      if (differsOnlyInFragment(current, target)) {
        // Atribuir um endereço com fragmento sobre a mesma página só rola até ele: nada carrega.
        if (target !== current) win.history.replaceState(win.history.state, '', target);
        location.reload();
      } else if (resume || target !== current) location.assign(target);
      else location.reload();
    } catch {
      // Só mostra erro se o recarregamento em si falhou; senão o toque sempre termina numa página nova.
      if (this.win) removeKey(this.win, UPDATE_REFRESHING_KEY);
      this.reloading = false;
      this.applying = false;
      this.applyingUpdate.set(false);
      this.updateError.set(true);
      // A recarga falhou depois de o registro ter sido desfeito: sem worker o app não abre offline, então registra de novo.
      if (this.win && this.enabled && !this.registration) void this.register(this.win);
    }
  }
}
