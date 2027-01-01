import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, InjectionToken, inject } from '@angular/core';
import { Router } from '@angular/router';
import { SCOPED_MODULE_SLUGS, ScopedModuleSlug } from '../modules/module-slugs';
import { isStandalone, readInstallEnv } from './install-env';
import { CONNECTOR_FILE, INSTALLER_FILE_PATH } from './installer-file';
import { UnsavedWork } from './unsaved-work';

/**
 * Liga a regra: no app instalado de um módulo (TV, Treino, PC), tocar no ícone dele leva sempre à tela inicial do módulo,
 * para onde quer que a pessoa tenha navegado antes. Ligada por padrão.
 */
export const MODULE_HOME_ON_RETURN = new InjectionToken<boolean>('MODULE_HOME_ON_RETURN', {
  providedIn: 'root',
  factory: () => true,
});

/**
 * No celular o toque no ícone de um app já aberto só traz a janela de volta (sem dizer à página que foi o ícone): a volta
 * conta quando a janela ficou fora de vista pelo menos este tempo (uma ausência longa, como uma abertura nova). Uma troca
 * curta de app (copiar um código do autenticador, um texto das notas, uma senha do gerenciador) volta para a mesma tela.
 * Por isso o padrão é de 5 min e não de 1 s: com 1 s, cada uma dessas trocas curtas levaria a pessoa para fora da tela.
 */
export const MODULE_HOME_AFTER_HIDDEN_MS = new InjectionToken<number>(
  'MODULE_HOME_AFTER_HIDDEN_MS',
  { providedIn: 'root', factory: () => 5 * 60_000 },
);

/**
 * Um toque num campo de arquivo só conta como "saiu para escolher um arquivo ou foto" se a janela sair de vista até este
 * tempo depois. Um seletor que abre por cima da página (sem esconder a janela) não fica valendo para uma saída mais tarde.
 */
export const MODULE_FILE_PICK_WINDOW_MS = new InjectionToken<number>('MODULE_FILE_PICK_WINDOW_MS', {
  providedIn: 'root',
  factory: () => 5_000,
});

/**
 * Telas em que a volta ao app nunca leva à tela inicial do módulo: entrada, redefinição de senha, convite e segurança da
 * conta. Ali a pessoa costuma sair para um gerenciador de senhas, um autenticador ou um bloco de notas e voltar para a mesma
 * tela (e o que ela guarda só na memória não volta).
 */
const MODULE_HOME_EXEMPT_ROUTES: readonly string[] = [
  '/entrar',
  '/recuperar-senha',
  '/redefinir-senha',
  '/convite',
  '/compras/convite',
  '/tv/convite',
  '/pc/convite',
  '/ajustes/seguranca',
];

/** O parâmetro que o `start_url` de cada manifest de módulo leva (`/tv/?uniover_app=tv`). */
const MODULE_LAUNCH_PARAM = 'uniover_app';
/** Chave do `sessionStorage` (por janela, atravessa recargas): de qual módulo é o app instalado desta janela. */
export const LAUNCHED_MODULE_KEY = 'uniover.launch.module';

interface LaunchParams {
  readonly targetURL?: string;
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void;
}

/**
 * O módulo de uma abertura pelo ícone: o parâmetro do `start_url` e o caminho dele (`/tv/`) precisam bater. Um endereço com o
 * parâmetro fora da tela inicial do módulo (`/?uniover_app=tv`, um link copiado) não é o ícone do módulo.
 */
function moduleOf(url: string | undefined | null, base: string): ScopedModuleSlug | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, base);
    const launched = parsed.searchParams.get(MODULE_LAUNCH_PARAM);
    const slug = SCOPED_MODULE_SLUGS.find((candidate) => candidate === launched);
    if (!slug) return null;
    return parsed.pathname === `/${slug}/` || parsed.pathname === `/${slug}` ? slug : null;
  } catch {
    return null;
  }
}

