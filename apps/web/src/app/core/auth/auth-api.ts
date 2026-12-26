import { Injectable, InjectionToken, inject } from '@angular/core';
import { IDEMPOTENCY_HEADER, IdempotencyKeys } from '../api/idempotency';
import { APP_CONFIG } from '../config/app-config';
import { ConnectivityService } from '../connectivity/connectivity.service';
import type { components } from '../api/generated/schema';
import { CLIENT_ENV_HEADER, currentClientEnvHeader } from '../pwa/client-env';
import { networkProblem, problemFrom, problemOf } from './api-problem';
import {
  DEVICE_KEYS,
  DEVICE_KEY_HEADER,
  DEVICE_PROOF_HEADER,
  DeviceProof,
  PendingDeviceKey,
  RECOVERY_CHALLENGE_HEADER,
  RECOVERY_PROOF_HEADER,
} from './device-keys';
import { underSessionLock } from './session-lock';
import { SignOutMark } from './sign-out-mark';

/** `fetch` injetável: os testes trocam por um falso. */
export const FETCH_FN = new InjectionToken<typeof fetch>('FETCH_FN', {
  providedIn: 'root',
  factory: () => (input, init) => globalThis.fetch(input, init),
});

/** Cabeçalho que a API exige em todo POST para `/identity/auth/*` e no aceite do convite (defesa extra contra CSRF). */
export const CLIENT_HEADER = 'X-UniOver-Client';
export const CLIENT_HEADER_VALUE = 'web';

/** Tipos gerados do OpenAPI da API (`npm --prefix contracts run generate`): nunca editados à mão. */
type Schemas = components['schemas'];

/** Única rota pública além do login e do refresh que também exige o cabeçalho do cliente. */
const ACCEPT_INVITE_PATH = '/guest-invites/accept';

/** Renovação e desafio: um 401 daqui encerra a sessão no aparelho, então precisa ter sido escrito pela API. */
const REFRESH_PATH = '/auth/refresh';
const PROBLEM_TYPE = 'application/problem+json';

/**
 * Quanto o pedido de sair espera a resposta. Passado o limite ele é cortado: a resposta apaga o cookie de refresh e, atrasada,
 * apagaria o da entrada seguinte. A renovação nunca tem corte: o cookie que ela girou se perderia.
 */
export const LOGOUT_WAIT_MS = 5_000;

const IDENTITY_BASE = `${APP_CONFIG.apiBase}/v1/identity`;

/** Resposta de login e de renovação: token de acesso e validade em segundos. */
export type TokenResponse = Readonly<Schemas['LoginResponse']>;
export type MeResponse = Readonly<Schemas['MeResponse']>;
export type PasskeySummary = Readonly<Schemas['PasskeySummary']>;
/** Opções do WebAuthn como a API as entrega: JSON do servidor, ainda com os binários em base64url. */
export type WebAuthnChallenge = Readonly<Schemas['RequestStepUpResponse']>;
export type StepUpConfirmation = Readonly<Schemas['ConfirmStepUpResponse']>;
export type StreamTicket = Readonly<Schemas['StreamTicketResponse']>;
export type ModuleInfo = Readonly<Schemas['IdentityModuleInfo']>;
export type DeploymentVersion = Readonly<Schemas['DeploymentVersion']>;
export type GuestInviteSummary = Readonly<Schemas['GuestInviteSummary']>;
export type GuestInviteCreated = Readonly<Schemas['CreateGuestInviteResponse']>;
export type GuestSummary = Readonly<Schemas['GuestSummary']>;
export type LoginSession = Readonly<Schemas['SessionSummary']>;
export type QrLoginStarted = Readonly<Schemas['StartQrLoginResponse']>;
export type QrLoginPoll = Readonly<Schemas['PollQrLoginResponse']>;
/** O que a consulta devolve: o estado e, aprovado, a conta que aprovou e os segundos que restam para confirmar. Nunca token. */
export type QrLoginPollStatus = Readonly<
  Pick<Schemas['PollQrLoginResponse'], 'status' | 'account' | 'expiresIn'>
