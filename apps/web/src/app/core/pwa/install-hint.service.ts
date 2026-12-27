import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { PreferencesApi } from '../modules/preferences-api';
import {
  isAndroid,
  iosBrowser,
  isIos,
  isMobileDevice,
  isStandalone,
  readInstallEnv,
} from './install-env';
import { InstallHintAccountMemory } from './install-hint-account-memory';
import { InstallScope, mergeMemory } from './install-hint-memory';
import { readNativeShell } from '../native/native-shell';
import {
  INSTALL_ENV,
  INSTALL_HINT_SESSION_KEY,
  INSTALL_HINT_SNOOZE_MS,
  INSTALL_OFFER_WAIT_MS,
  INSTALL_NAVIGATE,
  isStartPath,
  newIntentToken,
  readSessionShown,
  scopeOfPath,
} from './install-hint-helpers';
import { queryInstalledRelated, readWindowScope } from './install-hint-identity';
import {
  INSTALL_INTENT_KEY,
  INSTALL_MARKER_PARAM,
  InstallPromptCapture,
} from './install-prompt-capture';

export { INSTALL_HINT_KEY, installHintKey } from './install-hint-memory';
export type { InstallScope } from './install-hint-memory';
export { INSTALL_INTENT_KEY, INSTALL_MARKER_PARAM } from './install-prompt-capture';
export {
  APP_LAUNCH_PARAM,
  INSTALL_ENV,
  INSTALL_HINT_SESSION_KEY,
  INSTALL_HINT_SNOOZE_MS,
  INSTALL_HINT_SYNC_TIMEOUT_MS,
  INSTALL_OFFER_WAIT_MS,
  INSTALL_NAVIGATE,
} from './install-hint-helpers';

/**
 * Como a pessoa instala neste aparelho agora: `none` não há o que oferecer (já instalado, computador sem instalação
 * pelo navegador, ou navegador sem suporte) · `native` o navegador entregou o pedido de instalação (Chromium) ·
 * `ios-safari` Compartilhar > Adicionar à Tela de Início no Safari · `ios-other` o mesmo no Chrome, no Edge ou no
 * Firefox do iPhone (iOS 16.4 ou mais novo) · `ios-in-app` o app está dentro de outro (Instagram, Facebook...), que
 * não tem essa opção: o primeiro passo é abrir no Safari.
 */
export type InstallMode =
  'none' | 'native' | 'android-manual' | 'ios-safari' | 'ios-other' | 'ios-in-app';

/**
 * Resultado de pedir a instalação nativa. `unavailable`: não havia pedido guardado, ou o navegador o recusou.
 * `reloading`: o pedido guardado é de outro app (o documento abriu com o manifest de outro escopo); a página está
 * sendo recarregada na raiz do módulo certo e a folha reabre lá.
 */
type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable' | 'reloading';

/**
 * Ajuda a pessoa a pôr o app na tela de início. O iOS nunca dispara `beforeinstallprompt` nem mostra faixa de
 * instalação (MDN: "This is not supported on iOS"), e o Chromium só entrega o pedido uma vez por carga da página:
 * por isso o serviço precisa existir desde a inicialização (`start()`, chamado por um inicializador do app) e
 * guardar o evento antes de qualquer tela ficar pronta.
 *
 * Aqui só há decisão e memória; quem mostra é a folha (`InstallHintSheet`) e quem a abre sozinha é `InstallHint`.
 */
@Injectable({ providedIn: 'root' })
export class InstallHintService {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly capture = inject(InstallPromptCapture);
  private readonly env = inject(INSTALL_ENV);
  private started = false;
  private teardown: (() => void) | null = null;

  // Alguns consumidores isolados da dica não precisam de rotas; na aplicação o Router sempre está presente.
  private readonly router = inject(Router, { optional: true });
  private readonly navigate = inject(INSTALL_NAVIGATE);
  // Sem HttpClient (teste isolado) toda chamada falha, e a resposta fica só no aparelho.
  private readonly answers = new InstallHintAccountMemory(inject(PreferencesApi));
  /** Quem hospeda a folha espera isto ser a conta da sessão antes de abrir sozinha, para não perguntar o que a conta já sabe. */
  readonly syncedFor = this.answers.syncedFor;

