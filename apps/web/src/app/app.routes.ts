import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { authGuard, visitorGuard } from './core/auth/auth.guard';
import { moduleGuard } from './core/auth/role.guard';
import { welcomeGuard } from './core/auth/welcome.guard';
import { vacuumGuard } from './core/native/vacuum.guard';
import type { OldAnswers, Received } from './modules/family/family-enter-links';

const enterPage = () => import('./modules/family/family-enter.page').then((m) => m.FamilyEnterPage);

/** A TV just received comes into use. The routes do it because a module does not import from another. */
const tvReceived: Received<OldAnswers['tv']> = async (injector, { tvId }) => {
  const { TvSelection } = await import('./modules/tv/data/tv-selection');
  injector.get(TvSelection).prefer(tvId);
};

/** The same for a PC, with whose it is and its limits already known. */
const pcReceived: Received<OldAnswers['pc']> = async (injector, pc, owner) => {
  const [{ PcSharing }, { readScopes }] = await Promise.all([
    import('./modules/pc/data/pc-sharing'),
    import('./modules/pc/data/pc-scopes'),
  ]);
  void injector.get(PcSharing).accepted({ ...pc, scopes: readScopes(pc.scopes) }, owner);
};

// Cada módulo de tela é uma rota preguiçosa. O `data.title` de uma rota liga o cabeçalho do shell (com o
// retorno ao Início) e as abas vêm do `data.tabs` da rota filha do próprio módulo. O convidado alcança os módulos que a
// conta dele libera (a TV e o Treino, cada um pela permissão `module:*`; os Vídeos são só do dono) e a parte de Ajustes
// que é dele (lista, Perfil, Aparência, Segurança com as próprias sessões e Sobre): o que sobra leva `ownerOnlyGuard`
// (e a API recusa com 403 de qualquer jeito). Quem não pode usar um módulo volta à Início, que mostra somente o que a
// conta pode abrir.
export const routes: Routes = [
  {
    // O celular onde a pessoa já entrou abre o QR de um computador aqui e confirma. Exige sessão: quem ainda não entrou
    // passa pelo login e volta (o `next` aceita esta rota). Vem antes de `entrar` e fora da casca.
    path: 'entrar/qr',
    canMatch: [authGuard],
    loadComponent: () => import('./core/auth/qr/qr-approve.page').then((m) => m.QrApprovePage),
  },
  {
    path: 'entrar',
    loadComponent: () => import('./core/auth/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'recuperar-senha',
    loadComponent: () =>
      import('./core/auth/request-recovery.page').then((m) => m.RequestRecoveryPage),
  },
  {
    path: 'redefinir-senha',
    loadComponent: () => import('./core/auth/reset-password.page').then((m) => m.ResetPasswordPage),
  },
  {
    // Quem está no PC baixa o conector sem conta: fica fora da casca e sem guarda de login. O arquivo em si
    // (`/conectar/conectar-uniover.cmd`) é estático; só a rota sem arquivo cai neste app.
    path: 'conectar',
    loadComponent: () => import('./modules/devices/connect.page').then((m) => m.ConnectPage),
  },
  {
    // A apresentação do app, para quem ainda não tem conta: fora da casca, sem guarda e sem falar com a API.
    path: 'conhecer',
    loadComponent: () => import('./modules/landing/landing.page').then((m) => m.LandingPage),
  },
  {
    // How to install the app on each system: public, outside the shell and with no guard.
    path: 'instalar',
    loadComponent: () => import('./modules/install/install.page').then((m) => m.InstallPage),
  },
  // Every link opens the one page that accepts, outside the shell and with no guard at all, so that the secret of the fragment
  // never goes to `?next=`: the page keeps it, cleans the address and, for what needs a session, asks for the sign-in itself.
  // The ones of a module come before the shell, which would take their path.
  {
    // The link of a family (`?m=familia`); every other `m`, or none, goes on to the next route.
    path: 'convite',
    canMatch: [
      () => inject(Router).getCurrentNavigation()?.extractedUrl.queryParams['m'] === 'familia',
    ],
    data: { link: 'family' },
    loadComponent: enterPage,
  },
  { path: 'convite', data: { link: 'account' }, loadComponent: enterPage },
  { path: 'compras/convite', data: { link: 'shopping' }, loadComponent: enterPage },
  {
    path: 'tv/convite',
    data: { link: 'tv', received: tvReceived },
    loadComponent: enterPage,
  },
  {
    path: 'pc/convite',
    data: { link: 'pc', received: pcReceived },
    loadComponent: enterPage,
  },
  {
    // Ponto de entrada do Web Share Target (Android Chrome). Fica fora da casca para acolher compartilhamento
    // anônimo (guardando no storage antes de pedir login) e autenticado (salvando direto na caixa).
    path: 'videos/compartilhar',
    loadComponent: () =>
      import('./modules/videos/share-target.page').then((m) => m.ShareTargetPage),
  },
  {
    // Primeiro acesso: a pergunta do nome fica fora da casca (e do guarda de boas-vindas, para nunca haver laço), mas
    // exige sessão: quem não entrou vai para a tela de entrada.
    path: 'boas-vindas',
    canMatch: [authGuard],
    loadComponent: () => import('./core/auth/welcome.page').then((m) => m.WelcomePage),
  },
  {
    // Quem não entrou e abre a raiz do site vê a apresentação; qualquer outro endereço protegido segue pedindo o login.
    path: '',
    pathMatch: 'full',
    canMatch: [visitorGuard],
    loadComponent: () => import('./modules/landing/landing.page').then((m) => m.LandingPage),
  },
  {
    path: '',
    // A casca só existe depois de a sessão e as boas-vindas liberarem uma rota autenticada. Carregá-la aqui evita
    // que o primeiro pacote leve as preferências da Início e a folha de permissão da TV para as telas públicas.
    loadComponent: () => import('./core/layout/app-shell').then((m) => m.AppShell),
    // Entrar primeiro; depois, quem ainda não escolheu o nome responde à pergunta antes de qualquer tela.
    canMatch: [authGuard, welcomeGuard],
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadChildren: () => import('./modules/home/home.routes').then((m) => m.HOME_ROUTES),
      },
      {
        path: 'tv',
        canMatch: [moduleGuard('tv')],
        data: { title: $localize`:@@module.tv.title:TV` },
        loadChildren: () => import('./modules/tv/tv.routes').then((m) => m.TV_ROUTES),
      },
      {
        path: 'treino',
        canMatch: [moduleGuard('training')],
        data: { title: $localize`:@@module.training.title:Treino` },
        loadChildren: () =>
          import('./modules/training/training.routes').then((m) => m.TRAINING_ROUTES),
      },
      {
        path: 'compras',
        canMatch: [moduleGuard('shopping')],
        data: { title: $localize`:@@module.shopping.title:Compras` },
        loadChildren: () =>
          import('./modules/shopping/shopping.routes').then((m) => m.SHOPPING_ROUTES),
      },
      {
        path: 'ar',
        canMatch: [moduleGuard('climate')],
        data: { title: $localize`:@@module.climate.title:Ar` },
        loadChildren: () =>
          import('./modules/climate/climate.routes').then((m) => m.CLIMATE_ROUTES),
      },
      {
        path: 'aspirador',
        canMatch: [vacuumGuard, moduleGuard('vacuum')],
        data: { title: $localize`:@@module.vacuum.title:Aspirador` },
        loadChildren: () => import('./modules/vacuum/vacuum.routes').then((m) => m.VACUUM_ROUTES),
      },
      {
        path: 'videos',
        canMatch: [moduleGuard('videos')],
        data: { title: $localize`:@@module.videos.title:Vídeos` },
        loadChildren: () => import('./modules/videos/videos.routes').then((m) => m.VIDEOS_ROUTES),
      },
      {
        // Como a TV e o Treino, tem manifest e escopo próprios (`public/pc/manifest.webmanifest`).
        path: 'pc',
        canMatch: [moduleGuard('pc')],
        data: { title: $localize`:@@module.pc.title:PC` },
        loadChildren: () => import('./modules/pc/pc.routes').then((m) => m.PC_ROUTES),
      },
      {
        // Every account has its own family and may be in others: a row of Configurações leads here.
        path: 'familia',
        data: {
          title: $localize`:@@family.title:Família`,
          settings: true,
          back: {
            link: '/ajustes',
            label: $localize`:@@settings.back-label:Voltar às Configurações`,
          },
        },
        loadChildren: () => import('./modules/family/family.routes').then((m) => m.FAMILY_ROUTES),
      },
      // Endereços antigos continuam úteis, mas a tela deixou de existir: toda conta tem a própria Início.
      { path: 'sem-acesso', pathMatch: 'full', redirectTo: '/' },
      {
        // Configurações é uma lista; cada linha abre uma tela filha, com a seta voltando para a lista.
        path: 'ajustes',
        data: { title: $localize`:@@settings.title:Configurações`, settings: true },
        loadChildren: () => import('./settings.routes').then((m) => m.SETTINGS_ROUTES),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
