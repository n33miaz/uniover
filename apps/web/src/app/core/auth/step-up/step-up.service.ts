import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  EnvironmentInjector,
  Injectable,
  createComponent,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { UnsavedWork } from '../../pwa/unsaved-work';
import { SessionState } from '../../session/session-state';
import { closeDialog, leaveDialog } from '../../../shared/ui/dialog-motion';
import { ApiProblem, problemOf } from '../api-problem';
import { AuthApi, WebAuthnChallenge } from '../auth-api';
import { AuthService } from '../auth.service';
import { GUEST_PASSKEY_ACTIONS, PEOPLE_MANAGER_ACTIONS } from './guest-passkey-actions';
import { StepUpDialog } from './step-up-dialog';
import {
  assertionToJson,
  attestationToJson,
  isWebAuthnAvailable,
  toCreationOptions,
  toRequestOptions,
} from './webauthn';

export type StepUpPhase =
  | 'preparing'
  | 'ready'
  | 'confirming'
  | 'unavailable'
  | 'blocked'
  | 'no-passkey'
  | 'registration'
  | 'registering';

/** O que deu errado na última tentativa (a mensagem de cada um vem do diálogo, em pt-BR). */
export type StepUpError = 'cancelled' | 'refused' | 'network' | 'failed';

interface Pending {
  readonly action: string;
  readonly target: string | undefined;
  readonly promise: Promise<boolean>;
  readonly settle: (confirmed: boolean) => void;
  readonly dialog: ReturnType<typeof createComponent<StepUpDialog>>;
  readonly opener: Element | null;
  challenge: WebAuthnChallenge | null;
}

/**
 * Confirmação de ação perigosa com a passkey. A confirmação vale minutos, não a sessão (a API é quem conta
 * o prazo). `confirm(action)` abre um diálogo acessível e devolve `true` só se a API aceitou a confirmação;
 * quando falta uma passkey, o mesmo diálogo oferece o cadastro antes de confirmar.
 *
 * O desafio é buscado quando o diálogo abre, e não ao tocar em "Confirmar": o Safari só deixa o autenticador
 * abrir se `navigator.credentials.get` roda logo depois do toque, sem rede no meio.
 */