/**
 * Leva o app instalado de um módulo à tela inicial do módulo quando a pessoa toca no ícone dele com a janela já aberta.
 *
 * - Onde o navegador entrega a abertura pelo ícone (`launch_handler` `focus-existing` com `launchQueue`, no Chrome de
 *   computador), a janela recebe o endereço do `start_url` e o app navega para a tela inicial do módulo.
 * - No celular (Android e iOS) o toque no ícone só traz a janela de volta. Ali vale a volta da janela: se ela ficou fora de
 *   vista pelo menos `MODULE_HOME_AFTER_HIDDEN_MS`, o app vai para a tela inicial do módulo.
 * - Um link do site entregue pelo `launchQueue` que não é o ícone do módulo é aberto (`openLink`), nunca descartado: se o
 *   navegador recusar a janela nova, ele abre no próximo toque da pessoa.
 *
 * Nunca por cima de trabalho em curso (`UnsavedWork`: editor sujo, escrita em voo, treino aberto, fila enviando, segredo
 * só na memória, uso ao vivo), nunca nas telas de entrada e segurança (`MODULE_HOME_EXEMPT_ROUTES`) e nunca depois de a
 * janela sair para escolher um arquivo ou foto (a escolha volta para a mesma tela). Só no app instalado
 * (`isStandalone`) e só numa janela aberta pelo ícone de um módulo: o app principal e a aba do navegador não
 * mudam. A navegação é dentro do app (sem recarregar).
 */
@Injectable({ providedIn: 'root' })
export class ModuleLaunchHome {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly router = inject(Router);
  private readonly unsaved = inject(UnsavedWork);
  private readonly enabled = inject(MODULE_HOME_ON_RETURN);
  private readonly afterHiddenMs = inject(MODULE_HOME_AFTER_HIDDEN_MS);
  private readonly destroyRef = inject(DestroyRef);
  private started = false;
  private readonly filePickWindowMs = inject(MODULE_FILE_PICK_WINDOW_MS);
  private hiddenAt: number | null = null;
  /** Quando a pessoa tocou num campo de arquivo (`null`: nenhum toque pendente). */
  private fileClickAt: number | null = null;
  /** A janela saiu de vista para escolher um arquivo ou foto: a volta não muda a tela. */
  private pickingFile = false;
  /**
   * Links cuja janela nova o navegador recusou (sem um toque, ele pode bloquear o `window.open`). Só na memória: um deles pode
   * ser o de uma redefinição de senha.
   */
  private refusedLinks: string[] = [];

