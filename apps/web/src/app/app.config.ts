import { DOCUMENT, LocationStrategy } from '@angular/common';
import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  DestroyRef,
  ErrorHandler,
  Injector,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withNavigationErrorHandler } from '@angular/router';
import { routes } from './app.routes';
import { idempotencyInterceptor } from './core/api/idempotency.interceptor';
import { authInterceptor } from './core/auth/auth.interceptor';
import { AuthService } from './core/auth/auth.service';
import { connectivityInterceptor } from './core/connectivity/connectivity.interceptor';
import { resumeRetryInterceptor } from './core/connectivity/resume-retry.interceptor';
import { watchKeyboardInset } from './core/layout/keyboard-inset';
import { completePhoneFunctions } from './core/native/phone-functions';
import { EntryPreload } from './core/preload/entry-preload';
import { COUNTED_SESSION_FETCH, pendingRequestsInterceptor } from './core/preload/pending-requests';
import { AppIdentityNotice } from './core/pwa/app-identity-notice';
import { ChunkAwareErrorHandler, recoverFromChunkNavigationError } from './core/pwa/chunk-error';
import { InstallPromptCapture } from './core/pwa/install-prompt-capture';
import { ModuleHeadService } from './core/pwa/module-head.service';
import { LiveScreenWork } from './core/pwa/live-screen-work';
import { ModuleLaunchHome } from './core/pwa/module-launch-home';
import { PwaUpdateService } from './core/pwa/pwa-update.service';
import { ScopePathLocationStrategy } from './core/pwa/scope-location.strategy';
import { unsavedWorkInterceptor } from './core/pwa/unsaved-work';
import { telemetryInterceptor } from './core/telemetry/telemetry.interceptor';
import { TV_CHOICE_RIGHT } from './core/tv-permission/tv-choice';
import { GIVEN_CARD_CONTROLS } from './modules/home/home-card-controls';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Sem `withViewTransitions`: no WebKit do Playwright (Windows), a transição nativa de tela junto das animações de
    // entrada (`ui-rise`) derrubava a página em cerca de 1 a cada 4 execuções do mesmo fluxo; sem uma das duas, nunca.
    // A tela nova entra pelas animações de entrada dela mesma (`ui-rise` e `ui-stagger`, em styles.css).
    // Um pedaço de código que sumiu (a casca aberta é de antes do deploy) atualiza o app sozinho em vez de deixar a tela vazia.
    provideRouter(routes, withNavigationErrorHandler(recoverFromChunkNavigationError)),
    // A raiz de cada módulo com app próprio sai com a barra final (/tv/), dentro do escopo do app instalado.
    { provide: LocationStrategy, useClass: ScopePathLocationStrategy },
    { provide: ErrorHandler, useClass: ChunkAwareErrorHandler },
    provideHttpClient(
      withFetch(),
      // A telemetria fica por fora (vê só o resultado final); a repetição silenciosa da volta ao app fica logo dentro da
      // conectividade, que assim nunca conta uma leitura salva pela repetição como falha.
      // A chave de idempotência vem depois da autenticação: cada repetição dela (renovação, passkey) decide a sua chave.
      withInterceptors([
        pendingRequestsInterceptor,
        telemetryInterceptor,
        connectivityInterceptor,
        resumeRetryInterceptor,
        unsavedWorkInterceptor,
        authInterceptor,
        idempotencyInterceptor,
      ]),
    ),
    COUNTED_SESSION_FETCH,
    // Who may choose the TV of a PC is a rule of the TV module, loaded only when a sheet needs it.
    {
      provide: TV_CHOICE_RIGHT,
      useFactory: () => {
        const injector = inject(Injector);
        return async (tvId: string) => {
          const { TvOwnPcs } = await import('./modules/tv/data/tv-own-pcs');
          return injector.get(TvOwnPcs).mayChoose(tvId);
        };
      },
    },
    // The controls of a module inside its card of the home, loaded when the card comes to the front.
    {
      provide: GIVEN_CARD_CONTROLS,
      useValue: {
        tv: () => import('./modules/tv/home-card/tv-home-card').then((m) => m.TvHomeCard),
        training: () =>
          import('./modules/training/home-card/training-home-card').then((m) => m.TrainingHomeCard),
        shopping: () =>
          import('./modules/shopping/home-card/shopping-home-card').then((m) => m.ShoppingHomeCard),
        climate: () =>
          import('./modules/climate/home-card/climate-home-card').then((m) => m.ClimateHomeCard),
        vacuum: () =>
          import('./modules/vacuum/home-card/vacuum-home-card').then((m) => m.VacuumHomeCard),
      },
    },
    // No app Android, completa as funções de celular que o WebView não faz (compartilhar, tela acesa, colar).
    provideAppInitializer(() => completePhoneFunctions(inject(DOCUMENT).defaultView)),
    // Registra o service worker sem segurar a primeira tela (só em produção).
    provideAppInitializer(() => inject(PwaUpdateService).start()),
    // Guarda cedo o pedido único do Chromium; a memória e a folha da dica carregam depois da primeira pintura.
    provideAppInitializer(() => {
      inject(InstallPromptCapture).start();
      const injector = inject(Injector);
      void import('./core/pwa/install-hint.service')
        .then(({ InstallHintService }) => injector.get(InstallHintService).start())
        // A dica é opcional: se o pedaço não carregar, o app segue sem ela.
        .catch(() => undefined);
    }),
    // Mantém --kb-inset (teclado virtual) para os rodapés fixos subirem junto.
    provideAppInitializer(() => {
      const doc = inject(DOCUMENT);
      if (!doc.defaultView) return;
      const stop = watchKeyboardInset(doc.defaultView, doc.documentElement);
      inject(DestroyRef).onDestroy(stop);
    }),
    // Acerta manifest, ícone e nome do <head> pelo módulo aberto (o servidor só os escolhe ao entregar a página).
    provideAppInitializer(() => inject(ModuleHeadService).start()),
    // Diálogo aberto ou campo editado contam como uso ao vivo: nenhuma recarga automática passa por cima.
    provideAppInitializer(() => inject(LiveScreenWork).start()),
    // No app instalado de um módulo, o toque no ícone leva sempre à tela inicial do módulo.
    provideAppInitializer(() => inject(ModuleLaunchHome).start()),
    // No app instalado cujo nome ou ícone mudou desde a última abertura: aviso de uma vez (ver AppIdentityNotice).
    provideAppInitializer(() => inject(AppIdentityNotice).start()),
    // Confirma a sessão pelo cookie de refresh sem segurar a primeira tela (o guarda espera, com limite de tempo).
    // A apresentação pública não usa a conta nem chama a API; quem sai dela para outra tela confere ali (`init` é um só).
    provideAppInitializer(() => {
      if (inject(DOCUMENT).location.pathname.startsWith('/conhecer')) return;
      void inject(AuthService).init();
    }),
    // The code of the first screen comes while the session is being confirmed, not after it.
    provideAppInitializer(() => inject(EntryPreload).start()),
    // Liga a fila offline da conta em uso (cada conta tem a sua) e a segue a cada troca de conta: sobe o que ficou pendente
    // de uma sessão anterior. Sem conta conhecida ainda (nenhuma dica, `/me` por chegar) nada é aberto; a fila abre quando
    // a conta aparece. O import dinâmico deixa o banco local e o motor fora do pacote inicial: a primeira tela não espera.
    provideAppInitializer(() => {
      const injector = inject(Injector);
      void import('./core/offline-queue/queue-scopes').then(({ QueueScopes }) =>
        injector.get(QueueScopes).follow(),
      );
    }),
  ],
};
