import { inject } from '@angular/core';
import { Router, type CanActivateFn, type CanMatchFn, type Routes } from '@angular/router';
import type { ShellBack } from '../../core/layout/route-data';
import { PcAvailability } from '../../core/modules/pc-availability';
import { PcScreenAccess } from './data/screen-access';
import { PcPage } from './pc-page';

/** The query parameter that names a PC waiting for its first sign-in: `/pc?entrada=<id>`. */
const PRELOGON_PARAM = 'entrada';

const FIRST_STATUS_READ_TIMEOUT_MS = 2000;

/** The arrow of every sub-page goes back to the remote (Mouse or Tela, whichever the shell has). */
const PC_BACK: ShellBack = {
  link: '/pc',
  label: $localize`:@@pc.back-remote:Voltar ao controle`,
};

function subPage(title: string): { title: string; back: ShellBack } {
  return { title, back: PC_BACK };
}

/**
 * A seta única do cabeçalho nos Controles: a lista volta ao controle do PC (`/pc`, de onde o menu a abre) e um controle
 * aberto volta à lista. Nenhuma tela dos Controles tem seta própria.
 */
export const REMOTES_LIST_BACK: ShellBack = PC_BACK;
export const REMOTE_BACK: ShellBack = {
  link: '/pc/controles',
  label: $localize`:@@pc.remotes.back-list:Voltar aos Controles`,
};

/**
 * A tela do PC fica atrás do `pc_screen` e do `pc:screen`: sem eles a rota volta ao mouse. Num endereço aberto direto
 * (recarga ou link), a decisão dá um prazo para a primeira leitura. A leitura continua e pode atualizar as abas.
 */
async function canViewScreen(): Promise<boolean> {
  const availability = inject(PcAvailability);
  const access = inject(PcScreenAccess);
  if (!access.accountCanView()) return false;
  if (availability.status() === null) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FIRST_STATUS_READ_TIMEOUT_MS);
    });
    try {
      await Promise.race([availability.refresh(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
  return access.allowed();
}

export const screenGuard: CanActivateFn = async () => {
  const router = inject(Router);
  return (await canViewScreen()) || router.createUrlTree(['/pc']);
};

/** False when the address names a PC before its first sign-in: another page takes the place of the remote, which needs the PC connected. */
const remoteAddress: CanMatchFn = () =>
  !inject(Router).currentNavigation()?.extractedUrl.queryParamMap.get(PRELOGON_PARAM);

/**
 * Rotas do módulo. A casca (`PcPage`) mostra o estado do PC e, quando ele está conectado, a aba aberta. Cada aba é uma
 * página preguiçosa. O endereço antigo do teclado segue valendo e leva à tela do mouse, com o teclado pedido.
 */
export const PC_ROUTES: Routes = [
  {
    path: '',
    canMatch: [remoteAddress],
    component: PcPage,
    // Own header (empty title, like the TV) and no tab bar: the shell draws the remote. Sub-pages bring back the app header.
    data: { title: '' },
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () => import('./pages/mouse.page').then((m) => m.MousePage),
      },
      {
        path: 'mouse',
        loadComponent: () => import('./pages/mouse.page').then((m) => m.MousePage),
      },
      {
        path: 'teclado',
        redirectTo: () => inject(Router).createUrlTree(['/pc'], { queryParams: { teclado: 1 } }),
      },
      {
        path: 'atalhos',
        data: subPage($localize`:@@pc.tab.shortcuts:Atalhos`),
        loadComponent: () => import('./pages/shortcuts.page').then((m) => m.ShortcutsPage),
      },
      {
        path: 'midia',
        data: subPage($localize`:@@pc.tab.media:Mídia`),
        loadComponent: () => import('./pages/media.page').then((m) => m.MediaPage),
      },
      {
        // The old "Mais opções": its rows are in the menu, the header and the bottom keys of the remote.
        path: 'mais',
        redirectTo: '/pc',
      },
      {
        path: 'tela',
        canActivate: [screenGuard],
        loadComponent: () => import('./pages/screen-slot').then((m) => m.ScreenSlotPage),
      },
      {
        path: 'energia',
        data: subPage($localize`:@@pc.power.sheet-title:Energia do PC`),
        loadComponent: () => import('./pages/power-address.page').then((m) => m.PowerAddressPage),
      },
      {
        path: 'area-de-transferencia',
        data: subPage($localize`:@@pc.menu.clipboard:Área de Transferência`),
        loadComponent: () => import('./pages/clipboard.page').then((m) => m.ClipboardPage),
      },
      {
        path: 'arquivos',
        data: subPage($localize`:@@pc.files.title:Arquivos do PC`),
        loadComponent: () => import('./pages/files.page').then((m) => m.FilesPage),
      },
      {
        path: 'controles',
        data: { title: $localize`:@@pc.menu.apps:Controles de Apps`, back: REMOTES_LIST_BACK },
        loadComponent: () => import('./pages/remotes.page').then((m) => m.RemotesPage),
      },
      {
        path: 'controles/:app',
        data: { title: $localize`:@@pc.menu.apps:Controles de Apps`, back: REMOTE_BACK },
        loadComponent: () => import('./pages/remotes.page').then((m) => m.RemotePage),
      },
    ],
  },
  {
    path: '',
    pathMatch: 'full',
    data: {
      title: $localize`:@@pc.prelogon.title:Tela de Entrada`,
      back: {
        link: '/ajustes/dispositivos',
        label: $localize`:@@pc.prelogon.back:Voltar aos Dispositivos`,
      },
    },
    loadComponent: () => import('./pages/prelogon.page').then((m) => m.PrelogonPage),
  },
];