@Injectable({ providedIn: 'root' })
export class StepUpService {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);

  readonly phase = signal<StepUpPhase>('preparing');
  readonly error = signal<StepUpError | null>(null);
  readonly registrationError = signal<string | null>(null);
  readonly action = signal<string | null>(null);

  private pending: Pending | null = null;
  private readonly unsaved = inject(UnsavedWork);
  private registrationAttempt = 0;
  /** Só existe enquanto um diálogo ainda está saindo da tela; o pedido seguinte espera o fim para abrir o dele. */
  private leaving: Promise<void> | null = null;

  constructor() {
    // Um diálogo de confirmação aberto (passkey) não é recarregado nem trocado por baixo da pessoa (serviço da raiz: vive com o app).
    this.unsaved.register(() => this.pending !== null, 'secret');
  }

  /**
   * `target`: the one thing the confirmation is worth for, in the actions that the API ties to one. `signal` gives up this request
   * alone, on the screen or still waiting for its turn, where it answers `false` without ever opening.
   */
  confirm(action: string, target?: string, signal?: AbortSignal): Promise<boolean> {
    // Fora da lista fechada a API recusa o convidado: sem diálogo, quem pediu mostra a própria recusa.
    const allowed =
      !this.session.isGuest() ||
      GUEST_PASSKEY_ACTIONS.includes(action) ||
      (this.session.manages('people') && PEOPLE_MANAGER_ACTIONS.includes(action));
    if (!allowed || signal?.aborted) {
      return Promise.resolve(false);
    }
    if (this.pending) {
      // Já há um diálogo aberto: o pedido seguinte espera a vez em vez de empilhar diálogos.
      return this.pending.promise.then(() => this.confirm(action, target, signal));
    }
    if (this.leaving) return this.leaving.then(() => this.confirm(action, target, signal));
    const answer = this.open(action, target);
    const own = this.pending;
    const giveUp = () => {
      if (this.pending === own) this.finish(false);
    };
    signal?.addEventListener('abort', giveUp, { once: true });
    return answer;
  }

  /** Botão "Confirmar" do diálogo. */
  async submit(): Promise<void> {
    const pending = this.pending;
    const win = this.doc.defaultView;
    if (!pending?.challenge || !win || this.phase() !== 'ready') return;

    const challenge = pending.challenge;
    this.phase.set('confirming');
    this.error.set(null);
    try {
      const credential = (await win.navigator.credentials.get({
        publicKey: toRequestOptions(challenge.options),
      })) as PublicKeyCredential | null;
      if (!credential) throw new DOMException('sem credencial', 'NotAllowedError');
      const body = assertionToJson(credential);
      await this.auth.authorized(
        (token) => this.api.stepUpComplete(token, challenge.challengeId, body),
        { stepUp: false },
      );
      this.finish(true);
    } catch (error) {
      if (this.pending !== pending) return;
      this.error.set(classify(error));
      if (error instanceof ApiProblem) {
        // A API gasta o desafio a cada tentativa de confirmar; para tentar de novo é preciso um novo.
        pending.challenge = null;
        await this.prepare(pending);
      } else {
        this.phase.set('ready');
      }
    }
  }

  /** "Tentar de novo" quando o desafio não pôde ser buscado por falta de rede. */
  async retry(): Promise<void> {
    const pending = this.pending;
    if (!pending || this.phase() !== 'blocked') return;
    this.error.set(null);
    await this.prepare(pending);
  }

  startRegistration(): void {
    if (!this.pending || this.phase() !== 'no-passkey') return;
    this.error.set(null);
    this.registrationError.set(null);
    this.phase.set('registration');
  }

  cancelRegistration(): void {
    if (this.phase() !== 'registration' && this.phase() !== 'registering') return;
    this.registrationAttempt++;
    this.registrationError.set(
      $localize`:@@auth.step-up.registration.cancelled:Cadastro cancelado.`,
    );
    this.phase.set('no-passkey');
  }

  async register(password: string): Promise<void> {
    const pending = this.pending;
    const credentials = this.doc.defaultView?.navigator.credentials;
    if (!pending || !credentials?.create || !password || this.phase() !== 'registration') return;

    const attempt = ++this.registrationAttempt;
    this.phase.set('registering');
    try {
      const challenge = await this.auth.authorized(
        (token) => this.api.registrationOptions(token, password),
        { stepUp: false },
      );
      if (this.pending !== pending || this.registrationAttempt !== attempt) return;
      const credential = (await credentials.create({
        publicKey: toCreationOptions(challenge.options),
      })) as PublicKeyCredential | null;
      if (this.pending !== pending || this.registrationAttempt !== attempt) return;
      if (!credential) throw new DOMException('sem credencial', 'NotAllowedError');
      const body = attestationToJson(credential);
      await this.auth.authorized(
        (token) => this.api.registrationComplete(token, challenge.challengeId, null, body),
        { stepUp: false },
      );
    } catch (error) {
      if (this.pending !== pending || this.registrationAttempt !== attempt) return;
      this.registrationError.set(registrationErrorText(error));
      this.phase.set('no-passkey');
      return;
    }
    if (this.pending === pending && this.registrationAttempt === attempt) {
      await this.prepare(pending);
    }
  }

  /** Leva às passkeys da conta, em Ajustes, encerrando o pedido sem confirmar. */
  openSettings(): void {
    this.finish(false);
    void this.router.navigateByUrl('/ajustes/seguranca');
  }

  /** Botão "Cancelar" e tecla Esc. */
  cancel(): void {
    this.finish(false);
  }

  /** Resolves once a dialog that is leaving is gone: until then the page under it takes no focus. */
  gone(): Promise<void> {
    return this.leaving ?? Promise.resolve();
  }

  private open(action: string, target: string | undefined): Promise<boolean> {
    let settle!: (confirmed: boolean) => void;
    const promise = new Promise<boolean>((resolve) => (settle = resolve));
    const dialog = createComponent(StepUpDialog, { environmentInjector: this.environment });
    const pending: Pending = {
      action,
      target,
      promise,
      settle,
      dialog,
      opener: this.doc.activeElement,
      challenge: null,
    };
    this.pending = pending;
    this.action.set(action);
    this.error.set(null);
    this.registrationError.set(null);
    this.appRef.attachView(dialog.hostView);
    this.doc.body.appendChild(dialog.location.nativeElement as Node);

    if (!isWebAuthnAvailable(this.doc.defaultView)) {
      this.phase.set('unavailable');
    } else {
      this.phase.set('preparing');
      void this.prepare(pending);
    }
    return promise;
  }

  private async prepare(pending: Pending): Promise<void> {
    if (this.phase() !== 'ready') this.phase.set('preparing');
    try {
      pending.challenge = await this.auth.authorized(
        (token) =>
          pending.target
            ? this.api.stepUpOptions(token, pending.action, pending.target)
            : this.api.stepUpOptions(token, pending.action),
        { stepUp: false },
      );
      if (this.pending === pending) this.phase.set('ready');
    } catch (error) {
      if (this.pending !== pending) return;
      const problem = problemOf(error);
      if (problem?.kind === 'no-passkey') {
        this.error.set(null);
        this.phase.set(
          this.doc.defaultView?.navigator.credentials?.create ? 'no-passkey' : 'unavailable',
        );
        return;
      }
      this.error.set(classify(error));
      this.phase.set('blocked');
    }
  }

  /**
   * Encerra o pedido. A resposta sai na hora (a ação protegida segue sem esperar), mas o diálogo ainda desce
   * antes de sair do DOM; o texto dele (`action`) e o foco de quem o abriu só se mexem depois disso.
   */
  private finish(confirmed: boolean): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.settle(confirmed);

    let gone = false;
    let release!: () => void;
    const left = new Promise<void>((resolve) => (release = resolve));
    const teardown = () => {
      gone = true;
      this.appRef.detachView(pending.dialog.hostView);
      pending.dialog.destroy();
      this.action.set(null);
      this.leaving = null;
      // O diálogo some do DOM; devolve o foco a quem o abriu.
      if (pending.opener instanceof HTMLElement && pending.opener.isConnected) {
        pending.opener.focus();
      }
      release();
    };
    const element = (pending.dialog.location.nativeElement as HTMLElement).querySelector('dialog');
    if (element)
      leaveDialog(element, () => {
        closeDialog(element);
        teardown();
      });
    else teardown();
    if (!gone) this.leaving = left;
  }
}

