import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  untracked,
  viewChild,
  ViewContainerRef,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { ModulePrefs } from '../modules/module-prefs';
import { ModulePreload } from '../preload/module-preload';
import { InstallHint } from '../pwa/install-hint';
import { TvPermissionHost } from '../tv-permission/tv-permission-host';
import { SessionState } from '../session/session-state';
import { UsageClosed } from '../usage/usage-closed';
import { TimedModule, UsageTime } from '../usage/usage-time';
import { AdminMark } from '../../shared/ui/admin-mark';
import { PageTopBar } from '../../shared/ui/page-top-bar';
import { TabBar } from '../../shared/ui/tab-bar/tab-bar';
import { TourHost } from '../../shared/ui/tour/tour-host';
import { TourLoaders } from '../../shared/ui/tour/tour-step';
import { ShellBack, collectShellData } from './route-data';

/** Para onde a seta leva por padrão: toda conta volta ao Início. */
const HOME_BACK: ShellBack = {
  link: '/',
  label: $localize`:@@shell.back-home-label:Voltar ao Início`,
};

/** O tour de cada área, pelo primeiro trecho do endereço; o arquivo só é buscado quando a pessoa chega nela. */
const TOURS: TourLoaders = {
  pc: () => import('../../modules/pc/tour/pc-tour').then((m) => m.PC_TOUR),
  tv: () => import('../../modules/tv/tour/tv-tour').then((m) => m.TV_TOUR),
  treino: () => import('../../modules/training/tour/training-tour').then((m) => m.TRAINING_TOUR),
  compras: () => import('../../modules/shopping/tour/shopping-tour').then((m) => m.SHOPPING_TOUR),
  videos: () => import('../../modules/videos/tour/videos-tour').then((m) => m.VIDEOS_TOUR),
  ar: () => import('../../modules/climate/tour/climate-tour').then((m) => m.CLIMATE_TOUR),
  aspirador: () => import('../../modules/vacuum/tour/vacuum-tour').then((m) => m.VACUUM_TOUR),
};

