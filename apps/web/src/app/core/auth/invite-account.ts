import { Injectable, computed, signal } from '@angular/core';
import { InviteError, inviteBanner } from './accept-invite-banner';
import type { ApiProblem } from './api-problem';
import type { AuthCountdown } from './auth-notice';
import { isPlausibleEmail } from './auth-validation';
import { createCountdown, describeWait, formatCountdown } from './countdown';
import { displayNameIssue, displayNameIssueText } from './display-name';

/** O segredo do convite é base64url de 32 bytes (43 caracteres); qualquer coisa fora disso nem é enviada. */
export const INVITE_SECRET = /^[A-Za-z0-9_-]{20,64}$/;

/**
 * What was typed to create the account of an invite and what the server answered. The page provides it, so both outlive the
 * form: another link pasted in the same tab finds the fields filled, and the wait of the server still running.
 */
@Injectable()
export class InviteAccount {
  readonly name = signal('');
  readonly nameTouched = signal(false);
  /** The server refused the name: the message stays in the field until the person edits it. */
  readonly nameRefused = signal(false);
  readonly email = signal('');
  readonly password = signal('');
  readonly confirmation = signal('');
  readonly emailTouched = signal(false);
  readonly confirmationTouched = signal(false);
  /** Já tentou enviar: a partir daí os avisos de campo aparecem sem esperar o foco sair. */
  readonly submitted = signal(false);
  readonly busy = signal(false);
  readonly error = signal<InviteError | null>(null);
  /** A API recusou o e-mail (409): o aviso fica no campo até a pessoa editá-lo. */
  readonly emailTaken = signal(false);

  private readonly wait = createCountdown();
  private readonly waitTotal = signal(0);
  readonly blocked = computed(() => this.wait.remaining() > 0);
  readonly countdown = computed<AuthCountdown>(() => ({
    label: formatCountdown(this.wait.remaining()),
    words: describeWait(this.waitTotal()),
    total: this.waitTotal(),
  }));

  readonly nameError = computed(() => {
    if (this.nameRefused()) {
      return $localize`:@@auth.name.rejected:Esse nome não pode ser usado. Confira e tente de novo.`;
    }
    const issue = displayNameIssue(this.name());
    return issue && (issue === 'too-long' || this.nameTouched() || this.submitted())
      ? displayNameIssueText(issue)
      : null;
  });

  readonly emailError = computed(() => {
    if (this.emailTaken()) {
      return $localize`:@@auth.invite.email-taken-field:Escolha outro e-mail.`;
    }
    if (!this.emailTouched() && !this.submitted()) return null;
    const value = this.email().trim();
    if (value.length === 0) return $localize`:@@auth.invite.email-required:Informe o seu e-mail.`;
    return isPlausibleEmail(value)
      ? null
      : $localize`:@@auth.invite.email-format:Confira o e-mail: algo como nome@exemplo.com.`;
  });

  readonly banner = computed(() =>
    inviteBanner({
      emailTaken: this.emailTaken(),
      error: this.error(),
      waitTotal: this.waitTotal(),
      blocked: this.blocked(),
    }),
  );

  /** Another link: the limit is of the server, by address, so the notice of a wait that still runs stays. */
  renew(): void {
    if (!this.blocked()) this.error.set(null);
  }

  /** What the server answered, to be shown in the notice or in its field. */
  refuse(problem: ApiProblem | null): void {
    switch (problem?.status) {
      case 409:
        return this.emailTaken.set(true);
      case 400:
        if (problem.fieldErrors['name']) return this.nameRefused.set(true);
        return this.error.set('bad-request');
      case 429:
        this.error.set('rate-limited');
        this.waitTotal.set(Math.max(0, Math.ceil(problem.retryAfterSeconds ?? 0)));
        return this.wait.start(this.waitTotal());
      default:
        this.error.set(problem?.isNetwork ? 'network' : 'failed');
    }
  }
}