  /**
   * De qual app é este documento: o escopo do endereço com que ele foi CARREGADO (o servidor escolhe o manifest pelo
   * primeiro segmento). O Chromium só avalia a instalabilidade e entrega `beforeinstallprompt` nessa carga; trocar o
   * `<link rel="manifest">` depois não refaz a conta. Então o pedido guardado vale para este escopo, mesmo que a
   * navegação interna já tenha levado a outro módulo.
   */
  private readonly loadScope: InstallScope = scopeOfPath(this.win?.location.pathname ?? '/');
  /** Identidade desta janela: ver `readWindowScope`. */
  private readonly windowScope: InstallScope | null = readWindowScope(
    this.win,
    this.env,
    this.loadScope,
  );
  /** O escopo da tela aberta agora (muda com a navegação interna sem recarregar). */
  private readonly scope = signal<InstallScope>(this.loadScope);
  /** O app da tela aberta agora, para quem precisa dizer de qual módulo é o atalho. */
  readonly screenScope = this.scope.asReadonly();
  /** Escopos em que a pessoa confirmou, nesta página, que o app já está instalado. */
  private readonly ackedScopes = signal<ReadonlySet<InstallScope>>(new Set());
  /** Uma carga pedida para instalar (marcador no endereço): a folha deve abrir assim que o pedido chegar. */
  private readonly offerOnLoad = signal(false);
  private offerTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly standalone = signal(isStandalone(this.env));
  /** Resultado verificável do Chrome Android para o manifest deste documento. */
  private readonly installedRelated = signal<boolean | null>(null);
  /** A memória do escopo aberto. */
  private readonly memory = computed(() => this.answers.recall(this.scope()));
  /**
   * A tela aberta é de outro app que não o do documento carregado: o pedido guardado (se houver) é do app errado e a
   * instalação só dá certo depois de uma carga completa no escopo certo.
   */
  private readonly crossScope = computed(() => this.scope() !== this.loadScope);
  /**
   * A folha automática já abriu nesta sessão (em qualquer app): não repete ao recarregar nem ao trocar de módulo. Fica na
   * sessão do navegador e, sem ela (armazenamento bloqueado), pelo menos nesta página.
   */
  private readonly autoShown = signal(readSessionShown(this.win));
  /** Quantas telas pediram para a folha automática esperar (o treino ao vivo, por exemplo). */
  private readonly holds = signal(0);
  private readonly _sheet = signal<'auto' | 'manual' | null>(null);

  /** Celular ou tablet: só neles a folha abre sozinha; nas linhas de Ajustes e Personalizar vale em qualquer um. */
  readonly mobile = isMobileDevice(this.env);
  /** A tela de outro módulo abriu na janela instalada do UniOver geral. */
  readonly foreignAppWindow = computed(
    () =>
      this.standalone() &&
      (this.crossScope() || (this.windowScope !== null && this.windowScope !== this.scope())),
  );

  /** No navegador do Android há o app para baixar (`/instalar`); numa janela já instalada, não se oferece outro. */
  readonly offersApp = computed(() => isAndroid(this.env) && !this.standalone());

  readonly mode = computed<InstallMode>(() => {
    // The app shell is the installed app: no module or pending browser prompt has anything to offer there.
    if (
      readNativeShell(this.env.userAgent) !== null ||
      this.ackedScopes().has(this.scope()) ||
      (this.installedRelated() === true && !this.crossScope())
    )
      return 'none';
    // `display-mode` descreve a janela, não o manifest da tela: o PWA geral pode abrir /treino/.
    // Em janelas antigas sem marcador, só a consulta ao Chrome pode resolver a identidade com segurança.
    if (this.standalone() && this.windowScope !== null && this.windowScope === this.scope())
      return 'none';
    if (
      this.standalone() &&
      this.windowScope === null &&
      !this.crossScope() &&
      this.installedRelated() !== false
    )
      return 'none';
    if (this.foreignAppWindow()) {
      if (isAndroid(this.env)) return 'android-manual';
      if (isIos(this.env)) return 'ios-in-app';
    }
    if (this.crossScope()) {
      // Fora do iOS (que instala pelo Compartilhar e lê o manifest na hora), o botão "Instalar" faz a carga completa
      // no escopo certo. Sem pedido guardado e fora do Android (computador com o app geral já instalado, por
      // exemplo) não há como oferecer nada com segurança.
      if (!isIos(this.env) && (this.capture.promptEvent() || isAndroid(this.env))) return 'native';
    } else if (this.capture.promptEvent()) return 'native';
    if (isAndroid(this.env)) return 'android-manual';
    if (!isIos(this.env)) return 'none';
    switch (iosBrowser(this.env)) {
      case 'safari':
        return 'ios-safari';
      case 'in-app':
        return 'ios-in-app';
      default:
        return 'ios-other';
    }
  });