>;
export type QrLoginInfo = Readonly<Schemas['QrLoginInfoResponse']>;
/** Desafio de uso único da recuperação; `challenge` nulo quando o token ainda não girou (basta um refresh comum). */
export type RefreshChallenge = Readonly<Schemas['RefreshChallengeResponse']>;
/** Desafio da prova que não depende do cookie: vale para a chave pública que o pediu. */
export type DeviceChallenge = Readonly<Schemas['DeviceChallengeResponse']>;
export type TotpEnrollment = Readonly<Schemas['StartTotpResponse']>;
export type TotpCodes = Readonly<Schemas['ConfirmTotpResponse']>;
export type TotpStatus = Readonly<Schemas['TotpStatusResponse']>;

/** Prova da recuperação: o desafio que a API emitiu e a assinatura dele com a chave do aparelho. */
export interface RefreshRecovery {
  readonly challenge: string;
  readonly proof: string;
}

interface RequestOptions {
  readonly token?: string | null;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/**
 * Cliente mínimo do módulo de identidade. Pedidos e respostas vêm tipados do OpenAPI gerado. Cada método
 * devolve o corpo ou lança `ApiProblem` (status 0 = sem resposta). Os métodos autenticados recebem o token do
 * chamador: quem renova e repete o pedido é o `AuthService`.
 */
@Injectable({ providedIn: 'root' })
export class AuthApi {
  private readonly doFetch = inject(FETCH_FN);
  private readonly connectivity = inject(ConnectivityService);
  private readonly idempotency = inject(IdempotencyKeys);
  private readonly deviceKeys = inject(DEVICE_KEYS);
  private readonly signOutMark = inject(SignOutMark);
  /** Par gerado para a entrada em andamento; sobrevive a tentativas que falham e some quando uma delas dá certo. */
  private opening: Promise<PendingDeviceKey | null> | null = null;

  login(email: string, password: string, factor?: string): Promise<TokenResponse> {
    const body: Schemas['LoginRequest'] = {
      email,
      password,
      ...(factor ? secondFactorOf(factor) : {}),
    };
    return this.openSession('/auth/login', body);
  }

  requestPasswordRecovery(email: string): Promise<void> {
    const body: Schemas['RequestPasswordRecoveryRequest'] = { email };
    return this.send('POST', '/auth/password/recovery', { body });
  }

  passwordRecoveryAvailability(): Promise<
    Readonly<Schemas['PasswordRecoveryAvailabilityResponse']>
  > {
    return this.send('GET', '/auth/password/recovery/availability');
  }

  resetPassword(token: string, newPassword: string, factor?: string): Promise<void> {
    const body: Schemas['CompletePasswordRecoveryRequest'] = {
      token,
      newPassword,
      ...(factor ? secondFactorOf(factor) : {}),
    };
    return this.send('POST', '/auth/password/reset', { body });
  }

  recoverPasswordWithCode(token: string, recoveryCode: string, newPassword: string): Promise<void> {
    const body: Schemas['RecoverWithCodeRequest'] = { recoveryCode, newPassword };
    return this.send('POST', '/me/password/recover-with-code', { token, body });
  }

  /**
   * O cookie `HttpOnly` de refresh viaja sozinho (o JavaScript não o lê). Com `recovery`, a API recupera o token que já
   * girou (resposta perdida) em vez de revogar a sessão. Num aparelho sem chave o refresh comum leva uma nova: a API a aceita se
   * a sessão também não tem, e só então o par é guardado.
   */
  async refresh(recovery?: RefreshRecovery): Promise<TokenResponse> {
    // Um armazenamento que falhou não é um aparelho sem chave.
    const hasKey = recovery !== undefined || (await this.deviceKeys.hasKey().catch(() => true));
    const fresh = hasKey ? null : await this.deviceKeys.create();
    const headers = {
      ...(recovery && {
        [RECOVERY_CHALLENGE_HEADER]: recovery.challenge,
        [RECOVERY_PROOF_HEADER]: recovery.proof,
      }),
      ...(hasKey && { [DEVICE_PROOF_HEADER]: '1' }),
      ...(fresh && { [DEVICE_KEY_HEADER]: fresh.publicKey }),
    };
    const tokens = await this.send<Readonly<Schemas['RefreshResponse']>>('POST', '/auth/refresh', {
      headers,
    });
    // Sem onde guardar, a sessão vale do mesmo jeito.
    if (tokens.deviceKeyAccepted) await fresh?.commit().catch(() => undefined);
    return tokens;
  }

