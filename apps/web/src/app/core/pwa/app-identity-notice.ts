import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { SCOPED_MODULE_SLUGS } from '../modules/module-slugs';
import { APP_IDENTITIES, AppKey } from './app-identity';
import {
  currentIsKnown,
  installedIsOutdated,
  oldInstallationIsGone,
  proofLasts,
} from './app-revision';
import { InstallEnvInput, isAndroid, isStandalone, readInstallEnv } from './install-env';
import { InstallPromptCapture } from './install-prompt-capture';
import { moduleScopeOf } from './module-head.service';

/**
 * A partir desta versão o Chrome deixou de perguntar sozinho pela troca de nome ou ícone do app instalado: a pergunta fica
 * no item "Revisar atualização do app" do menu (developer.chrome.com/blog/improvements-to-web-app-updates, Chrome 144).
 * Antes dela o navegador pergunta por conta própria e o aviso do app não aparece.
 */
export const APP_IDENTITY_MENU_MIN_CHROME = new InjectionToken<number>(
  'APP_IDENTITY_MENU_MIN_CHROME',
  { providedIn: 'root', factory: () => 144 },
);

/** Chave do `localStorage`, uma por app (`root`, `tv`, `treino`, `pc`): a identidade que o aparelho já viu. */
export const APP_IDENTITY_SEEN_PREFIX = 'uniover.app-identity.';
/** Chave do `sessionStorage` (por janela, atravessa recargas): de qual app instalado é esta janela. */
const WINDOW_APP_KEY = 'uniover.app-identity.window';
/** O parâmetro que o `start_url` de cada manifest leva (`/pc/?uniover_app=pc`). */
const LAUNCH_PARAM = 'uniover_app';

export type IdentityNoticePlatform = 'android';

interface IdentityNoticeInput {
  readonly standalone: boolean;
  readonly platform: IdentityNoticePlatform | 'other';
  /** Versão principal do Chrome no Android (`null`: outro navegador). */
  readonly chromeMajor: number | null;
  readonly minChrome: number;
  readonly current: string;
  /** A identidade já vista neste aparelho para este app (`null`: primeira abertura). */
  readonly seen: string | null;
}

/**
 * Qual aviso mostrar, ou `null`. Só no app instalado, só quando o nome ou o ícone mudou desde a última vez que o aparelho o
 * viu (a primeira abertura só registra). Só no Android, e onde o navegador não pergunta sozinho. No iPhone nunca: ver o nome e o
 * ícone novos ali custa remover o app, e a entrada na conta vai junto.
 */
export function identityNoticeFor(input: IdentityNoticeInput): IdentityNoticePlatform | null {
  if (!input.standalone || input.seen === null || input.seen === input.current) return null;
  if (input.platform !== 'android') return null;
  return input.chromeMajor === null || input.chromeMajor >= input.minChrome ? 'android' : null;
}

/**
 * O app de uma abertura pelo ícone: o parâmetro do `start_url` e a tela inicial do app precisam bater. Um endereço com o
 * parâmetro em outro lugar (um link copiado) não é a abertura pelo ícone.
 */
export function launchedAppOf(url: string): AppKey | null {
  try {
    const parsed = new URL(url);
    const launched = parsed.searchParams.get(LAUNCH_PARAM);
    if (launched === 'root') return parsed.pathname === '/' ? 'root' : null;
    const slug = SCOPED_MODULE_SLUGS.find((candidate) => candidate === launched);
    if (!slug) return null;
    return parsed.pathname === `/${slug}/` || parsed.pathname === `/${slug}` ? slug : null;
  } catch {
    return null;
  }
}

function chromeMajorOf(env: InstallEnvInput): number | null {
  const match = /\bChrome\/(\d+)/.exec(env.userAgent);
  return match ? Number(match[1]) : null;
}

/**
 * Aviso de uma vez quando o app instalado ganhou outro nome ou ícone. A página não instala nem reinstala o app: no
 * Android a troca é um toque no menu do próprio app; no iPhone não há aviso. O navegador relê o manifest ao abrir o app (o
 * service worker o busca na rede) e, onde pergunta sozinho, o aviso fica de fora.
 */