  /**
   * O app roda dentro de um navegador do iPhone/iPad, e não a partir da tela de início (Safari, outro navegador ou um
   * app com navegador embutido). É onde o iOS apaga os dados do site depois de 7 dias sem uso: instalado, ele os poupa.
   */
  readonly iosNotInstalled = computed(() => {
    const mode = this.mode();
    return mode === 'ios-safari' || mode === 'ios-other' || mode === 'ios-in-app';
  });

  /** A folha aberta, e por quem: `auto` (sozinha, respeita "Agora não") ou `manual` (a pessoa tocou numa linha). */
  readonly sheet = this._sheet.asReadonly();

  /** Alguma tela pediu que a folha automática espere (`holdAuto`). */
  readonly autoHeld = computed(() => this.holds() > 0);

  /**
   * Se a folha pode abrir sozinha: há o que oferecer, é um celular, o app NÃO está aberto como instalado (nem o geral nem
   * o de um módulo: dentro do atalho da tela de início ela nunca abre sozinha), a pessoa não disse "nunca" nem "já
   * instalei" para o app da tela, ela ainda não abriu nesta sessão (em app algum) e nenhuma tela pediu para esperar. Quem
   * hospeda a folha espera também a resposta da conta (`syncedFor`). Não olha o relógio: quem decide a hora é
   * `autoOpenAllowed`. Quando o pedido de espera termina, isto volta a ser verdadeiro e o prazo de abertura recomeça do
   * zero.
   */
  readonly autoEligible = computed(
    () =>
      this.mobile &&
      !this.standalone() &&
      this.mode() !== 'none' &&
      !this.memory().never &&
      !this.memory().installed &&
      !this.autoShown() &&
      !this.autoHeld(),
  );

  constructor() {
    // Janela instalada: grava (local e na conta) que este app está instalado. Com o marcador de lançamento sabemos qual
    // atalho abriu a janela; sem ele (o iOS reabre o endereço de quando o atalho foi criado) vale o app do documento só no
    // iOS (sem a consulta do Chrome para confirmar) e só se a janela abriu no endereço de partida desse app: um endereço
    // mais fundo pode ser um link dentro do atalho de outro app, e nesse caso nada se grava.
    if (this.standalone()) {
      const launchedAtStart = isStartPath(this.loadScope, this.win?.location.pathname ?? '/');
      const installedScope =
        this.windowScope ?? (isIos(this.env) && launchedAtStart ? this.loadScope : null);
      if (installedScope !== null) this.acknowledgeInstalled(installedScope);
    }
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Liga os ouvintes do navegador; pode ser chamado mais de uma vez. */
  start(): void {
    const win = this.win;
    this.capture.start();
    if (this.started || !win) return;
    this.started = true;
    void queryInstalledRelated(this.win, this.env, this.loadScope, (installed) => {
      this.installedRelated.set(installed);
      // Corrige memórias antigas gravadas ao abrir Treino dentro do PWA da raiz (depois de a conta ser casada).
      this.correctInstalledMemory();
    });

    // O marcador do endereço já foi lido e tirado cedo por `InstallPromptCapture`, antes do roteador.
    this.offerOnLoad.set(this.capture.requestedOnLoad());
    // O serviço carrega sob demanda: a navegação inicial pode já ter terminado antes deste ponto.
    if (this.router?.navigated) this.scope.set(scopeOfPath(this.router.url));

    // O app pode passar a rodar como instalado sem recarregar (a media query muda).
    const query = this.listenStandalone();
    // O escopo da tela segue a navegação interna; o do documento (`loadScope`) fica o da carga.
    const navigation = this.router?.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => this.scope.set(scopeOfPath(event.urlAfterRedirects)));
    const stopPrompt = this.capture.onPrompt(() => {
      if (this.offerOnLoad()) this.offerNow();
    });
    const stopInstalled = this.capture.onInstalled(() => this.acknowledgeInstalled(this.loadScope));
    // Carga pedida para instalar mas o navegador não entregou o pedido (já instalado, sem suporte): abre a folha
    // mesmo assim, que mostra o caminho manual ou nada, conforme o modo.
    if (this.offerOnLoad()) {
      if (this.capture.promptEvent()) this.offerNow();
      else this.offerTimer = setTimeout(() => this.offerNow(), INSTALL_OFFER_WAIT_MS);
    }
    this.teardown = () => {
      query?.();
      navigation?.unsubscribe();
      stopPrompt();
      stopInstalled();
      clearTimeout(this.offerTimer);
    };
  }