  /** O desafio que o aparelho assina para manter a sessão sem depender do cookie. */
  deviceChallenge(publicKey: string): Promise<DeviceChallenge> {
    return this.send('POST', '/auth/refresh/device/challenge', {
      headers: { [DEVICE_KEY_HEADER]: publicKey },
    });
  }

  /** Renova a sessão pela chave do aparelho: responde como um refresh, com o cookie novo. Uma recusa não encerra nada. */
  refreshByDevice(challenge: string, proof: DeviceProof): Promise<TokenResponse> {
    return this.send('POST', '/auth/refresh/device', {
      headers: {
        [DEVICE_KEY_HEADER]: proof.publicKey,
        [RECOVERY_CHALLENGE_HEADER]: challenge,
        [RECOVERY_PROOF_HEADER]: proof.signature,
      },
    });
  }

  /**
   * Primeiro passo da recuperação: pede à API o desafio de uso único para o token que o cookie guarda. Nunca gira nem
   * assina nada; se o token já girou sem direito à recuperação, a API revoga a sessão (como o refresh faria).
   */
  async refreshChallenge(): Promise<RefreshChallenge> {
    const hasKey = await this.deviceKeys.hasKey().catch(() => true);
    const headers = hasKey ? { [DEVICE_PROOF_HEADER]: '1' } : undefined;
    return this.send('POST', '/auth/refresh/challenge', { headers });
  }

  /** Encerra a sessão do token; sem resposta em `LOGOUT_WAIT_MS`, o pedido é cortado e vale como falta de rede. */
  async logout(token: string): Promise<void> {
    const controller = new AbortController();
    const cut = setTimeout(() => controller.abort(), LOGOUT_WAIT_MS);
    try {
      await this.send('POST', '/auth/logout', { token, signal: controller.signal });
    } finally {
      clearTimeout(cut);
    }
  }

  me(token: string): Promise<MeResponse> {
    return this.send('GET', '/me', { token });
  }

  /** O nome que a própria pessoa escolheu; a API o normaliza, confirma e devolve a conta como ficou. */
  updateMe(token: string, displayName: string): Promise<MeResponse> {
    const body: Schemas['UpdateProfileRequest'] = { displayName };
    return this.send('PATCH', '/me', { token, body });
  }

  /** Troca o JWT por um bilhete curto em cookie, para abrir o SSE sem token na URL. */
  streamTicket(token: string): Promise<StreamTicket> {
    return this.send('POST', '/auth/stream-ticket', { token });
  }

  /**
   * Aceita o convite do dono: a pessoa escolhe e-mail e senha e já sai com a sessão aberta (como no login). Rota
   * pública; o segredo do convite viaja só no corpo, nunca na URL.
   */
  acceptInvite(token: string, email: string, password: string): Promise<TokenResponse> {
    const body: Schemas['AcceptGuestInviteRequest'] = { token, email, password };
    return this.openSession(ACCEPT_INVITE_PATH, body);
  }

  /** Computador sem sessão pede um QR de entrada. O `pollSecret` só este navegador guarda; o `code` vai no QR. */
  qrStart(): Promise<QrLoginStarted> {
    return this.send('POST', '/auth/qr/start');
  }

  /** Consulta do computador. Aprovado, a resposta traz só a conta que aprovou e o prazo para confirmar: nenhuma sessão sai daqui. */
  qrPoll(secret: string): Promise<QrLoginPollStatus> {
    const body: Schemas['PollQrLoginRequest'] = { secret };
    return this.send('POST', '/auth/qr/poll', { body });
  }

  /**
   * Quem está no computador confirmou a conta mostrada: a resposta traz o token de acesso e o cookie de refresh vem junto.
   * 409 se este navegador já tem uma sessão viva (o cookie dela fica como está).
   */
  qrConfirm(secret: string): Promise<QrLoginPoll> {
    const body: Schemas['PollQrLoginRequest'] = { secret };
    return this.openSession('/auth/qr/confirm', body);
  }

