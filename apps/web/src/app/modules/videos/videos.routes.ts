import { inject } from '@angular/core';
import { type CanActivateFn, Router, type Routes } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { homeFor } from '../../core/auth/guest-home';
import { SessionState } from '../../core/session/session-state';
import { markInterruptedShare } from './pending-share-storage';
import { canAccessVideoInbox } from './video-inbox.model';

// A caixa é local. Só se abre o IndexedDB quando se sabe que a conta é a do dono.
const videoInboxGuard: CanActivateFn = (route, state) => {
  const session = inject(SessionState);
  const auth = inject(AuthService);
  const router = inject(Router);
  const accountId = session.accountId();
  const share = route.queryParamMap.get('share');
  if (!accountId) {
    if (auth.status() !== 'authenticated') return auth.loginUrlTree(state.url);
    if (share) markInterruptedShare(share, null);
    return router.createUrlTree([homeFor()]);
  }
  if (canAccessVideoInbox(session.role())) return true;
  // Papel ainda desconhecido (o convidado para antes, no guarda do módulo): o registro fica para a volta desta mesma conta.
  if (share) markInterruptedShare(share, accountId);
  return router.createUrlTree([homeFor()]);
};

export const VIDEOS_ROUTES: Routes = [
  {
    path: '',
    canActivate: [videoInboxGuard],
    loadComponent: () => import('./video-inbox.page').then((m) => m.VideoInboxPage),
  },
];