@Injectable({ providedIn: 'root' })
export class AppIdentityNotice {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly minChrome = inject(APP_IDENTITY_MENU_MIN_CHROME);
  private readonly capture = inject(InstallPromptCapture);
  private app: AppKey | null = null;

  /** The app of this window, when there is proof that it was installed with an older name or icon. Read again each time. */
  get outdatedApp(): AppKey | null {
    const { win, app } = this;
    return win && app && installedIsOutdated(win, app, null, proofLasts(win)) ? app : null;
  }

  /** The screen of an old installation (`OutdatedInstall`) covers the app: no other notice shows. */
  readonly locked = signal(false);
  /** O aviso a mostrar nesta janela (`null`: nenhum). */
  readonly pending = signal<IdentityNoticePlatform | null>(null);

  /** Chamado na inicialização. Nunca lança: sem armazenamento, nada aparece. */
  start(): void {
    const win = this.win;
    if (!win) return;
    try {
      const env = readInstallEnv(win);
      this.watchReplacement(win, isStandalone(env));
      if (!isStandalone(env)) return;
      const app = this.windowApp(win);
      if (!app) return;
      this.app = app;
      const launch = launchedAppOf(win.location.href) ? win.location.href : null;
      const knew = currentIsKnown(win, app);
      installedIsOutdated(win, app, launch, proofLasts(win));
      // The first opening of the current revision: on Android it comes with the new name and icon already accepted.
      if (isAndroid(env) && !knew && currentIsKnown(win, app)) return this.remember();
      const current = APP_IDENTITIES[app].identity;
      const seen = win.localStorage.getItem(APP_IDENTITY_SEEN_PREFIX + app);
      const notice = identityNoticeFor({
        standalone: true,
        platform: isAndroid(env) ? 'android' : 'other',
        chromeMajor: chromeMajorOf(env),
        minChrome: this.minChrome,
        current,
        seen,
      });
      // Primeira abertura, ou mudança que o próprio navegador oferece: só registra.
      if (notice === null && seen !== current) this.remember();
      this.pending.set(notice);
    } catch {
      this.pending.set(null);
    }
  }

  /**
   * What the browser tells about the installation ends the proof of an old one. Both events are about the manifest of the page:
   * the one it loaded with or, after moving to another module without a load, maybe the one of that module.
   */
  private watchReplacement(win: Window, standalone: boolean): void {
    const appOfPage = (): AppKey => moduleScopeOf(win.location.pathname) ?? 'root';
    const loaded = appOfPage();
    this.capture.onInstalled(() => {
      // In doubt both are free: missing an old installation is better than locking a new one.
      for (const app of new Set([loaded, appOfPage()])) oldInstallationIsGone(win, app, true);
    });
    if (standalone) return;
    this.capture.onPrompt(() => {
      if (appOfPage() === loaded) oldInstallationIsGone(win, loaded, false);
    });
  }

  /** A pessoa fechou o aviso: ele não volta para a mesma mudança. */
  dismiss(): void {
    this.remember();
    this.pending.set(null);
  }

  private remember(): void {
    const app = this.app;
    if (!app) return;
    try {
      this.win?.localStorage.setItem(APP_IDENTITY_SEEN_PREFIX + app, APP_IDENTITIES[app].identity);
    } catch {
      // Sem armazenamento o aviso pode voltar na próxima abertura.
    }
  }

  private windowApp(win: Window): AppKey | null {
    const launched = launchedAppOf(win.location.href);
    if (launched) {
      win.sessionStorage.setItem(WINDOW_APP_KEY, launched);
      return launched;
    }
    const saved = win.sessionStorage.getItem(WINDOW_APP_KEY);
    return saved === 'root' ? 'root' : (SCOPED_MODULE_SLUGS.find((slug) => slug === saved) ?? null);
  }
}