  /** O celular (logado) vê o que o computador informou antes de confirmar. */
  qrInfo(token: string, code: string): Promise<QrLoginInfo> {
    const body: Schemas['QrLoginCodeRequest'] = { code };
    return this.send('POST', '/auth/qr/info', { token, body });
  }

  /**
   * Confirma a entrada do computador. Com passkey a API pede a confirmação (o `AuthService` abre o diálogo e repete); sem
   * passkey e com a sessão antiga, pede a senha.
   */
  qrApprove(token: string, code: string, password: string | null): Promise<void> {
    const body: Schemas['ApproveQrLoginRequest'] = { code, password };
    return this.send('POST', '/auth/qr/approve', { token, body });
  }

  qrDeny(token: string, code: string): Promise<void> {
    const body: Schemas['QrLoginCodeRequest'] = { code };
    return this.send('POST', '/auth/qr/deny', { token, body });
  }

  guestInvites(token: string): Promise<readonly GuestInviteSummary[]> {
    return this.send('GET', '/guest-invites', { token });
  }

  /** Gerar o convite concede acesso: a API pede a confirmação com a passkey (o `AuthService` abre o diálogo e repete). */
  createGuestInvite(token: string, displayName: string): Promise<GuestInviteCreated> {
    const body: Schemas['CreateGuestInviteRequest'] = { displayName };
    return this.send('POST', '/guest-invites', { token, body });
  }

  revokeGuestInvite(token: string, id: string): Promise<void> {
    return this.send('POST', `/guest-invites/${encodeURIComponent(id)}/revoke`, { token });
  }

  guests(token: string): Promise<readonly GuestSummary[]> {
    return this.send('GET', '/guests', { token });
  }

  revokeGuest(token: string, id: string): Promise<void> {
    return this.send('POST', `/guests/${encodeURIComponent(id)}/revoke`, { token });
  }

  /** Pausa a conta do convidado (reversível): ele não entra nem renova a sessão até ser retomado. */
  pauseGuest(token: string, id: string): Promise<void> {
    return this.send('POST', `/guests/${encodeURIComponent(id)}/pause`, { token });
  }

  resumeGuest(token: string, id: string): Promise<void> {
    return this.send('POST', `/guests/${encodeURIComponent(id)}/resume`, { token });
  }

  sessions(token: string, guestId: string | null = null): Promise<readonly LoginSession[]> {
    const path = guestId === null ? '/sessions' : `/guests/${encodeURIComponent(guestId)}/sessions`;
    return this.send('GET', path, { token });
  }

  revokeSession(token: string, id: string, guestId: string | null = null): Promise<void> {
    const path =
      guestId === null
        ? `/sessions/${encodeURIComponent(id)}/revoke`
        : `/guests/${encodeURIComponent(guestId)}/sessions/${encodeURIComponent(id)}/revoke`;
    return this.send('POST', path, { token });
  }

  revokeOtherSessions(token: string): Promise<void> {
    return this.send('POST', '/sessions/others/revoke', { token });
  }

  /** `factor`: o código do aplicativo ou de recuperação, que a API pede (428) às contas com o autenticador ativo. */
  changePassword(
    token: string,
    currentPassword: string,
    newPassword: string,
    factor?: string,
  ): Promise<void> {
    const body: Schemas['ChangePasswordRequest'] = {
      currentPassword,
      newPassword,
      ...(factor ? secondFactorOf(factor) : {}),
    };
    return this.send('POST', '/me/password', { token, body });
  }

  startTotp(token: string, password: string): Promise<TotpEnrollment> {
    return this.send('POST', '/me/totp/start', { token, body: { password } });
  }

  totpStatus(token: string): Promise<TotpStatus> {
    return this.send('GET', '/me/totp', { token });
  }

  confirmTotp(token: string, code: string): Promise<TotpCodes> {
    return this.send('POST', '/me/totp/confirm', { token, body: { code } });
  }

  /** Desliga o autenticador da conta; `factor` é um código do aplicativo ou de recuperação. */
  disableTotp(token: string, password: string, factor: string): Promise<void> {
    const body: Schemas['ManageTotpRequest'] = { password, ...secondFactorOf(factor) };
    return this.send('POST', '/me/totp/disable', { token, body });
  }

