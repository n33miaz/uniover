import { inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { SignOutMark } from './sign-out-mark';

/**
 * Protege as telas do app. Espera a primeira confirmação da sessão (limitada no tempo; quem o aparelho já conhece não
 * espera, ver `AuthService.admit`) e decide:
 * `anonymous` → tela de entrada (com `next` seguro); `pending` e `authenticated` → deixa passar. Sessão pendente
 * (sem rede, servidor dormindo) abre a casca com aviso e **não** manda para o login: o app serve offline.
 *
 * O `next` leva o endereço inteiro, com a query: é assim que o link do QR do agente (`?codigo=`) sobrevive ao login.
 */
export const authGuard: CanMatchFn = async (_route, segments) => {
  // O contexto de injeção só existe até o primeiro await: tudo é obtido antes.
  const auth = inject(AuthService);
  const router = inject(Router);
  // O endereço completo (com a query) só está acessível enquanto a navegação corre, ou seja, antes do primeiro await.
  const pending = router.getCurrentNavigation()?.extractedUrl;
  const target = pending
    ? router.serializeUrl(pending)
    : '/' + segments.map((segment) => segment.path).join('/');

  await auth.admit();
  if (auth.status() !== 'anonymous') return true;
  return auth.loginUrlTree(target);
};

/**
 * A raiz do site para quem não entrou: só `anonymous` vê a apresentação. Com a sessão confirmada, ou ainda por confirmar
 * (sem rede, servidor dormindo), a rota não casa e a busca segue até a casca. Quem saiu sem o servidor confirmar vai para
 * a tela de entrada, que é onde está o aviso.
 */
export const visitorGuard: CanMatchFn = async () => {
  const auth = inject(AuthService);
  const signOut = inject(SignOutMark);
  await auth.admit();
  if (auth.status() !== 'anonymous') return false;
  return signOut.pending() ? auth.loginUrlTree('/') : true;
};
