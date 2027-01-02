import { inject } from '@angular/core';
import { CanMatchFn, Route, Router } from '@angular/router';
import { SessionState } from '../session/session-state';
import { AuthService } from './auth.service';
import { canUseModule, homeFor } from './guest-home';

/**
 * Toda conta volta à Início; nela cada convidado vê apenas os módulos liberados para a conta.
 */
export function guestHome(): string {
  return homeFor();
}

/** As telas de Configurações que também abrem para quem administra pessoas (ADR 0051), pelo caminho da rota. */
const PEOPLE_SCREENS: readonly string[] = ['pessoas'];

/** Se a tela, fechada para os convidados, abre para quem tem `people` em `manages`. A lista de Configurações pergunta aqui também. */
export function opensToPeopleManager(route: Route | null | undefined): boolean {
  return PEOPLE_SCREENS.includes(route?.path ?? '');
}

/**
 * Fecha para o convidado as telas que são só do dono (em Configurações: Pessoas, Auditoria e Sistema): ele é levado à Início.
 * Quem administra pessoas passa nas telas delas (`opensToPeopleManager`).
 * Só barra quando se SABE que é convidado; papel ainda desconhecido (sessão a confirmar,
 * sem rede) deixa passar, para nunca trancar o dono para fora. Esconder não é segurança: a API recusa com 403 de qualquer
 * jeito.
 */
export const ownerOnlyGuard: CanMatchFn = async (route) => {
  // O contexto de injeção só existe até o primeiro await: tudo é obtido antes.
  const auth = inject(AuthService);
  const session = inject(SessionState);
  const router = inject(Router);
  await auth.admit();
  if (!session.isGuest()) return true;
  // What a guest manages comes only with the account.
  await auth.init();
  if (opensToPeopleManager(route) && session.manages('people')) return true;
  return router.createUrlTree([guestHome()]);
};

/**
 * Deixa entrar quem pode usar o módulo (`id` do catálogo: `tv`, `training`): o dono sempre, o convidado se a lista dele
 * traz `module:<id>` (os Vídeos, nunca). Quem não pode vai à Início, e nunca ao próprio módulo barrado (sem laço).
 * Sem a lista (sem rede, sessão a confirmar, sem dica da última sessão) deixa passar: a rede ruim da academia não pode
 * trancar o Treino, e a API recusa o que não é da conta.
 */
export function moduleGuard(id: string): CanMatchFn {
  return async () => {
    const auth = inject(AuthService);
    const session = inject(SessionState);
    const router = inject(Router);
    await auth.admit();
    if (canUseModule(session.role(), session.knownPermissions(), id)) return true;
    return router.createUrlTree([guestHome()]);
  };
}