  /** Troca todos os códigos de recuperação; os novos só vêm nesta resposta. */
  renewRecoveryCodes(token: string, password: string, factor: string): Promise<TotpCodes> {
    const body: Schemas['ManageTotpRequest'] = { password, ...secondFactorOf(factor) };
    return this.send('POST', '/me/totp/recovery-codes', { token, body });
  }

  info(): Promise<ModuleInfo> {
    return this.send('GET', '/info');
  }

  /** A versão publicada é pública e serve para mostrar exatamente o produto que está em execução. */
  async deploymentVersion(): Promise<DeploymentVersion> {
    let response: Response;
    try {
      response = await this.doFetch('/health/version', {
        headers: { Accept: 'application/json, application/problem+json' },
        cache: 'no-store',
        credentials: 'same-origin',
      });
    } catch {
      this.connectivity.reportRequestFailure();
      throw networkProblem();
    }
    if (isFromProxy(response)) throw networkProblem();
    this.connectivity.reportRequestSuccess();

    if (!response.ok) {
      throw problemFrom(
        response.status,
        await readJson(response),
        response.headers.get('Retry-After'),
      );
    }
    return (await readJson(response)) as DeploymentVersion;
  }

  stepUpOptions(token: string, action: string): Promise<WebAuthnChallenge> {
    const body: Schemas['RequestStepUpRequest'] = { action };
    return this.send('POST', '/step-up/options', { token, body });
  }

  stepUpComplete(
    token: string,
    challengeId: string,
    credential: unknown,
  ): Promise<StepUpConfirmation> {
    // A credencial do WebAuthn chega como o navegador a serializa; o servidor a valida.
    const body = { challengeId, credential } as Schemas['ConfirmStepUpRequest'];
    return this.send('POST', '/step-up/complete', { token, body });
  }

  /**
   * O passo forte do CONVIDADO, que não tem passkey: digitar a senha de novo. Vale poucos minutos, só nesta sessão e só
   * para as ações da lista fechada da API (hoje, aprovar o pareamento do próprio PC); o dono usa a passkey.
   */
  stepUpWithPassword(token: string, action: string, password: string): Promise<StepUpConfirmation> {
    const body: Schemas['ConfirmStepUpWithPasswordRequest'] = { action, password };
    return this.send('POST', '/step-up/password', { token, body });
  }

  passkeys(token: string): Promise<readonly PasskeySummary[]> {
    return this.send('GET', '/passkeys', { token });
  }

  /** Cadastro pede a senha de novo: sessão roubada não consegue registrar a passkey do atacante. */
  registrationOptions(token: string, password: string): Promise<WebAuthnChallenge> {
    const body: Schemas['BeginPasskeyRegistrationRequest'] = { password };
    return this.send('POST', '/passkeys/registration/options', { token, body });
  }

  registrationComplete(
    token: string,
    challengeId: string,
    name: string | null,
    credential: unknown,
  ): Promise<PasskeySummary> {
    const body = { challengeId, name, credential } as Schemas['CompletePasskeyRegistrationRequest'];
    return this.send('POST', '/passkeys/registration/complete', { token, body });
  }

  renamePasskey(token: string, id: string, name: string): Promise<PasskeySummary> {
    const body: Schemas['RenamePasskeyRequest'] = { name };
    return this.send('PATCH', `/passkeys/${encodeURIComponent(id)}`, { token, body });
  }

  removePasskey(token: string, id: string): Promise<void> {
    return this.send('DELETE', `/passkeys/${encodeURIComponent(id)}`, { token });
  }