  private offerNow(): void {
    if (!this.offerOnLoad()) return;
    this.offerOnLoad.set(false);
    clearTimeout(this.offerTimer);
    this.open();
  }

  private stop(): void {
    this.teardown?.();
    this.teardown = null;
    this.started = false;
  }

  private listenStandalone(): (() => void) | null {
    try {
      const mql = this.win?.matchMedia?.('(display-mode: standalone)');
      if (!mql?.addEventListener) return null;
      const onChange = () => {
        if (!mql.matches) return;
        // Virou app instalado sem recarregar: a folha automática para já, saiba-se ou não qual atalho abriu a janela.
        this.standalone.set(true);
        if (this.windowScope !== null) this.acknowledgeInstalled(this.windowScope);
      };
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    } catch {
      return null;
    }
  }

  /**
   * Hora de abrir sozinha: `autoEligible`, a janela de fato fora do app instalado (relida agora, não a do início) e o
   * último "Agora não" ou abertura fora dos 30 dias. Separada do signal porque depende do relógio e do navegador, que não
   * são reativos.
   */
  autoOpenAllowed(now: number = Date.now()): boolean {
    if (!this.autoEligible()) return false;
    if (isStandalone(readInstallEnv(this.win))) return false;
    const dismissedAt = this.answers.lastDismissedAt();
    if (dismissedAt === undefined) return true;
    // Relógio que andou para trás: na dúvida, não insiste.
    return now - dismissedAt >= INSTALL_HINT_SNOOZE_MS;
  }

