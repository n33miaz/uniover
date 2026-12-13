import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, InjectionToken, inject } from '@angular/core';
import { Router } from '@angular/router';
import { SCOPED_MODULE_SLUGS, ScopedModuleSlug } from '../modules/module-slugs';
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
 * conta quando a janela ficou fora de vista pelo menos este tempo. Um piscar mais curto (a janela de outro app por cima por
 * um instante) não muda a tela.
 */
export const MODULE_HOME_AFTER_HIDDEN_MS = new InjectionToken<number>(
  'MODULE_HOME_AFTER_HIDDEN_MS',
  { providedIn: 'root', factory: () => 1_000 },
);

/** O parâmetro que o `start_url` de cada manifest de módulo leva (`/tv/?uniover_app=tv`). */
export const MODULE_LAUNCH_PARAM = 'uniover_app';
/** Chave do `sessionStorage` (por janela, atravessa recargas): de qual módulo é o app instalado desta janela. */
export const LAUNCHED_MODULE_KEY = 'uniover.launch.module';

interface LaunchParams {
  readonly targetURL?: string;
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void;
}

function moduleOf(url: string | undefined | null, base: string): ScopedModuleSlug | null {
  if (!url) return null;
  try {
    const launched = new URL(url, base).searchParams.get(MODULE_LAUNCH_PARAM);
    return SCOPED_MODULE_SLUGS.find((slug) => slug === launched) ?? null;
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
 *
 * Nunca por cima de trabalho em curso (`UnsavedWork`: editor sujo, escrita em voo, treino aberto, fila enviando) e nunca
 * depois de a janela sair para escolher um arquivo ou foto (a escolha volta para a mesma tela). Só no app instalado
 * (`display-mode: standalone`) e só numa janela aberta pelo ícone de um módulo: o app principal e a aba do navegador não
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
  private hiddenAt: number | null = null;
  /** A janela saiu de vista para escolher um arquivo ou foto: a volta não muda a tela. */
  private pickingFile = false;

  start(): void {
    const win = this.win;
    if (this.started || !win || !this.enabled) return;
    this.started = true;
    this.rememberLaunch(moduleOf(win.location.href, win.location.href));

    const queue = (win as Window & { launchQueue?: LaunchQueue }).launchQueue;
    queue?.setConsumer((params) => {
      const slug = moduleOf(params.targetURL, win.location.href);
      if (!slug) return;
      this.rememberLaunch(slug);
      if (!this.unsaved.needsConfirmation()) this.goHome(slug);
    });

    const doc = win.document;
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') {
        this.hiddenAt = Date.now();
        return;
      }
      const since = this.hiddenAt;
      const picking = this.pickingFile;
      this.hiddenAt = null;
      this.pickingFile = false;
      if (since === null || picking || Date.now() - since < this.afterHiddenMs) return;
      if (!this.standalone(win) || this.unsaved.hasUnsaved()) return;
      const slug = this.launchedModule(win);
      if (slug) this.goHome(slug);
    };
    const onClick = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.('input[type="file"]')) this.pickingFile = true;
    };
    doc.addEventListener('visibilitychange', onVisibility);
    win.addEventListener('click', onClick, true);
    this.destroyRef.onDestroy(() => {
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('click', onClick, true);
    });
  }

  private goHome(slug: ScopedModuleSlug): void {
    const home = `/${slug}`;
    if (this.router.url.split(/[?#]/)[0] === home) return;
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
    try {
      if ((win.navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
      return win.matchMedia?.('(display-mode: standalone)').matches === true;
    } catch {
      return false;
    }
  }
}