  /**
   * Entrada que abre uma sessão nova (senha, convite, QR): manda a chave pública de um par recém-gerado e, se a entrada
   * deu certo (veio token de acesso), guarda o par no aparelho no lugar do anterior. A chave é por sessão: a API a amarra
   * à família do refresh que nasce aqui.
   */
  private async openSession<T extends object>(path: string, body: unknown): Promise<T> {
    this.opening ??= this.deviceKeys.create();
    const key = await this.opening;
    const headers = key ? { [DEVICE_KEY_HEADER]: key.publicKey } : undefined;
    // Sob o mesmo bloqueio entre abas da renovação: a resposta desta entrada não se cruza com a de outra aba, e o cookie
    // que fica no navegador é sempre o da última a terminar (as outras abas o seguem pelo aviso de entrada).
    const [result, stored] = await underSessionLock(globalThis.navigator?.locks, async () => {
      const answer = await this.send<T>('POST', path, { body, headers }).catch((error: unknown) => {
        // A sessão pode ter nascido com este par sem a resposta chegar: a próxima entrada, talvez de outra conta, leva outro.
        const status = problemOf(error)?.status ?? 0;
        if (status === 0 || status >= 500) this.opening = null;
        throw error;
      });
      const signedIn =
        typeof (answer as { accessToken?: unknown } | null)?.accessToken === 'string';
      // Ainda sob o bloqueio: outra aba que espera por ele para terminar uma saída antiga já não encontra a marca e não
      // encerra a sessão que acabou de nascer.
      if (!signedIn) return [answer, null] as const;
      this.signOutMark.clear();
      this.opening = null;
      // O par da sessão anterior deixa de valer aqui, sob o bloqueio. Sem onde guardar o novo, a sessão vale do mesmo jeito:
      // só não terá recuperação.
      const commit = (key ? key.commit() : this.deviceKeys.discard()).catch(() => undefined);
      return [answer, { commit }] as const;
    });
    await stored?.commit;
    return result;
  }

  private async send<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json, application/problem+json',
      ...options.headers,
    };
    if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
    if (method === 'POST' && (path.startsWith('/auth/') || path === ACCEPT_INVITE_PATH)) {
      headers[CLIENT_HEADER] = CLIENT_HEADER_VALUE;
      // Entrada e renovação dizem o aparelho e se o app está instalado: é o que o dono vê em Pessoas e Sessões. A API
      // ignora o que não reconhece, então um valor estranho nunca atrapalha a renovação.
      const env = currentClientEnvHeader();
      if (env) headers[CLIENT_ENV_HEADER] = env;
    }
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    // Escritas reenviáveis (perfil, convites, sessões, passkeys) exigem a chave; o reenvio da mesma ação a reaproveita.
    const ticket = this.idempotency.begin(method, `${IDENTITY_BASE}${path}`, body ?? '');
    if (ticket.key !== null) headers[IDEMPOTENCY_HEADER] = ticket.key;

    let response: Response;
    try {
      response = await this.doFetch(`${IDENTITY_BASE}${path}`, {
        method,
        headers,
        body,
        cache: 'no-store',
        credentials: 'same-origin',
        signal: options.signal,
      });
    } catch {
      // Sem resposta: o serviço de conexão decide entre "offline" e "servidor acordando".
      this.connectivity.reportRequestFailure();
      ticket.settle(0);
      throw networkProblem();
    }
    if (isFromProxy(response)) {
      ticket.settle(0);
      throw networkProblem();
    }
    this.connectivity.reportRequestSuccess();

    // Um 401 escrito no caminho (proxy, portal de rede) não diz nada sobre a sessão: vale como falta de resposta.
    if (
      response.status === 401 &&
      path.startsWith(REFRESH_PATH) &&
      !response.headers.get('Content-Type')?.includes(PROBLEM_TYPE)
    ) {
      ticket.settle(0);
      throw networkProblem();
    }
    if (!response.ok) {
      const problem = problemFrom(
        response.status,
        await readJson(response),
        response.headers.get('Retry-After'),
      );
      ticket.settle(problem.status, problem.kind);
      throw problem;
    }
    ticket.settle(response.status);
    if (response.status === 204) return undefined as T;
    return (await readJson(response)) as T;
  }
}

/** Seis dígitos são o código do aplicativo; qualquer outro texto é tratado como código de recuperação. */
function secondFactorOf(factor: string): { totpCode: string } | { recoveryCode: string } {
  return /^\d{6}$/.test(factor) ? { totpCode: factor } : { recoveryCode: factor };
}

/** Um 502, 503 ou 504 sem JSON foi escrito no caminho (o proxy, com o servidor fora): não é sinal de que ele voltou. */
function isFromProxy(response: Response): boolean {
  return (
    [502, 503, 504].includes(response.status) &&
    !response.headers.get('Content-Type')?.includes('json')
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
