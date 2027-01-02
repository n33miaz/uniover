import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { catchError, from, lastValueFrom, switchMap, throwError } from 'rxjs';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';
import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from './auth-api';
import { UsageTime } from '../usage/usage-time';
import { AuthService } from './auth.service';

const AUTH_PATH = `${APP_CONFIG.apiBase}/v1/identity/auth/`;

/** Caminho da requisição se ela vai para a API da mesma origem; `null` para qualquer outro destino. */
function sameOriginApiPath(url: string, origin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== new URL(origin).origin) return null;
  return parsed.pathname.startsWith(`${APP_CONFIG.apiBase}/`) ? parsed.pathname : null;
}

/** O 401 de um pedido que saiu sem token, com a sessão ainda por confirmar, lido como "sem resposta". */
function unconfirmed(error: unknown, session: SessionState): unknown {
  if (!(error instanceof HttpErrorResponse) || error.status !== 401) return error;
  if (session.status() === 'anonymous') return error;
  return new HttpErrorResponse({ status: 0, url: error.url ?? undefined });
}

/**
 * Autenticação das chamadas do `HttpClient`:
 * - `Authorization: Bearer` só em pedidos para `/api/` da mesma origem, nunca em `login` e `refresh`;
 * - `X-UniOver-Client: web` em todo POST para `/api/v1/identity/auth/*` (o login também);
 * - 401 → uma renovação e **uma** repetição; 403 de confirmação pendente → passkey e **uma** repetição;
 * - 403 de acesso (papel ou permissão que a conta não tem): o erro segue para quem chamou e o `AuthService` relê a conta
 *   uma vez, em segundo plano, para a tela parar de oferecer o que a API recusa (sem repetir o pedido);
 * - 403 `usage-time` (o tempo de uso acabou): o erro segue para quem chamou e a casca mostra quando o módulo reabre;
 * - sem token porque a renovação ficou sem resposta, o 401 de um pedido só diz que ele foi sem token: vale como falta de
 *   resposta, nunca como sessão encerrada (quem a encerra é a recusa da renovação);
 * - falha de rede não mexe na sessão (quem classifica offline/servidor dormindo é o `ConnectivityService`).
 *
 * Só põe cabeçalho que ainda não existe, então registrá-lo junto de outro dono do mesmo cabeçalho é inofensivo.
 */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const auth = inject(AuthService);
  const session = inject(SessionState);
  const injector = inject(Injector);
  const origin = inject(DOCUMENT).defaultView?.location.origin ?? 'http://localhost';

  const path = sameOriginApiPath(request.url, origin);
  if (path === null) return next(request);

  const withClientHeader = (req: HttpRequest<unknown>): HttpRequest<unknown> =>
    req.method === 'POST' && path.startsWith(AUTH_PATH) && !req.headers.has(CLIENT_HEADER)
      ? req.clone({ setHeaders: { [CLIENT_HEADER]: CLIENT_HEADER_VALUE } })
      : req;

  // Login e refresh não levam o token (o refresh usa o cookie).
  const credentialless = path === `${AUTH_PATH}login` || path === `${AUTH_PATH}refresh`;
  if (credentialless || session.status() === 'anonymous' || request.headers.has('Authorization')) {
    return next(withClientHeader(request));
  }

  // Read before the token is asked for: that may renew the session into another account.
  const account = session.sessionAccountId();
  return from(auth.accessToken()).pipe(
    switchMap((token) => {
      // Sem token utilizável (sessão pendente sem rede): segue sem ele e deixa o servidor ou a rede responderem.
      if (!token) {
        return next(withClientHeader(request)).pipe(
          catchError((error: unknown) => throwError(() => unconfirmed(error, session))),
        );
      }
      const send = (fresh: string) =>
        lastValueFrom(
          next(
            withClientHeader(request.clone({ setHeaders: { Authorization: `Bearer ${fresh}` } })),
          ),
        );
      return from(auth.authorized(send, { account })).pipe(
        catchError((error: unknown) => {
          // Só numa recusa: as outras respostas não têm o que dizer sobre o tempo.
          if (error instanceof HttpErrorResponse && error.status === 403) {
            injector.get(UsageTime).note(error);
          }
          return throwError(() => error);
        }),
      );
    }),
  );
};
