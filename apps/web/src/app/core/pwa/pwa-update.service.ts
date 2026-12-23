import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  computed,
  inject,
  isDevMode,
  signal,
} from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { registerServiceWorker } from './register-sw';
import { withScopeSlash } from './scope-location.strategy';
import { askWorkerForOtherWindows } from './ask-worker-windows';
import { askWorkerServesShell } from './ask-worker-shell';
import { serverHasNewerPage } from './page-freshness';
import {
  OTHER_TABS_ANSWER_TIMEOUT_MS,
  answerTabBusyQueries,
  askOtherTabs,
  askOtherTabsInUse,
  askOtherTabsStrict,
} from './tab-busy';
import { UnsavedWork } from './unsaved-work';

/** Liga o service worker só fora do modo de desenvolvimento; os testes trocam este valor. */
export const PWA_ENABLED = new InjectionToken<boolean>('PWA_ENABLED', {
  providedIn: 'root',
  factory: () => !isDevMode(),
});

/** Quanto se espera a instalação de um worker novo quando nenhum estava esperando (a rede pode ser lenta). */
export const UPDATE_INSTALL_TIMEOUT_MS = 8_000;
/** Quanto se espera o worker novo assumir a página depois do pedido; passado isso, recarrega mesmo assim. */
export const UPDATE_ACTIVATE_TIMEOUT_MS = 8_000;
/** Limpar caches não pode segurar a atualização: passado este prazo, segue para a recarga. */
export const UPDATE_CACHE_CLEAR_TIMEOUT_MS = 3_000;
export const UPDATE_CHECK_THROTTLE_MS = 60_000;
/** Quanto a comparação da página aberta com a do servidor espera na entrada (o servidor pode estar acordando). */
export const OLD_PAGE_CHECK_TIMEOUT_MS = 8_000;
/** Uma busca que falhou (a rede ainda não voltou quando o app é reaberto) se repete depois deste tempo, com a aba à vista. */
export const UPDATE_CHECK_RETRY_MS = 5_000;
/** Com a aba à vista, a busca de versão nova se repete neste intervalo (a resposta é um 304 sem corpo quando nada mudou). */
export const UPDATE_POLL_MS = 60_000;
/**
 * Troca automática do worker novo (sem toque): liga e desliga a regra. Ligada, o worker que espera assume a página no
 * primeiro momento seguro (ver `PwaUpdateService.applyWhenIdle`); desligada, só o toque no aviso e a abertura a frio trocam.
 */
export const AUTO_APPLY_UPDATES = new InjectionToken<boolean>('AUTO_APPLY_UPDATES', {
  providedIn: 'root',
  factory: () => true,
});
/** Depois de uma troca automática, outra só vale passada esta janela: uma troca que não pega nunca vira laço de recarga. */
export const AUTO_APPLY_GUARD_MS = 2 * 60_000;
/**
 * Com a aba à vista numa tela só, o worker que espera é conferido de novo a cada intervalo destes (a troca não depende de
 * navegar nem de sair do app): assume no primeiro momento seguro.
 */
export const AUTO_APPLY_RETRY_MS = 3_000;
/** Com a aba à vista, a chegada e o intervalo acima só trocam depois de a pessoa ficar este tempo sem tocar nem rolar a tela. */
export const AUTO_APPLY_IDLE_MS = 10_000;
export const AUTO_APPLY_IDLE_WAIT_MS = new InjectionToken<number>('AUTO_APPLY_IDLE_WAIT_MS', {
  providedIn: 'root',
  factory: () => AUTO_APPLY_IDLE_MS,
});
/**
 * Uma navegação segurada por trabalho em curso abre sozinha quando o trabalho acaba, mas só até este tempo depois do toque.
 * Mais tarde, a recarga fica na tela atual: pular para uma tela tocada há minutos surpreenderia a pessoa.
 */
export const HELD_NAVIGATION_RESUME_MS = 60_000;
/** O que conta como a pessoa usando a tela (a rolagem de qualquer lista chega pela captura na janela). */
const USE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
/** Ligada, a troca automática só acontece na tela inicial (as outras telas esperam a volta a ela). Desligada por padrão. */
export const AUTO_APPLY_HOME_ONLY = new InjectionToken<boolean>('AUTO_APPLY_HOME_ONLY', {
  providedIn: 'root',
  factory: () => false,
});
/**
 * Chave do `localStorage` que devolve, neste aparelho, a regra antiga do aviso: a faixa "Nova versão disponível" com o botão,
 * a troca automática só com uma janela e sem trocar na chegada. Serve para diagnóstico e para os testes do caminho do toque;
 * ninguém a liga pelo app.
 */
export const UPDATE_TAP_NOTICE_KEY = 'uniover.update.tap-notice';

