import { DOCUMENT } from '@angular/common';
import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppHandover } from '../native/app-handover/app-handover.service';
import { readNativeShell } from '../native/native-shell';
import { InstallEnvInput, confirmedDevice, isInAppBrowser, isWindows } from '../pwa/install-env';
import { ANDROID_GUIDE } from '../pwa/install-guides';
import { AuthState } from './auth-state';

/**
 * What the last step of an invite says: `shell` it is the app already, and there is no step · `android` the file and how to
 * install it · `android-in-app` the page is inside another app: where to open it · `apple` how to use it on a computer ·
 * `windows` how to connect this computer · `plain` only the way in, which is also the answer for a device in doubt.
 */
export type InviteStep = 'shell' | 'android' | 'android-in-app' | 'apple' | 'windows' | 'plain';

export function inviteStep(env: InstallEnvInput): InviteStep {
  if (readNativeShell(env.userAgent) !== null) return 'shell';
  switch (confirmedDevice(env)) {
    case 'android':
      return isInAppBrowser(env) ? 'android-in-app' : 'android';
    case 'apple':
      return 'apple';
    case 'computer':
      return isWindows(env) ? 'windows' : 'plain';
    default:
      return 'plain';
  }
}

/** Where the person signs in: the app has a session of its own, and an invite without a module names no screen. */
const SIGN_IN = '/entrar';
/** The page of the invite: a browser without the app comes back to this step. */
const INVITE = '/convite';

/** The last step of an invite, "Tudo pronto": the next move for the device in the hands of the person. */
@Component({
  selector: 'app-invite-ready',
  imports: [AuthState, RouterLink],
  templateUrl: './invite-ready.html',
  styleUrl: './invite-ready.css',
})
export class InviteReady {
  private readonly handover = inject(AppHandover);
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly state = viewChild.required(AuthState);

  readonly step = input.required<InviteStep>();
  /** The screen of the module that the link named. */
  readonly path = input<string | null>(null);
  /** The page goes on by itself in a moment. */
  readonly leaving = input(false);
  /** The browser has just come back: it had no app to open. */
  readonly withoutApp = input(false);
  /** The person goes on in this browser. */
  readonly proceed = output<void>();

  protected readonly guide = ANDROID_GUIDE;
  protected readonly canOpenApp = this.handover.supported;
  /** The site without the scheme, shorter to type. */
  protected readonly site = this.win?.location.host ?? '';
  protected readonly installPage = `${this.site}/instalar`;
  protected readonly connectPage = `${this.site}/conectar`;
  protected readonly canCopy = typeof this.win?.navigator.clipboard?.writeText === 'function';
  protected readonly copied = signal('');

  protected readonly detail = computed(() =>
    this.leaving()
      ? $localize`:@@auth.invite.welcome.detail:Abrindo o UniOver…`
      : $localize`:@@auth.invite.ready.detail:Sua conta está criada.`,
  );
  protected readonly advice = computed(() =>
    this.withoutApp() && this.step() === 'android'
      ? $localize`:@@auth.invite.ready.without-app:O app ainda não está neste aparelho. Baixe e instale primeiro.`
      : null,
  );

  focus(): void {
    this.state().focus();
  }

  protected openApp(): void {
    this.handover.openScreen(this.path() ?? SIGN_IN, INVITE);
  }

  protected async copy(): Promise<void> {
    this.copied.set('');
    try {
      await this.win!.navigator.clipboard.writeText(`${this.win!.location.origin}/instalar`);
      this.copied.set($localize`:@@auth.invite.ready.copied:Endereço copiado.`);
    } catch {
      this.copied.set(
        $localize`:@@auth.invite.ready.copy-failed:Não deu para copiar: digite o endereço no navegador.`,
      );
    }
  }
}