/** O módulo com tempo de uso em que este endereço está. */
function timedModuleOf(url: string): TimedModule | null {
  const area = /^\/(tv|pc)(?=[/?#]|$)/.exec(url)?.[1];
  return (area as TimedModule | undefined) ?? null;
}

/**
 * Casca de tela: na Início só o conteúdo; dentro de um módulo, cabeçalho com a seta de voltar ao Início e o
 * título, e a barra de abas embaixo. Quem decide é o `data` da rota (`title`, `tabs` e `back`). Hospeda também a
 * folha do atalho na tela de início (`app-install-hint`), que vale para dono e convidado.
 *
 * Toda conta tem a seta de volta ao Início. O botão de configurações existe só no topo da Início (dono e convidado):
 * nenhum módulo tem atalho para Ajustes.
 */
@Component({
  selector: 'app-shell',
  imports: [
    RouterOutlet,
    TabBar,
    InstallHint,
    TvPermissionHost,
    PageTopBar,
    AdminMark,
    TourHost,
    UsageClosed,
  ],
  template: `
    @if (data().shellStyle !== 'training' && data().title; as title) {
      <app-page-top-bar [title]="title" [backLabel]="lead().label" (back)="goBack()">
        @if (data().ownerOnly) {
          <app-admin-mark />
        }
      </app-page-top-bar>
    }
    <main
      [class.no-header]="!data().title"
      [class.training-main]="data().shellStyle === 'training'"
    >
      <div class="notices"><ng-container #familyNotices></ng-container></div>
      <!-- Com o tempo de uso no fim, o módulo sai (e para de pedir) e a tela que explica entra no lugar dele. -->
      @if (closed(); as closed) {
        @defer (on immediate) {
          <app-usage-closed [closed]="closed" />
        }
      } @else {
        <router-outlet />
      }
    </main>
    @if (tabs().length > 0 && !closed()) {
      <app-tab-bar class="tabs" [tabs]="tabs()" [variant]="data().shellStyle ?? 'default'" />
    }
    <!-- Fora do <main>: a folha do atalho na tela de início é diálogo (camada do topo) e nunca entra no layout. -->
    <app-install-hint />
    <!-- Antes de qualquer tela: a TV que esqueceu o UniOver pede o aceite numa folha modal (só se houver pendência). -->
    <app-tv-permission />
    <!-- O tour da área: só depois das folhas acima, e nunca por cima delas. -->
    <app-tour-host [loaders]="tours" />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
    }
    main {
      flex: 1 1 auto;
    }
    /* Sem cabeçalho (Início) o conteúdo começa abaixo da área segura do aparelho. */
    main.no-header {
      padding-top: var(--module-top);
      padding-left: var(--module-left);
      padding-right: var(--module-right);
    }
    main.training-main {
      padding: 0;
    }
    /* There the page has the padding, so the notice brings its own. */
    main.training-main .notices:has(app-family-notice) {
      padding: var(--module-top) var(--module-right) 0 var(--module-left);
    }
    :host(:has(app-pc-mouse-page[data-typing])) .tabs {
      display: none;
    }
    .tabs {
      position: sticky;
      bottom: var(--kb-inset);
    }
  `,
})
export class AppShell {
  protected readonly tours = TOURS;
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);

  private readonly usage = inject(UsageTime);
  /** O módulo desta tela, quando o tempo de uso dele acabou. */
  protected readonly closed = this.usage.closed;

  protected readonly data = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => collectShellData(this.router.routerState.snapshot.root)),
      startWith(collectShellData(this.router.routerState.snapshot.root)),
    ),
    { requireSync: true },
  );

  protected readonly tabs = computed(() => {
    const data = this.data();
    return data.dynamicTabs?.() ?? data.tabs ?? [];
  });

  /** A seta: para o destino da rota (dentro de Ajustes, a lista) ou, no resto, o Início. */
  protected readonly lead = computed<ShellBack>(() => this.data().back ?? HOME_BACK);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly familyNotices = viewChild.required('familyNotices', { read: ViewContainerRef });

  protected goBack(): void {
    void this.router.navigateByUrl(this.lead().link);
  }

  constructor() {
    // Vivo em toda tela autenticada (e não só na Início): a sincronização da Início com a conta começa quando a sessão se
    // confirma, mesmo para quem abre direto o Treino ou a TV pelo atalho da tela de início.
    inject(ModulePrefs);
    inject(ModulePreload).follow(this.host.nativeElement, inject(DestroyRef));

    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        map((event) => event.urlAfterRedirects),
        startWith(this.router.url),
        takeUntilDestroyed(),
      )
      .subscribe((url) => this.usage.enter(timedModuleOf(url)));
    inject(DestroyRef).onDestroy(() => this.usage.enter(null));

    // Dentro de Ajustes cada tela nova leva o foco ao título: sem isso o foco ficaria num link que já não existe (e quem
    // usa leitor de tela não ouviria a tela nova). A primeira tela da casca fica de fora: o foco de uma página recém
    // aberta é do navegador.
    let first = true;
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        if (first) {
          first = false;
          return;
        }
        if (!collectShellData(this.router.routerState.snapshot.root).settings) return;
        afterNextRender(() => this.focusTitle(), { injector: this.injector });
      });

    // The end of what the account received, said once for the whole app: the shell opens again after a link is accepted, and
    // the families are then read again. Without a confirmed session there is nobody to ask about.
    let open = true;
    inject(DestroyRef).onDestroy(() => (open = false));
    const notices = effect(() => {
      if (this.session.status() !== 'authenticated') return;
      notices.destroy();
      void import('../../modules/family/family-notices')
        .then(({ FamilyNotices }) => {
          if (open) this.familyNotices().createComponent(FamilyNotices);
        })
        // Without the piece (no signal, an old cache) the app goes on without the notice.
        .catch(() => undefined);
    });

    // Rede de segurança do guarda de boas-vindas: se o usuário só chega depois de a casca abrir (servidor acordando) e o
    // nome ainda não foi escolhido, a pergunta vem na hora, guardando onde a pessoa estava.
    effect(() => {
      if (!this.session.needsWelcome()) return;
      untracked(
        () =>
          void this.router.navigateByUrl(this.auth.welcomeUrlTree(this.router.url), {
            replaceUrl: true,
          }),
      );
    });
  }

  /** O título da barra recebe o foco só por código: não é controle, então ganha `tabindex=-1` aqui e não no componente da barra. */
  private focusTitle(): void {
    const heading = this.host.nativeElement.querySelector<HTMLElement>('app-page-top-bar h1');
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
}