function tapNoticeRequested(): boolean {
  try {
    return globalThis.localStorage?.getItem(UPDATE_TAP_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Ligada, a troca automática só acontece com o app aberto numa janela só (a regra antiga). Desligada por padrão: no celular
 * cada app instalado do UniOver (o principal, o da TV, o do Treino) é uma janela que fica viva em segundo plano, e a regra
 * antiga deixava a versão nova esperando para sempre. Desligada, a troca pergunta às outras janelas se alguma tem trabalho em
 * curso: qualquer "ocupada" segura a troca; o silêncio (janela congelada em segundo plano) conta como livre, e essa janela,
 * ao voltar, recarrega sozinha com a tela limpa ou espera um momento seguro (`onControllerChange`).
 */
export const AUTO_APPLY_SINGLE_WINDOW_ONLY = new InjectionToken<boolean>(
  'AUTO_APPLY_SINGLE_WINDOW_ONLY',
  { providedIn: 'root', factory: () => tapNoticeRequested() },
);
/**
 * Ligada (padrão), o worker novo troca no instante em que chega, se o momento é seguro, com a aba à vista ou não: o mais
 * rápido possível. Desligada (a regra antiga), com a aba à vista a primeira conferência espera `AUTO_APPLY_RETRY_MS`.
 */
export const AUTO_APPLY_ON_ARRIVAL = new InjectionToken<boolean>('AUTO_APPLY_ON_ARRIVAL', {
  providedIn: 'root',
  factory: () => !tapNoticeRequested(),
});
/**
 * Ligada (padrão), abrir o app ou voltar a ele compara a página aberta com a do servidor e, se ela é velha, recarrega na hora,
 * sem esperar o worker novo baixar o precache inteiro (`reloadIfPageIsOld`).
 */
export const RELOAD_OLD_PAGE_ON_ENTRY = new InjectionToken<boolean>('RELOAD_OLD_PAGE_ON_ENTRY', {
  providedIn: 'root',
  factory: () => !tapNoticeRequested(),
});
/**
 * Ligada, a faixa de versão nova aparece (com o botão "Atualizar") enquanto a troca espera, e diz por que uma navegação não
 * aconteceu. Desligada por padrão: a atualização é totalmente automática e nunca aparece aviso nem diálogo de atualização.
 * Uma navegação que a casca velha não pôde fazer espera o trabalho em curso acabar e abre sozinha (`retryDeferred`).
 */
export const SHOW_UPDATE_NOTICE = new InjectionToken<boolean>('SHOW_UPDATE_NOTICE', {
  providedIn: 'root',
  factory: () => tapNoticeRequested(),
});
/**
 * Depois de uma atualização, quanto a casca nova tem para mostrar o primeiro conteúdo antes de recarregar de novo. Fica bem
 * acima da espera do guarda de entrada (3 s pela API, que pode estar acordando) mais o download dos pedaços da tela: uma rede
 * lenta não é defeito da casca, e recarregar não a acelera.
 */
export const FIRST_CONTENT_WATCHDOG_MS = 10_000;
/** A marca de "acabei de atualizar" só vale por este tempo (uma aba reaberta depois não é uma atualização). */
export const UPDATE_FLAG_MAX_AGE_MS = 60_000;
/** Depois de uma recuperação automática, outra só vale passada esta janela: nunca há laço de recarga. */
export const AUTO_RECOVERY_GUARD_MS = 60_000;
/**
 * Depois do `beforeunload`, uma falha de pedaço de código ainda pode ser só a navegação abortando a importação: a
 * recuperação espera este prazo pelo `pagehide` antes de valer (a saída pode ter sido desistida).
 */
export const LEAVING_GRACE_MS = 5000;
/** O toque espera, no máximo, este tempo as escritas em voo terminarem antes de recarregar (sem perguntar à pessoa). */
export const UPDATE_WRITES_WAIT_MS = 5_000;
const WRITES_POLL_MS = 100;

/** Por que o diálogo do toque abre: trabalho não salvo nesta aba, ou em outra aba aberta. */
export type UpdateConfirmation = 'mine' | 'other-tab';

/**
 * Como terminou uma tentativa de troca automática: `applied` (a troca começou), `in-use` (a pessoa a segura: tela em uso,
 * trabalho em curso, outra janela ocupada), `other` (nada a trocar, guarda de laço, janelas sem contagem) ou `busy` (outra
 * troca ou conferência em curso, nada decidido).
 */
type AutoApplyOutcome = 'applied' | 'in-use' | 'other' | 'busy';

/** Chaves do `sessionStorage` (por aba): a marca de atualização em curso e as guardas contra laço. */
export const UPDATE_REFRESHING_KEY = 'uniover.update.refreshing';
export const UPDATE_WATCHDOG_KEY = 'uniover.update.watchdog';
export const CHUNK_RECOVERY_KEY = 'uniover.update.chunk-recovery';
export const CONTROLLER_CHANGE_KEY = 'uniover.update.controller-change';
export const OLD_PAGE_KEY = 'uniover.update.old-page';
/**
 * Por aba de propósito (não `localStorage`): a troca de uma janela não segura a das outras. Fechar o navegador apaga a marca,
 * mas não abre laço: sem nenhuma janela aberta o worker esperando ativa sozinho, e a abertura a frio já nasce na versão nova.
 */
export const AUTO_APPLY_KEY = 'uniover.update.auto-apply';
/** Bloqueio compartilhado que cada aba segura enquanto vive: é como se sabe se há outra aba aberta. */
export const TAB_LOCK_NAME = 'uniover.tab';

/** Caches que a limpeza nunca apaga: o precache (a casca atual, para funcionar offline) e a arte dos exercícios. */
function isProtectedCache(name: string): boolean {
  return name.startsWith('workbox-precache') || name === 'exercise-art';
}

// O `sessionStorage` pode faltar ou lançar (modo privado, armazenamento bloqueado): tudo aqui degrada para "sem marca".
function readStamp(win: Window, key: string): number | null {
  try {
    const value = Number(win.sessionStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStamp(win: Window, key: string): void {
  try {
    win.sessionStorage.setItem(key, String(Date.now()));
  } catch {
    // Sem armazenamento a guarda não se lembra; o prazo e o `reloading` ainda limitam a recarga da própria página.
  }
}

function removeKey(win: Window, key: string): void {
  try {
    win.sessionStorage.removeItem(key);
  } catch {
    // Nada a limpar.
  }
}

function guardActive(win: Window, key: string, windowMs: number): boolean {
  const at = readStamp(win, key);
  return at !== null && Date.now() - at < windowMs;
}

/**
 * Cuida do ciclo de vida do service worker: registra, avisa quando há versão nova esperando e, quando o
 * usuário aceita, troca de verdade: espera o worker novo assumir a página, limpa os caches de execução que podem ter
 * conteúdo velho e só então recarrega, uma vez. O mesmo caminho serve para se recuperar de uma casca antiga que pede
 * um pedaço de código que já não existe (ver `chunk-error.ts`).
 *
 * Um worker novo ativa por três caminhos, todos com a tela limpa (`UnsavedWork`) e as outras abas conferidas:
 * - o toque no aviso (com confirmação se esta aba tem texto digitado, ver `applyUpdate`);
 * - o primeiro momento seguro depois de o worker chegar (`applyWhenIdle`): a próxima navegação concluída ou a aba indo para
 *   segundo plano, sem esperar a pessoa parar nem um intervalo mínimo; com trabalho em curso (editor sujo, escrita em voo,
 *   treino aberto, fila enviando) o aviso fica à vista e a troca espera;
 * - a próxima abertura a frio, que é do navegador: sem nenhuma aba aberta o worker que espera ativa sozinho (o worker nunca
 *   chama `skipWaiting` por conta própria, ver `sw.ts`).
 * Os caminhos de recuperação (pedaço ausente, primeira pintura atrasada, outra aba que trocou o worker) só recarregam esta
 * página com a tela limpa; havendo trabalho, adiam e deixam o aviso à vista até um momento seguro. Eles nunca ativam um worker
 * que espera, e o último recurso (desfazer registro e precache) só roda com uma única aba aberta.
 */
/** `target` tem fragmento e, fora dele, é o mesmo endereço de `current`. */
function differsOnlyInFragment(current: string, target: string): boolean {
  if (!target.includes('#')) return false;
  const page = (address: string): string => {
    const url = new URL(address, 'http://page.invalid');
    return `${url.pathname}${url.search}`;
  };
  return page(current) === page(target);
}

@Injectable({ providedIn: 'root' })
export class PwaUpdateService {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly enabled = inject(PWA_ENABLED);
  private readonly unsaved = inject(UnsavedWork);
  private readonly autoApply = inject(AUTO_APPLY_UPDATES);
  private readonly homeOnly = inject(AUTO_APPLY_HOME_ONLY);
  private readonly singleWindowOnly = inject(AUTO_APPLY_SINGLE_WINDOW_ONLY);
  private readonly showNotice = inject(SHOW_UPDATE_NOTICE);
  private readonly onArrival = inject(AUTO_APPLY_ON_ARRIVAL);
  private readonly reloadOldPage = inject(RELOAD_OLD_PAGE_ON_ENTRY);
  private readonly idleWaitMs = inject(AUTO_APPLY_IDLE_WAIT_MS);
  /** O último toque, tecla ou rolagem nesta aba (`null`: nenhum desde a abertura). */
  private lastUseAt: number | null = null;
  /** Conta os toques, teclas e rolagens: diz se a tela foi usada desde um instante, sem depender do relógio. */
  private useCount = 0;
  private autoApplyTimer: number | undefined;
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
  /** Recarga automática adiada por trabalho não salvo (`undefined`: nada adiado); a guarda de laço só é gravada quando ela acontece. */
  private deferred:
    { key: string; escalate: boolean; afterGuard?: boolean; whenIdle?: boolean } | undefined;
  /** Um pedaço de código falhou durante uma troca em curso; se ela terminar sem recarregar, a recuperação acontece depois. */
  private missedInSwap: { target: string | undefined } | undefined;
  private guardRetryTimer: number | undefined;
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
  private visibilityBound = false;
  /** Conferindo se é seguro trocar o worker sozinho (uma conferência por vez). */
  private autoApplying = false;
  /** Conta as trocas começadas (`proceed`): o resultado de uma conferência automática mais antiga que a troca é descartado. */
  private swapEpoch = 0;
  /** Navegações concluídas até agora: a primeira é a abertura do app, não um momento para trocar a casca. */
  private navigationsSeen = 0;
  /** A página já saiu de cena (`pagehide`): a pessoa está indo para outro endereço, então nenhuma recuperação a segura aqui. */
  private leaving = false;
  /**
   * Quando a saída começou (`beforeunload`, que pode ser desistida). Enquanto não vier `pagehide` nem `pageshow`, toda
   * falha de pedaço passa pela confirmação da casca velha; nos primeiros `LEAVING_GRACE_MS` ela ainda espera pelo `pagehide`.
   */
  private leavingSince: number | null = null;
  /**
   * A confirmação em andamento (uma só, compartilhada pelas falhas da mesma saída; a rota da última vale). Fica de pé
   * até o `pagehide`, o `pageshow` ou uma navegação concluída a derrubarem; quem a perdeu não age mais.
   */
  private grace: { target: string | undefined; timer: number | undefined } | undefined;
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
  /** O worker novo espera há mais de uma conferência porque a pessoa está usando o app (trabalho em curso ou tela em uso). */
  readonly waitingForUse = signal(false);
  /** A versão nova está pronta mas a pessoa a está segurando: usando a tela ou com trabalho em curso. */
  readonly updateHeldForUse = computed(
    () => this.waitingForUse() || this.navigationBlocked() || this.navigationHeld(),
  );
  /**
   * A faixa de atualização está à vista: com o aviso ligado (`SHOW_UPDATE_NOTICE`) sempre que há versão nova; no padrão só
   * enquanto a versão nova espera a pessoa terminar (`updateHeldForUse`). Com a tela parada a troca é automática e nada aparece.
   */
  readonly noticeVisible = computed(
    () => this.updateReady() && (this.showNotice || this.updateHeldForUse()),
  );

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
    this.destroyRef.onDestroy(() => navigations.unsubscribe());
    this.watchLeaving(win);
    const at = readStamp(win, UPDATE_REFRESHING_KEY);
    removeKey(win, UPDATE_REFRESHING_KEY);
    if (at !== null && Date.now() - at < UPDATE_FLAG_MAX_AGE_MS) {
      this.bootRefreshing.set(true);
      this.watchdogTimer = win.setTimeout(
        () => this.firstContentLate(win),
        FIRST_CONTENT_WATCHDOG_MS,
      );
    }
  }

  /**
   * Quando a pessoa sai da página (endereço novo, recarga), o navegador aborta os pedaços de código ainda em voo e eles
   * falham com a mesma mensagem de um arquivo que sumiu, antes mesmo do `pagehide` (o `beforeunload` vem primeiro). Isso
   * não é casca velha: recuperar nesse momento mandaria a página de volta ao endereço de antes e atropelaria a navegação
   * da pessoa. Se a página volta do cache de voltar/avançar (`persisted`), ela está viva de novo.
   */
  private watchLeaving(win: Window): void {
    const starting = () => (this.leavingSince = Date.now());
    const left = () => {
      this.leaving = true;
      this.cancelGrace();
    };
    const back = (event: Event) => {
      if (!(event as PageTransitionEvent).persisted) return;
      this.leaving = false;
      this.leavingSince = null;
      this.cancelGrace();
    };
    win.addEventListener('beforeunload', starting);
    win.addEventListener('pagehide', left);
    win.addEventListener('pageshow', back);
    this.destroyRef.onDestroy(() => {
      win.removeEventListener('beforeunload', starting);
      win.removeEventListener('pagehide', left);
      win.removeEventListener('pageshow', back);
      this.cancelGrace();
    });
  }

  private cancelGrace(): void {
    if (this.grace?.timer !== undefined) this.win?.clearTimeout(this.grace.timer);
    this.grace = undefined;
  }

  /**
   * Uma falha de pedaço com uma saída só começada (`beforeunload`): nos primeiros `LEAVING_GRACE_MS` espera o `pagehide`;
   * passado o prazo (ou se ele já passou), só recupera depois de confirmar com a rede que a casca está mesmo velha, para
   * uma saída lenta nunca ser atropelada. Várias falhas reaproveitam a mesma confirmação.
   */
  private confirmBeforeRecovering(win: Window, target: string | undefined): void {
    if (this.grace) {
      this.grace.target = target;
      return;
    }
    const grace = { target, timer: undefined as number | undefined };
    this.grace = grace;
    const run = () => {
      grace.timer = undefined;
      if (this.grace !== grace) return;
      const left = this.leavingGraceLeft();
      if (left > 0) {
        grace.timer = win.setTimeout(run, left);
        return;
      }
      void this.shellIsStale(win).then((stale) => {
        if (stale && this.grace === grace && !this.leaving) {
          this.grace = undefined;
          this.recoverNow(grace.target);
        } else if (this.grace === grace) {
          this.grace = undefined;
        }
      });
    };
    run();
  }

  /**
   * Confirma, com a rede, que a casca aberta é velha: algum script de módulo do HTML original (o nome dele carrega o hash
   * de todo o resto) já não existe no servidor. Barato (um HEAD por script, com prazo curto); sem resposta (sem rede,
   * prazo, erro do servidor, método recusado) não há confirmação e a página não recarrega: nunca por palpite.
   */
  private async shellIsStale(win: Window): Promise<boolean> {
    if (typeof win.fetch !== 'function' || this.bootScripts.length === 0) return false;
    const gone = async (src: string): Promise<boolean> => {
      try {
        const response = await win.fetch(src, { method: 'HEAD', cache: 'no-store' });
        if (response.status === 404 || response.status === 410) return true;
        // Servidor que devolve a página para qualquer endereço: um script que vira HTML também sumiu.
        return response.ok && (response.headers.get('content-type') ?? '').startsWith('text/html');
      } catch {
        return false;
      }
    };
    const verdict = await this.withTimeout(
      Promise.all(this.bootScripts.map(gone)).then((all) => all.some(Boolean)),
      UPDATE_CACHE_CLEAR_TIMEOUT_MS,
    );
    return verdict === true;
  }

  /** Chamado na inicialização do app; não bloqueia a primeira tela. */
  start(): void {
    const win = this.win;
    if (this.started || !win || !this.enabled) return;
    this.started = true;
    this.holdTabLock(win);
    this.destroyRef.onDestroy(() => {
      win.clearTimeout(this.autoApplyTimer);
      win.clearTimeout(this.guardRetryTimer);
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
    // e também a janela à vista em uso: a troca pedida por outra janela recarrega esta na hora (`onControllerChange`), então
    // vale para todas a mesma regra de esperar `AUTO_APPLY_IDLE_WAIT_MS` sem uso.
    this.destroyRef.onDestroy(
      answerTabBusyQueries(win, (strict) =>
        strict
          ? this.unsaved.hasUnsaved() || !this.screenIdle(win)
          : this.unsaved.needsConfirmation(),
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
      else void this.applyWhenIdle();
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

  /**
   * Troca automática do worker novo: sem toque, mas só num momento seguro e sem derrubar o uso. Chamada na próxima navegação
   * concluída (a primeira, a abertura do app, não vale), quando a aba sai de cena e, com `byTimer`, na chegada do worker e no
   * intervalo de conferência (esses dois, com a tela à vista, esperam a pessoa parar de usá-la). Só age se há um
   * worker esperando que é mais novo que o do comando e se: esta aba não tem trabalho em curso (editor sujo, escrita em voo,
   * treino aberto, fila enviando); nenhuma outra aba aberta tem (pergunta estrita pelo canal entre abas); e não houve outra troca
   * automática nos últimos `AUTO_APPLY_GUARD_MS` (uma troca que não pega nunca vira laço de recarga). Fora disso o aviso de
   * versão nova segue à vista para o toque. O resto é o caminho do toque (`proceed`): o worker assume a página, os caches de
   * execução saem e a página recarrega uma vez. Devolve o motivo (`AutoApplyOutcome`): só `in-use` diz que a pessoa segura a
   * troca.
   */
  private async applyWhenIdle(byTimer = false): Promise<AutoApplyOutcome> {
    const win = this.win;
    const registration = this.registration;
    if (!win || !registration || !this.autoApply || this.autoApplying) return 'busy';
    const blocker = this.autoApplyBlocker(win, registration);
    if (blocker !== null && blocker !== 'in-use') return blocker;
    if (blocker === 'in-use' || (byTimer && !this.screenIdle(win))) return 'in-use';
    this.autoApplying = true;
    try {
      // Pergunta estrita: cada outra janela aberta precisa dizer que está livre. Quantas existem vem do worker que vai ser
      // ativado (a lista autoritativa: enxerga até a janela de uma versão anterior, que não segura o bloqueio de abas); o
      // bloqueio só soma, nunca reduz. Sem a lista (worker que não responde, sem MessageChannel), sem canal, com silêncio de
      // alguma janela ou com "ocupada", não troca sozinho; o aviso fica à vista para o toque.
      if (this.singleWindowOnly) {
        const windows = registration.waiting
          ? await askWorkerForOtherWindows(win, registration.waiting)
          : null;
        // Sem a conta de janelas não dá para dizer que alguém usa o app: só não troca.
        if (windows === null) return 'other';
        const locks = await this.otherTabCount();
        // Só troca sozinho com o app aberto numa janela só: uma outra janela que respondeu "livre" pode começar um treino ou
        // uma edição entre a resposta e a ativação, e o worker novo a tomaria no meio.
        if (Math.max(windows, locks ?? 0) > 0) return 'in-use';
        if (await askOtherTabsStrict(win, 0)) return 'in-use';
      } else {
        // Com outras janelas: qualquer uma com trabalho em curso segura a troca; quantas há serve só para não esperar o
        // prazo inteiro quando todas já disseram "livre".
        const windows = registration.waiting
          ? await askWorkerForOtherWindows(win, registration.waiting)
          : null;
        const locks = await this.otherTabCount();
        const expected = Math.max(windows ?? 0, locks ?? 0);
        // Com a conta certa de que não há outra janela, não há a quem perguntar (nem prazo a esperar).
        const alone = (windows !== null || locks !== null) && expected === 0;
        if (!alone && (await askOtherTabsInUse(win, expected))) return 'in-use';
      }
      // A página seguiu usável durante a consulta: confere de novo logo antes de trocar (o trabalho e, pelo relógio, um toque,
      // tecla ou rolagem durante a consulta). Daqui até o `SKIP_WAITING` não há `await` (`proceed` -> `refreshByTap` ->
      // `takeOverNewWorker` com o worker já esperando): a conferência e o pedido de troca correm na mesma tarefa, então nenhum
      // toque, tecla ou pedido entra entre os dois.
      const late = this.autoApplyBlocker(win, registration);
      if (late !== null) return late;
      if (byTimer && !this.screenIdle(win)) return 'in-use';
      writeStamp(win, AUTO_APPLY_KEY);
      this.proceed(true);
      return 'applied';
    } finally {
      this.autoApplying = false;
    }
  }

  /**
   * Na abertura do app e na volta a ele: se o servidor já entrega outra página, recarrega na hora. O worker antigo busca a
   * página na rede (ver sw-navigation.ts), e o novo assume depois sem outra recarga. Só com a tela limpa: com trabalho em
   * curso a troca segue pelo worker (`applyWhenIdle`). Um toque ou uma rolagem não a seguram: a pessoa acabou de entrar e quem
   * usa a tela sem parar ficaria na versão antiga. Uma vez por `AUTO_APPLY_GUARD_MS`.
   */
  private async reloadIfPageIsOld(win: Window): Promise<void> {
    if (!this.reloadOldPage || !this.autoApply) return;
    const safe = () =>
      !this.destroyed &&
      !(this.applying || this.deciding || this.reloading || this.checking || this.leaving) &&
      !this.bootRefreshing() &&
      this.confirmingUpdate() === null &&
      win.navigator.serviceWorker?.controller != null &&
      !this.unsaved.hasUnsaved() &&
      (!this.homeOnly || this.onHomeScreen()) &&
      !guardActive(win, OLD_PAGE_KEY, AUTO_APPLY_GUARD_MS);
    if (!safe()) return;
    const paths = this.bootScripts.map((src) => new URL(src, win.location.href).pathname);
    if (!(await serverHasNewerPage(win, paths, OLD_PAGE_CHECK_TIMEOUT_MS))) return;
    if (!safe() || win.document.visibilityState !== 'visible') return;
    writeStamp(win, OLD_PAGE_KEY);
    this.reload();
  }

  /** A aba está fora de vista, ou à vista sem toque, tecla nem rolagem há pelo menos `AUTO_APPLY_IDLE_WAIT_MS`. */
  private screenIdle(win: Window): boolean {
    if (win.document.visibilityState !== 'visible') return true;
    const at = this.lastUseAt;
    return at === null || Date.now() - at >= this.idleWaitMs;
  }

  /** A tela inicial é a raiz do app (a query e o fragmento não contam). */
  private onHomeScreen(): boolean {
    return this.router.url.split(/[?#]/)[0] === '/';
  }

  /**
   * O que impede a troca automática agora, ou `null` se nada impede: `busy` (outra troca, conferência ou pergunta em curso),
   * `other` (nada a trocar, falha que só o toque repete, janela de guarda) ou `in-use` (trabalho em curso nesta aba, ou fora da
   * tela inicial com `AUTO_APPLY_HOME_ONLY`). A guarda vem antes do uso: com ela ativa a troca não acontece nem com a tela parada.
   */
  private autoApplyBlocker(
    win: Window,
    registration: ServiceWorkerRegistration,
  ): Exclude<AutoApplyOutcome, 'applied'> | null {
    if (this.destroyed) return 'other';
    if (this.applying || this.deciding || this.reloading || this.checking) return 'busy';
    if (this.bootRefreshing() || this.confirmingUpdate() !== null) return 'busy';
    // Com o aviso à vista, uma troca que já falhou nesta página só se repete pelo toque em "Tentar de Novo"; sem aviso não há
    // toque, então ela se repete sozinha passada a janela de guarda (`AUTO_APPLY_GUARD_MS`).
    if (this.updateError() && this.showNotice) return 'other';
    const waiting = registration.waiting;
    const controller = win.navigator.serviceWorker?.controller ?? null;
    // Sem worker no comando é a primeira instalação; com o próprio worker esperando no comando, ele é a versão atual.
    if (!waiting || controller === null || controller === waiting) return 'other';
    if (guardActive(win, AUTO_APPLY_KEY, AUTO_APPLY_GUARD_MS)) return 'other';
    if (this.unsaved.hasUnsaved()) return 'in-use';
    if (this.homeOnly && !this.onHomeScreen()) return 'in-use';
    return null;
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
    this.waitingForUse.set(false);
    this.swapEpoch++;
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
    this.cancelGrace();
    this.resumeUrl = undefined;
    this.missedInSwap = undefined;
    this.navigationBlocked.set(false);
    this.navigationHeld.set(false);
    void this.runDeferred();
    // A abertura do app não é um momento para trocar a casca: só as navegações seguintes.
    if (++this.navigationsSeen > 1) void this.applyWhenIdle();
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
    if (this.leaving) return true;
    if (this.leavingSince !== null) {
      this.confirmBeforeRecovering(win, target);
      return true;
    }
    return this.recoverNow(target);
  }

  /** A recuperação em si, já sem dúvida de que a página fica: guarda de laço, trabalho não salvo e recarga. */
  private recoverNow(target: string | undefined): boolean {
    if (this.leftToSwap(target)) return true;
    const win = this.win;
    if (!win) return false;
    // Uma recarga que só espera a guarda do deploy não adia a recuperação: o pedaço ausente já falhou e tem guarda própria.
    const waitingGuardOnly = this.deferred?.afterGuard === true;
    if (
      (this.deferred === undefined || waitingGuardOnly) &&
      guardActive(win, CHUNK_RECOVERY_KEY, AUTO_RECOVERY_GUARD_MS)
    )
      return false;
    this.rememberTarget(target);
    if (this.deferred !== undefined && !waitingGuardOnly) {
      // Outra tentativa de navegar, vinda da pessoa: é um momento seguro para conferir. Se ainda assim há trabalho, a
      // navegação não vai acontecer e o aviso diz por quê.
      void this.runDeferred().then(() => {
        if (this.deferred !== undefined) this.explainBlockedNavigation();
      });
      return true;
    }
    void this.reloadAutomatically(CHUNK_RECOVERY_KEY, false).then((started) => {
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
    if (!this.leaving) {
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

  /** Quanto falta dos primeiros `LEAVING_GRACE_MS` de uma saída começada (`beforeunload`), em que o `pagehide` ainda é esperado. */
  private leavingGraceLeft(): number {
    if (this.leavingSince === null) return 0;
    return Math.max(0, this.leavingSince + LEAVING_GRACE_MS - Date.now());
  }

  /** A primeira página real da casca nova apareceu: o esqueleto pode sair e o vigia da carga é desarmado. */
  markContentReady(): void {
    // O vigia adiou (outra aba aberta, trabalho não salvo) e o conteúdo apareceu mesmo assim: não há mais o que recuperar. O
    // adiamento cai, e o aviso cai com ele se foi só ele que o acendeu.
    if (this.deferred?.key === UPDATE_WATCHDOG_KEY) {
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
  private firstContentLate(win: Window): void {
    this.watchdogTimer = undefined;
    if (!this.bootRefreshing()) return;
    if (guardActive(win, UPDATE_WATCHDOG_KEY, AUTO_RECOVERY_GUARD_MS)) {
      this.bootRefreshing.set(false);
      return;
    }
    void this.reloadAutomatically(UPDATE_WATCHDOG_KEY, true).then((started) => {
      // Adiada: a tela volta para a pessoa enquanto espera um momento seguro.
      if (!started) this.bootRefreshing.set(false);
    });
  }

  /**
   * Um worker novo assumiu a página sem que esta aba o tivesse pedido (a pessoa tocou no aviso em outra aba, ou outra aba
   * abriu a frio): a casca desta aba é velha e o precache antigo já saiu, então o próximo pedaço de código vai falhar.
   * Recarrega já se a tela está limpa; senão deixa o aviso à vista e recarrega no próximo momento seguro. A primeira
   * instalação (sem controlador antes) não é troca.
   */
  private onControllerChange(win: Window): void {
    const wasControlled = this.controlled;
    this.controlled = win.navigator.serviceWorker.controller !== null;
    // O worker que esperava a pessoa assumiu (ou foi trocado): nada mais espera por ela; a recarga adiada tem o próprio aviso.
    if (!this.registration?.waiting) this.waitingForUse.set(false);
    if (!wasControlled || this.applying || this.reloading) return;
    if (guardActive(win, CONTROLLER_CHANGE_KEY, AUTO_RECOVERY_GUARD_MS)) {
      // Dois deploys seguidos: não recarrega de novo dentro da janela (nada de laço), mas a aba está com a casca velha e o
      // worker novo já está no comando (nada esperando para trocar): a recarga fica adiada e roda quando a guarda vence, num
      // momento seguro (tela limpa), sem depender do aviso.
      this.raiseForNewWorker();
      // Uma recarga já adiada por outro motivo (pedaço ausente, trabalho em curso) segue como está: ela não espera a guarda.
      // Uma que já esperava a guarda (outra troca dentro da mesma janela) continua esperando.
      const waitsForGuard = this.deferred === undefined || this.deferred.afterGuard === true;
      this.deferReload(win, CONTROLLER_CHANGE_KEY, false);
      if (waitsForGuard && this.deferred) this.deferred.afterGuard = true;
      this.scheduleGuardRetry(win);
      return;
    }
    // A swap whose wait expired, or one asked by another window, can take over while this screen is in use.
    if (!this.screenIdle(win)) {
      this.deferUntilIdle(win, CONTROLLER_CHANGE_KEY);
      return;
    }
    void this.reloadAutomatically(CONTROLLER_CHANGE_KEY, false);
  }

  /** Holds a reload while the screen is in use: it runs on the next navigation or once the screen has been idle. */
  private deferUntilIdle(win: Window, key: string): void {
    this.deferReload(win, key, false);
    if (this.deferred) this.deferred.whenIdle = true;
    this.armDeferredRetry(win, AUTO_APPLY_RETRY_MS);
  }

  /**
   * Recarga automática (sem toque). Só com a tela limpa: trabalho não salvo adia, e a guarda de laço (`key`) só é gravada
   * quando a recarga acontece. Nunca ativa um worker que espera (isso é do toque ou da próxima abertura a frio). O modo
   * `escalate` é o último recurso (desfazer o registro e apagar o precache, para a página vir da rede): só com esta aba limpa
   * e nenhuma outra aba aberta, porque desfazer o precache quebra os pedaços das outras. Devolve `true` se a recarga começou.
   */
  private async reloadAutomatically(key: string, escalate: boolean): Promise<boolean> {
    const win = this.win;
    if (!win || this.destroyed) return false;
    if (this.unsaved.hasUnsaved()) {
      this.deferReload(win, key, escalate);
      return false;
    }
    if (!escalate) {
      writeStamp(win, key);
      this.clearPendingReload();
      this.reload();
      return true;
    }
    this.checking = true;
    const others = await this.otherTabsMayBeOpen().finally(() => (this.checking = false));
    if (others || this.unsaved.hasUnsaved()) {
      this.deferReload(win, key, escalate, !this.unsaved.hasUnsaved());
      this.recoverMissed();
      return false;
    }
    writeStamp(win, key);
    this.clearPendingReload();
    // Agora é de verdade: o esqueleto só entra daqui em diante.
    this.applying = true;
    this.applyingUpdate.set(true);
    await this.clearRuntimeCaches();
    await this.dropStaleWorker();
    this.reload();
    return true;
  }

  /**
   * Deixa o aviso de versão nova à vista e guarda de onde veio a recarga (a guarda de laço `key` e se é o último recurso).
   * A recarga adiada confere nos momentos seguros (navegação concluída, nova tentativa de navegar, volta à aba), nunca no meio
   * de uma digitação. Só a que espera a guarda de laço, outra aba aberta ou a tela parar de ser usada tem relógio
   * (`retryDeferred`): nada que a pessoa faça a destrava, e o aviso fica escondido por padrão. Nada disso liga o esqueleto.
   */
  private deferReload(win: Window, key: string, escalate: boolean, heldByTabs = false): void {
    // Se o aviso só aparece por causa deste adiamento, ele sai junto com o adiamento.
    if (!this.updateReady()) this.noticeFromDeferral = true;
    this.updateReady.set(true);
    this.mandatoryReload.set(true);
    this.reloadHeldByTabs.set(heldByTabs);
    if (heldByTabs) this.armDeferredRetry(win, AUTO_APPLY_RETRY_MS);
    if (this.deferred !== undefined) {
      const { escalate: before, whenIdle } = this.deferred;
      this.deferred = { key, escalate: before || escalate, whenIdle };
      return;
    }
    this.deferred = { key, escalate };
    if (this.visibilityBound) return;
    this.visibilityBound = true;
    const onVisibility = () => {
      if (win.document.visibilityState === 'visible') void this.runDeferred();
    };
    win.document.addEventListener('visibilitychange', onVisibility);
    this.destroyRef.onDestroy(() =>
      win.document.removeEventListener('visibilitychange', onVisibility),
    );
  }

  /** Num momento seguro: se a tela está limpa, faz a recarga que estava adiada. */
  private async runDeferred(): Promise<void> {
    const deferred = this.deferred;
    if (!deferred || this.applying || this.checking || this.reloading) return;
    if (this.unsaved.hasUnsaved()) return;
    // Adiada por causa da guarda de laço: só roda depois que ela vence (o relógio de `scheduleGuardRetry` ou a próxima volta).
    if (
      deferred.afterGuard &&
      this.win &&
      guardActive(this.win, deferred.key, AUTO_RECOVERY_GUARD_MS)
    )
      return;
    this.deferred = undefined;
    await this.reloadAutomatically(deferred.key, deferred.escalate);
  }

  /** Tenta a recarga adiada de novo quando a janela da guarda de laço acaba. */
  private scheduleGuardRetry(win: Window): void {
    const at = readStamp(win, CONTROLLER_CHANGE_KEY) ?? Date.now();
    this.armDeferredRetry(win, Math.max(0, at + AUTO_RECOVERY_GUARD_MS - Date.now()) + 50);
  }

  /** Um só relógio armado para a nova tentativa da recarga adiada. */
  private armDeferredRetry(win: Window, wait: number): void {
    if (this.destroyed || this.guardRetryTimer !== undefined) return;
    this.guardRetryTimer = win.setTimeout(() => {
      this.guardRetryTimer = undefined;
      void this.retryDeferred(win);
    }, wait);
  }

  /**
   * Nova tentativa da recarga adiada que nenhum momento seguro destravaria sozinho: a que esperava a guarda de laço, outra
   * aba aberta ou a tela parar de ser usada, e a de uma navegação que não aconteceu (sem aviso, a pessoa não sabe que precisa tocar de novo). Com a tela à
   * vista, só depois de `AUTO_APPLY_IDLE_WAIT_MS` sem uso; enquanto o adiamento durar, confere de novo a cada
   * `AUTO_APPLY_RETRY_MS`.
   */
  private async retryDeferred(win: Window): Promise<void> {
    if (this.screenIdle(win)) await this.runDeferred();
    const deferred = this.deferred;
    if (!deferred || this.applying || this.reloading || this.leaving) return;
    if (
      deferred.afterGuard ||
      deferred.whenIdle ||
      this.reloadHeldByTabs() ||
      this.navigationHeld() ||
      this.navigationBlocked()
    )
      this.armDeferredRetry(win, AUTO_APPLY_RETRY_MS);
  }

  /** Um worker novo (ou uma troca de worker) acendeu o aviso: ele não depende mais de nenhum adiamento. */
  private raiseForNewWorker(): void {
    this.noticeFromDeferral = false;
    this.updateReady.set(true);
    // O worker novo troca já, se o momento é seguro (o mais rápido possível, com a aba à vista ou não); senão a conferência
    // se repete a cada `AUTO_APPLY_RETRY_MS` enquanto ele espera. Pela regra antiga, só a aba em segundo plano troca na hora.
    if (this.onArrival || this.win?.document.visibilityState === 'hidden')
      void this.tryAutoApply(false);
    this.scheduleAutoApply();
  }

  /** Uma tentativa de troca automática (a do relógio ou a da chegada), com o resultado guardado em `waitingForUse` (`noteAutoApplyOutcome`). */
  private async tryAutoApply(canLight = true): Promise<void> {
    const epoch = this.swapEpoch;
    const outcome = await this.applyWhenIdle(true);
    this.noteAutoApplyOutcome(outcome, epoch, canLight);
  }

  /**
   * Guarda se a pessoa segura o worker que espera, pelo fim de uma tentativa de troca automática (a do relógio ou a da chegada):
   * só o uso (tela, trabalho em curso, outra janela ocupada) acende o aviso; a guarda ou nada a trocar o apagam; uma
   * conferência que não chegou a decidir (`busy`) não muda nada, e a troca começada (`applied`) já o apagou. A tentativa da
   * chegada (`canLight` falso) só apaga: o aviso acende só depois de o worker esperar mais de uma conferência. Uma tentativa
   * que começou antes de uma troca (`epoch` diferente de `swapEpoch`, por exemplo um toque durante a consulta às outras
   * janelas) já não diz nada: a troca apagou o aviso e decide sozinha o que vem depois.
   */
  private noteAutoApplyOutcome(outcome: AutoApplyOutcome, epoch: number, canLight: boolean): void {
    if (epoch !== this.swapEpoch) return;
    if (outcome === 'in-use' && canLight)
      this.waitingForUse.set(Boolean(this.registration?.waiting) && !this.reloading);
    else if (outcome === 'other') this.waitingForUse.set(false);
  }

  private scheduleAutoApply(): void {
    const win = this.win;
    if (!win || this.destroyed || !this.autoApply || this.autoApplyTimer !== undefined) return;
    this.autoApplyTimer = win.setTimeout(() => {
      this.autoApplyTimer = undefined;
      const waiting = this.registration?.waiting;
      // Sem worker esperando, com a página saindo ou recarregando: para. Com o aviso à vista, uma troca já falha também para
      // (só o toque tenta de novo); sem aviso segue conferindo, e a janela de guarda espaça as tentativas.
      if (!waiting || this.leaving || this.reloading) {
        this.waitingForUse.set(false);
        return;
      }
      if (this.updateError() && this.showNotice) return;
      void this.tryAutoApply().finally(() => this.scheduleAutoApply());
    }, AUTO_APPLY_RETRY_MS);
  }

  /**
   * Depois de uma navegação que falhou com a recarga adiada: se a tela tem algo a salvar ou descartar, o aviso (quando ligado)
   * diz por quê, e a recarga para a tela pedida é tentada de novo a cada `AUTO_APPLY_RETRY_MS` até o trabalho acabar. Se só
   * há uma escrita em voo, não há nada a salvar: a recarga é tentada de novo quando ela terminar.
   */
  private explainBlockedNavigation(): void {
    if (this.win && this.deferred !== undefined)
      this.armDeferredRetry(this.win, AUTO_APPLY_RETRY_MS);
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
      void this.runDeferred();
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
      tookOver = await this.takeOverNewWorker();
    } catch {
      // Um tropeço aqui conta como "não assumiu": o último recurso abaixo decide.
    }
    // A página abriu pela rede já na versão do worker que acabou de assumir (ver sw-navigation.ts): recarregar só a
    // repetiria. Fica como está, sem esqueleto e sem segunda recarga; nada a adiar, então nenhum trabalho em curso corre risco.
    if (tookOver && (await this.newWorkerServesThisPage())) {
      this.finishWithoutReload();
      return;
    }
    // Sem toque, a tela seguiu usável durante a espera pelo worker: o que foi digitado nela, ou um toque, tecla ou rolagem
    // desde o começo da troca, a para antes de qualquer coisa ser desfeita (o worker antigo e o precache que abre o app sem
    // rede ficam). Com o worker novo no comando, a recarga fica adiada para o próximo momento seguro (tela limpa, navegação ou
    // tela parada); sem ele, o worker novo segue esperando e a troca automática tenta de novo depois da guarda. O toque numa
    // tela que não abriu não conta como uso: é a recarga que a abre.
    const usedMeanwhile = () =>
      this.win !== null &&
      this.useCount !== usesBefore &&
      this.missedInSwap?.target === undefined &&
      !this.screenIdle(this.win);
    const busyMeanwhile = () => automatic && (this.unsaved.hasUnsaved() || usedMeanwhile());
    const holdForUse = (newShellReady: boolean): void => {
      const used = usedMeanwhile();
      this.applying = false;
      if ((newShellReady || tookOverLate()) && this.win) {
        if (used) this.deferUntilIdle(this.win, AUTO_APPLY_KEY);
        else this.deferReload(this.win, AUTO_APPLY_KEY, false);
      }
      // O registro já saiu e a recarga ficou para depois: sem worker o app não abre offline, então registra de novo.
      if (this.win && this.enabled && !this.registration) void this.register(this.win);
      this.recoverMissed();
    };
    if (busyMeanwhile()) {
      holdForUse(tookOver);
      return;
    }
    await this.clearRuntimeCaches();
    let reloadReady = tookOver;
    if (!tookOver) {
      // Desfazer o registro e o precache quebra os pedaços das outras abas: só com uma aba aberta (ver `otherTabsMayBeOpen`).
      const others = await this.otherTabsMayBeOpen();
      const outcome = others
        ? this.pendingWorkerOutcome()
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

  /** O worker no comando guarda os scripts de módulo desta página (ela é da versão dele)? Sem resposta no prazo: não. */
  private async newWorkerServesThisPage(): Promise<boolean> {
    const win = this.win;
    const controller = win?.navigator.serviceWorker?.controller;
    if (!win || !controller || this.bootScripts.length === 0) return false;
    const paths = this.bootScripts.map((src) => new URL(src, win.location.href).pathname);
    return askWorkerServesShell(win, controller, paths);
  }

  /** A troca terminou sem recarga: a página já é a versão do worker novo. */
  private finishWithoutReload(): void {
    this.applying = false;
    this.applyingUpdate.set(false);
    this.noticeFromDeferral = false;
    this.updateReady.set(false);
    this.waitingForUse.set(false);
    this.cancelDeferral();
    this.recoverMissed();
  }

  /** Sem desfazer nada: há um worker mais novo esperando ou instalando (que a recarga não ativaria)? */
  private pendingWorkerOutcome(): 'kept' | 'nothing-newer' {
    const registration = this.registration;
    return registration && (registration.waiting || registration.installing)
      ? 'kept'
      : 'nothing-newer';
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
   * Faz o worker novo assumir a página. Com um worker esperando, pede a troca e espera o `controllerchange`; sem nenhum,
   * pede uma busca e espera a instalação. Cada espera tem prazo: se o worker não responde, devolve `false`. Um worker que
   * vira `redundant` no meio do pedido (outro deploy chegou e o substituiu) não é sucesso: o ciclo recomeça uma vez com o
   * que estiver esperando. Devolve `true` só quando a página passou a ser controlada pelo worker novo ou quando não há
   * nada mais novo para ativar.
   */
  private async takeOverNewWorker(): Promise<boolean> {
    const win = this.win;
    const registration = this.registration;
    if (!win || !registration) return true;
    const container = win.navigator.serviceWorker;
    const controllerBefore = container.controller;
    for (let attempt = 0; attempt < 2; attempt++) {
      const waiting =
        registration.waiting ??
        (await this.withTimeout(this.findNewWorker(registration), UPDATE_INSTALL_TIMEOUT_MS));
      // Sem nada instalado e nada instalando: não há versão mais nova. Instalando ainda, passado o prazo: não deu tempo.
      if (!waiting) return !registration.installing;
      // Os ouvintes entram antes da mensagem: o worker pode assumir antes de o `postMessage` voltar.
      const outcome = this.whenActivated(container, waiting);
      try {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      } catch {
        // O worker pode ter terminado entre a leitura e a mensagem; o prazo abaixo cobre.
      }
      const result = await this.withTimeout(outcome, UPDATE_ACTIVATE_TIMEOUT_MS);
      if (result === 'taken') return true;
      if (result === undefined) return false;
      // `redundant`: o substituto já pode ter assumido sozinho.
      if (container.controller !== controllerBefore) return true;
    }
    return false;
  }

  /** Pede a busca de uma versão nova e devolve o worker instalado, se houve um. */
  private async findNewWorker(
    registration: ServiceWorkerRegistration,
  ): Promise<ServiceWorker | undefined> {
    try {
      await registration.update();
    } catch {
      // Sem rede, sem versão nova: segue com o que houver.
    }
    if (registration.waiting) return registration.waiting;
    const installing = registration.installing;
    if (!installing) return undefined;
    return new Promise((resolve) => {
      const check = () => {
        if (installing.state === 'installed') resolve(registration.waiting ?? installing);
        else if (installing.state === 'redundant') resolve(undefined);
      };
      installing.addEventListener('statechange', check);
      check();
    });
  }

  /**
   * Resolve `taken` quando o worker passou a controlar a página (ou, o que dá no mesmo, terminou de ativar) e `redundant`
   * quando ele foi descartado antes disso (um worker mais novo o substituiu).
   */
  private whenActivated(
    container: ServiceWorkerContainer,
    worker: ServiceWorker,
  ): Promise<'taken' | 'redundant'> {
    return new Promise((resolve) => {
      const done = (outcome: 'taken' | 'redundant') => {
        container.removeEventListener('controllerchange', onControl);
        worker.removeEventListener('statechange', onState);
        resolve(outcome);
      };
      const onControl = () => done('taken');
      const onState = () => {
        if (worker.state === 'activated') done('taken');
        else if (worker.state === 'redundant') done('redundant');
      };
      container.addEventListener('controllerchange', onControl);
      worker.addEventListener('statechange', onState);
      onState();
    });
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

  /**
   * Apaga os caches de execução que podem guardar conteúdo velho. O precache (a casca nova, que o worker que acabou de
   * assumir acabou de montar) e a arte dos exercícios ficam, para o uso offline não se perder.
   */
  private async clearRuntimeCaches(): Promise<void> {
    await this.deleteCaches((name) => !isProtectedCache(name));
  }

  /** Apaga os caches que o filtro aceita, com prazo: a limpeza nunca segura a recarga e nunca lança. */
  private async deleteCaches(matches: (name: string) => boolean): Promise<void> {
    const storage = this.win?.caches;
    if (!storage) return;
    const clear = async () => {
      const names = await storage.keys();
      await Promise.all(names.filter(matches).map((name) => storage.delete(name)));
    };
    await this.withTimeout(clear(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
  }

  /**
   * Desfaz o worker que não largou a página, mas só com a rede de pé: sem rede o app precisa do worker (e do precache)
   * para abrir, então ali a recarga segue sob o worker antigo. A sonda usa `/health/`, que o worker não intercepta, para
   * saber se a rede responde de verdade. Só desregistrar não basta: o registro continua valendo para esta página até ela
   * fechar e a recarga ainda seria servida do precache antigo; sem o precache o worker busca a página na rede, e a
   * página nova registra o worker de novo (que remonta o precache).
   *
   * Devolve o que aconteceu: `dropped` (registro e precache desfeitos, a recarga vem da rede), `nothing-newer` (não há
   * worker mais novo, o atual é o certo) ou `kept` (há um mais novo, mas o antigo ficou: uma recarga devolveria a casca antiga).
   * `stillWanted` é conferido logo antes de desfazer o registro, na mesma tarefa: se não vale mais, nada é desfeito (`kept`).
   */
  private async dropStaleWorker(
    stillWanted: () => boolean = () => true,
  ): Promise<'dropped' | 'nothing-newer' | 'kept'> {
    const win = this.win;
    const registration = this.registration;
    if (!win || !registration) return 'nothing-newer';
    if (typeof win.fetch !== 'function') return 'kept';
    try {
      // Sem nenhum worker mais novo (esperando, instalando ou achado agora) não há o que desfazer: o worker atual é o certo e
      // o precache dele é o que abre o app sem rede.
      if (!(await this.newerWorkerExists(registration))) return 'nothing-newer';
      const reachable = await this.withTimeout(
        win
          .fetch('/health/version', { cache: 'no-store', credentials: 'same-origin' })
          .then((response) => response.ok)
          .catch(() => false),
        UPDATE_CACHE_CLEAR_TIMEOUT_MS,
      );
      if (!reachable || !stillWanted()) return 'kept';
      await this.withTimeout(registration.unregister(), UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      // Sem registro, `checkForUpdate` registra de novo (a recarga que segue também o faz).
      this.registration = undefined;
      await this.deleteCaches((name) => name.startsWith('workbox-precache'));
      return 'dropped';
    } catch {
      return 'kept';
    }
  }

  /** Há um worker esperando ou instalando, ou uma busca nova (`update()`) acabou de achar um. */
  private async newerWorkerExists(registration: ServiceWorkerRegistration): Promise<boolean> {
    if (registration.waiting || registration.installing) return true;
    await this.withTimeout(
      registration.update().catch(() => undefined),
      UPDATE_CACHE_CLEAR_TIMEOUT_MS,
    );
    return Boolean(registration.waiting || registration.installing);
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