  /**
   * Pede que a folha NÃO abra sozinha enquanto a tela precisar da atenção inteira (o treino ao vivo: um aviso no meio de
   * uma série atrapalha mais que ajuda). Devolve a função que solta o pedido; chamá-la de novo não faz nada. A folha pedida
   * pela pessoa (`open`) não é afetada.
   */
  holdAuto(): () => void {
    let released = false;
    this.holds.update((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      this.holds.update((count) => Math.max(0, count - 1));
    };
  }

  private markShown(): void {
    this.autoShown.set(true);
    try {
      this.win?.sessionStorage?.setItem(INSTALL_HINT_SESSION_KEY, '1');
    } catch {
      // Sem armazenamento na sessão: vale só nesta página.
    }
  }

  /**
   * Abre a folha sozinha. Conta como mostrada na sessão e como respondida: grava já o "Agora não", para que fechar o app, o
   * iOS matar a página ou uma atualização recarregá-la com a folha aberta não faça ela voltar na carga seguinte.
   */
  openAuto(now: number = Date.now()): void {
    if (this._sheet() !== null) return;
    this.markShown();
    this.answers.remember(this.scope(), { ...this.memory(), dismissedAt: now });
    this._sheet.set('auto');
  }

  /**
   * A pessoa tocou numa linha ("Adicionar à tela de início"): abre sempre, sem olhar "Agora não" nem "nunca". Conta
   * como vista: ao fechar, a folha automática não pode aparecer logo atrás dela.
   */
  open(): void {
    if (this.mode() === 'none' || this._sheet() !== null) return;
    this.markShown();
    this._sheet.set('manual');
  }

  /** A folha terminou de sair. */
  closeSheet(): void {
    this._sheet.set(null);
  }

  /** "Agora não" (ou Esc): não volta sozinha por 30 dias. */
  dismiss(now: number = Date.now()): void {
    this.answers.remember(this.scope(), { ...this.memory(), dismissedAt: now });
  }

  /** "Não mostrar de novo": a folha nunca mais abre sozinha (as linhas de Ajustes e Personalizar continuam). */
  never(): void {
    this.answers.remember(this.scope(), { ...this.memory(), never: true });
  }

  /**
   * O app foi instalado ou a instalação foi aceita: não oferece a dica automática deste app neste aparelho. Sem
   * argumento vale o app da tela aberta (a pessoa disse "já instalei"); os sinais do navegador passam o do documento.
   */
  acknowledgeInstalled(scope: InstallScope = this.scope()): void {
    if (scope === this.loadScope) {
      // O pedido guardado e o modo `standalone` são do app do documento.
      this.standalone.set(true);
      this.capture.promptEvent.set(null);
    }
    this.ackedScopes.update((acked) => new Set(acked).add(scope));
    this.answers.remember(scope, mergeMemory(this.answers.recall(scope), { installed: true }));
  }

  /**
   * Pede a instalação nativa. Só existe no modo `native`; o pedido do navegador vale uma vez. Se o documento foi
   * carregado com o manifest de outro app, o pedido guardado instalaria o app errado: recarrega a página inteira na raiz
   * do escopo da tela (com o marcador) e a folha reabre lá, com o pedido certo.
   */
  async prompt(): Promise<InstallOutcome> {
    if (this.crossScope()) return this.reloadIntoScope();
    const event = this.capture.promptEvent();
    if (!event) return 'unavailable';
    // O pedido só pode ser usado uma vez: o navegador entrega outro quando achar que cabe.
    this.capture.promptEvent.set(null);
    try {
      await event.prompt();
      const { outcome } = await event.userChoice;
      if (outcome === 'dismissed') this.dismiss();
      else this.acknowledgeInstalled(this.loadScope);
      return outcome;
    } catch {
      return 'unavailable';
    }
  }

  private reloadIntoScope(): InstallOutcome {
    const win = this.win;
    if (!win) return 'unavailable';
    const scope = this.scope();
    const token = newIntentToken();
    try {
      win.sessionStorage.setItem(INSTALL_INTENT_KEY, token);
    } catch {
      // Sem armazenamento na sessão: a recarga acontece, mas a folha não reabre sozinha depois dela.
    }
    // Módulo: a raiz dele (`/treino/`). Raiz do UniOver: o endereço atual por inteiro (a tela aberta é um Ajuste, por
    // exemplo), que não deve jogar a pessoa de volta no início nem perder busca e fragmento.
    const url = new URL(scope === 'root' ? win.location.href : `/${scope}/`, win.location.origin);
    url.searchParams.set(INSTALL_MARKER_PARAM, token);
    this.navigate(`${url.pathname}${url.search}${url.hash}`);
    return 'reloading';
  }

  /** Casa a memória do aparelho com a da conta: ver `InstallHintAccountMemory.syncAccount`. */
  syncAccount(accountId: string, isCurrent: () => boolean = () => true): Promise<void> {
    return this.answers.syncAccount(accountId, isCurrent, () => this.correctInstalledMemory());
  }

  /**
   * No Chrome Android o ID instalado do manifest vale mais que a memória: se ele diz que o app NÃO está instalado, o
   * "instalado" que o aparelho guardava (um Treino aberto dentro do PWA da raiz, por exemplo) sai. Roda quando a memória
   * da conta já é a lida e quando a consulta termina, o que vier por último.
   */
  private correctInstalledMemory(): void {
    if (this.installedRelated() !== false || this.answers.account() === null) return;
    if (this.ackedScopes().has(this.loadScope)) return;
    const old = this.answers.recall(this.loadScope);
    if (old.installed) this.answers.storeLocal(this.loadScope, { ...old, installed: undefined });
  }
}