  start(): void {
    const win = this.win;
    if (this.started || !win) return;
    this.started = true;
    // Mesmo com a regra desligada: é o que distingue o ícone deste módulo de um link para outro.
    // A janela instalada guarda o módulo com que nasceu: um link que ela abriu pode ter deixado no endereço o ícone de outro.
    if (this.launchedModule(win) === null || !this.standalone(win))
      this.rememberLaunch(moduleOf(win.location.href, win.location.href));
    const onRetry = () => {
      if (this.refusedLinks.length > 0) setTimeout(() => this.retryLink(win));
    };
    win.addEventListener('click', onRetry, true);
    const stopHolding = this.unsaved.register(() => this.refusedLinks.length > 0, 'live');
    this.destroyRef.onDestroy(() => {
      win.removeEventListener('click', onRetry, true);
      stopHolding();
    });

    // Com `focus-existing` e escopo `/`, o navegador traz a janela aberta e entrega o endereço só aqui, sem navegar: o
    // ícone do próprio módulo segue a regra da tela inicial, e qualquer outro endereço (um link de redefinição de senha, de
    // convite, de outro módulo) é aberto, com ou sem a regra ligada (ADR 0038).
    const queue = (win as Window & { launchQueue?: LaunchQueue }).launchQueue;
    queue?.setConsumer((params) => {
      const slug = moduleOf(params.targetURL, win.location.href);
      const own = this.launchedModule(win);
      if (slug && (own === null || own === slug)) {
        this.rememberLaunch(slug);
        if (this.enabled && !this.hasWork()) this.goHome(slug);
        return;
      }
      this.openLink(win, params.targetURL);
    });
    if (!this.enabled) return;

    const doc = win.document;
    // A volta conta uma vez, venha ela pelo `visibilitychange` ou pelo `pageshow` de uma página restaurada do cache de
    // voltar/avançar (há navegadores que restauram sem mudar a visibilidade).
    const returned = () => {
      const since = this.hiddenAt;
      const picking = this.pickingFile;
      this.hiddenAt = null;
      this.pickingFile = false;
      if (since === null || picking || Date.now() - since < this.afterHiddenMs) return;
      if (!this.standalone(win) || this.hasWork()) return;
      const slug = this.launchedModule(win);
      if (slug) this.goHome(slug);
    };
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') {
        const now = Date.now();
        this.hiddenAt = now;
        // Só a saída logo depois do toque no campo de arquivo é a do seletor; um toque antigo não vale mais.
        const clickAt = this.fileClickAt;
        this.fileClickAt = null;
        this.pickingFile = clickAt !== null && now - clickAt <= this.filePickWindowMs;
        return;
      }
      returned();
    };
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted && doc.visibilityState !== 'hidden') returned();
    };
    const onClick = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.('input[type="file"]')) this.fileClickAt = Date.now();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    win.addEventListener('pageshow', onPageShow);
    win.addEventListener('click', onClick, true);
    this.destroyRef.onDestroy(() => {
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('pageshow', onPageShow);
      win.removeEventListener('click', onClick, true);
    });
  }

  /**
   * Abre um endereço do site que o app instalado capturou. Com a tela limpa, navega dentro desta janela; com trabalho em
   * curso, abre outra janela, para nada se perder; recusada a janela, o link fica guardado para o próximo toque. O endereço
   * que a janela já mostra (a abertura a frio por um link) e os de outra origem ficam como estão. O arquivo de instalação não
   * é uma tela: baixa daqui mesmo, sem mexer nela.
   */
  private openLink(win: Window, target: string | undefined): void {
    if (!target) return;
    let url: URL;
    try {
      url = new URL(target, win.location.href);
    } catch {
      return;
    }
    if (url.origin !== win.location.origin || url.href === win.location.href) return;
    if (INSTALLER_FILE_PATH.test(url.pathname)) {
      this.download(win.document, url.href);
    } else if (!this.hasWork()) {
      void this.router.navigateByUrl(`${url.pathname}${url.search}${url.hash}`);
    } else if (!this.openWindow(win, url.href)) {
      this.refusedLinks.push(url.href);
    }
  }

  private download(doc: Document, href: string): void {
    const anchor = doc.createElement('a');
    anchor.href = href;
    anchor.download = href.endsWith('.cmd') ? CONNECTOR_FILE : '';
    anchor.style.display = 'none';
    doc.body.append(anchor);
    anchor.click();
    anchor.remove();
  }

  /**
   * Abre numa janela nova; `false` se o navegador a recusou. Sem `noopener`: com ele o `window.open` devolve `null` mesmo quando
   * abre, e a recusa passaria despercebida. O que ele evitaria é desfeito aqui: a referência a esta janela e a cópia do
   * `sessionStorage` dela.
   */
  private openWindow(win: Window, href: string): boolean {
    const opened = win.open(href, '_blank');
    if (!opened) return false;
    opened.opener = null;
    try {
      opened.sessionStorage.clear();
    } catch {
      // Sem armazenamento não há cópia a limpar.
    }
    return true;
  }

  /**
   * Logo depois de um toque (que autoriza a janela nova, e cujo próprio efeito vem antes), tenta de novo o link mais antigo.
   * Recusado outra vez, ele abre aqui se o trabalho já acabou, ou segue guardado.
   */
  private retryLink(win: Window): void {
    const href = this.refusedLinks.shift();
    if (href && !this.openWindow(win, href)) this.openLink(win, href);
  }

  /** Há trabalho em curso além dos links guardados (que seguram a recarga, mas não a navegação dentro do app). */
  private hasWork(): boolean {
    const links = this.refusedLinks;
    this.refusedLinks = [];
    try {
      return this.unsaved.hasUnsaved();
    } finally {
      this.refusedLinks = links;
    }
  }

  private goHome(slug: ScopedModuleSlug): void {
    const home = `/${slug}`;
    const path = this.router.url.split(/[?#]/)[0];
    if (path === home) return;
    if (MODULE_HOME_EXEMPT_ROUTES.some((route) => path === route || path.startsWith(`${route}/`)))
      return;
    void this.router.navigateByUrl(home);
  }

  private rememberLaunch(slug: ScopedModuleSlug | null): void {
    if (!slug) return;
    try {
      this.win?.sessionStorage.setItem(LAUNCHED_MODULE_KEY, slug);
    } catch {
      // Sem armazenamento a janela só não se lembra depois de uma recarga.
    }
  }

  private launchedModule(win: Window): ScopedModuleSlug | null {
    try {
      const saved = win.sessionStorage.getItem(LAUNCHED_MODULE_KEY);
      return SCOPED_MODULE_SLUGS.find((slug) => slug === saved) ?? null;
    } catch {
      return null;
    }
  }

  private standalone(win: Window): boolean {
    return isStandalone(readInstallEnv(win));
  }
}