function registrationErrorText(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'TimeoutError') {
      return $localize`:@@auth.step-up.registration.timeout:O tempo para cadastrar a passkey acabou. Tente de novo.`;
    }
    if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
      return $localize`:@@auth.step-up.registration.interrupted:O cadastro foi cancelado ou demorou demais. Tente de novo.`;
    }
  }
  const problem = problemOf(error);
  if (problem) {
    if (problem.kind === 'invalid-password') {
      return $localize`:@@auth.step-up.registration.invalid-password:Senha incorreta.`;
    }
    if (problem.kind === 'login-locked') {
      return $localize`:@@auth.step-up.registration.locked:Conta bloqueada por um tempo, por causa de tentativas erradas.`;
    }
    if (problem.status === 429) {
      return $localize`:@@auth.step-up.registration.rate-limited:Muitas tentativas seguidas. Espere um pouco.`;
    }
    if (problem.isNetwork) {
      return $localize`:@@auth.step-up.registration.network:Sem conexão. Tente de novo.`;
    }
    if (problem.kind === 'passkey-registration-failed') {
      return $localize`:@@auth.step-up.registration.refused:O cadastro da passkey foi recusado. O desafio pode ter expirado. Tente de novo.`;
    }
  }
  return $localize`:@@auth.step-up.registration.failed:Não foi possível cadastrar a passkey. Tente de novo.`;
}

function classify(error: unknown): StepUpError {
  if (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'AbortError')
  ) {
    return 'cancelled';
  }
  const problem = problemOf(error);
  if (problem) {
    if (problem.isNetwork) return 'network';
    if (problem.kind === 'step-up-failed') return 'refused';
  }
  return 'failed';
}
