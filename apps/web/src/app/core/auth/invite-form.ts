import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { InviteError } from './accept-invite-banner';
import { problemOf } from './api-problem';
import { AuthField } from './auth-field';
import { AuthGlyph, AuthGlyphName } from './auth-glyph';
import { AuthMessages } from './auth-messages';
import { DISPLAY_NAME_INPUT_LIMIT } from './display-name';
import { InviteAccount } from './invite-account';
import { MIN_PASSWORD_LENGTH, checkPassword } from './password-strength';

/** Silêncio depois da última tecla para o leitor de tela falar do estado da senha: sem isto ele narraria cada letra. */
const ANNOUNCE_DELAY_MS = 900;

type Rule = 'pending' | 'met' | 'invalid';

/** O que o leitor de tela já ouviu sobre a senha: só se anuncia o que mudou desde então. */
interface PasswordAnnouncement {
  readonly met: boolean;
  readonly level: number;
  readonly match: boolean;
}

/**
 * The form that creates the account of an invite, with the check of the password and the notices. The page that shows it
 * provides the `InviteAccount` and sends it (`create`).
 */
@Component({
  selector: 'app-invite-form',
  imports: [AuthField, AuthGlyph, AuthMessages],
  templateUrl: './invite-form.html',
  styleUrl: './invite-form.css',
})
export class InviteForm {
  protected readonly account = inject(InviteAccount);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  private readonly nameField = viewChild<AuthField>('nameField');
  private readonly emailField = viewChild.required<AuthField>('emailField');
  private readonly passwordField = viewChild.required<AuthField>('passwordField');
  private readonly confirmationField = viewChild<AuthField>('confirmationField');
  private readonly sendButton = viewChild.required<ElementRef<HTMLElement>>('sendButton');
  private readonly messages = viewChild.required(AuthMessages);

  /** Besides the e-mail and the password: the password again, or the name of the person. */
  readonly asks = input<'confirmation' | 'name'>('confirmation');
  /** Sends what was typed. `false`: the page itself showed the answer. What it throws is shown here. */
  readonly create = input.required<() => Promise<boolean>>();

  protected readonly minLength = MIN_PASSWORD_LENGTH;
  protected readonly nameLimit = DISPLAY_NAME_INPUT_LIMIT;
  /** O que o leitor de tela ouve sobre a senha (região cortês, atualizada só quando a digitação para). */
  protected readonly announcement = signal('');

  protected readonly check = computed(() => checkPassword(this.account.password()));
  protected readonly strengthLabel = computed(() => {
    switch (this.check().level) {
      case 1:
        return $localize`:@@auth.invite.strength.weak:Fraca`;
      case 2:
        return $localize`:@@auth.invite.strength.fair:Razoável`;
      case 3:
        return $localize`:@@auth.invite.strength.good:Boa`;
      case 4:
        return $localize`:@@auth.invite.strength.strong:Forte`;
      default:
        return null;
    }
  });
  protected readonly lengthRule = computed<Rule>(() =>
    this.check().meetsMinimum ? 'met' : this.account.submitted() ? 'invalid' : 'pending',
  );

  protected readonly matches = computed(
    () =>
      this.account.confirmation().length > 0 &&
      this.account.confirmation() === this.account.password(),
  );
  /**
   * Situação da confirmação, em texto e tom. Conferir aparece na hora (é boa notícia); a divergência só depois de o
   * campo perder o foco (tom de aviso, âmbar) ou de um envio recusado (tom de erro, como as mensagens dos outros
   * campos), e some assim que as senhas conferem. Esta é a única indicação da divergência: o envio recusado não
   * abre faixa no alto, que ficaria repetindo a mesma coisa.
   */
  protected readonly confirmationStatus = computed<{
    readonly tone: 'ok' | 'warn' | 'bad';
    readonly icon: AuthGlyphName;
    readonly text: string;
  } | null>(() => {
    if (this.matches()) {
      return {
        tone: 'ok',
        icon: 'check-circle',
        text: $localize`:@@auth.invite.confirmation-match:As senhas conferem.`,
      };
    }
    if (!this.account.confirmationTouched() && !this.account.submitted()) return null;
    if (this.account.confirmation() === this.account.password()) return null;
    const refused = this.account.submitted();
    return {
      tone: refused ? 'bad' : 'warn',
      icon: refused ? 'alert-circle' : 'warning',
      text:
        this.account.confirmation().length === 0
          ? $localize`:@@auth.invite.confirmation-empty:Repita a senha para conferir.`
          : $localize`:@@auth.invite.confirmation-mismatch:As senhas ainda não são iguais.`,
    };
  });
  /** O campo da confirmação fica reprovado (borda e `aria-invalid`) sempre que o texto abaixo dele é de aviso ou de erro. */
  protected readonly confirmationInvalid = computed(() => {
    const tone = this.confirmationStatus()?.tone;
    return tone === 'warn' || tone === 'bad';
  });

  private announced: PasswordAnnouncement = { met: false, level: 0, match: false };
  private announceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.announceTimer));
  }

  /** A cada mudança nas senhas: a ajuda que aparece ou some muda a altura, e a fala espera a digitação parar. */
  protected passwordTyped(): void {
    this.scheduleAnnouncement();
    // Com o teclado aberto, a linha nova empurraria o botão de enviar para baixo dele; onde ele já aparece, nada se mexe.
    afterNextRender(() => this.sendButton().nativeElement.scrollIntoView?.({ block: 'nearest' }), {
      injector: this.injector,
    });
  }

  private scheduleAnnouncement(): void {
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => this.announce(), ANNOUNCE_DELAY_MS);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const { account } = this;
    if (account.busy() || account.blocked()) return;

    account.submitted.set(true);
    account.error.set(null);
    // Dado inválido: o foco vai para o primeiro campo com problema, sem ir ao servidor.
    const named = this.asks() === 'name';
    if (named && account.nameError()) return this.nameField()?.focus();
    if (account.emailError()) return this.emailField().focus();
    if (!this.check().meetsMinimum) return this.refuse('too-short', this.passwordField());
    if (!named && account.password() !== account.confirmation()) return this.refuseConfirmation();

    account.busy.set(true);
    try {
      if (await this.create()()) {
        account.password.set('');
        account.confirmation.set('');
      }
    } catch (error) {
      this.fail(error);
    } finally {
      account.busy.set(false);
    }
  }

  private refuse(kind: InviteError, field: AuthField): void {
    this.account.error.set(kind);
    field.focus();
  }

  /**
   * Senhas diferentes: a explicação já está no campo (o texto abaixo dele), então não há faixa. O foco espera a tela
   * desenhar essa explicação, para o leitor de tela ler o campo já com ela ligada (`aria-describedby`). Se o campo já
   * estava em foco (o envio saiu do próprio campo), o foco não muda nada e ninguém ouviria o motivo: ele vai então
   * para a região cortês, que antes era coberta pelo alerta da faixa.
   */
  private refuseConfirmation(): void {
    const field = this.confirmationField();
    if (field?.isFocused()) {
      this.speak(this.confirmationStatus()?.text ?? '');
      return;
    }
    afterNextRender(() => field?.focus(), { injector: this.injector });
  }

  /** Fala na região cortês mesmo repetindo a frase de antes: esvazia primeiro, para o leitor de tela notar a troca. */
  private speak(text: string): void {
    this.announcement.set('');
    afterNextRender(() => this.announcement.set(text), { injector: this.injector });
  }

  private fail(error: unknown): void {
    const { account } = this;
    account.refuse(problemOf(error));
    // A tela já mostra outra coisa (outro link chegou durante o envio): não há onde pôr o foco.
    if (this.destroyRef.destroyed) return;
    // O erro é anunciado (role="alert") e recebe o foco, para quem usa leitor de tela ou teclado.
    afterNextRender(
      () => {
        if (account.emailTaken()) this.emailField().focus(true);
        else if (account.nameRefused()) this.nameField()?.focus(true);
        else this.messages().focus();
      },
      { injector: this.injector },
    );
  }

  /** Fala só o que mudou desde a última vez: requisito cumprido ou pendente, força nova, senhas que passaram a conferir. */
  private announce(): void {
    const check = this.check();
    const now: PasswordAnnouncement = {
      met: check.meetsMinimum,
      level: check.level,
      match: this.matches(),
    };
    const before = this.announced;
    const parts: string[] = [];
    if (now.met !== before.met) {
      parts.push(
        now.met
          ? $localize`:@@auth.invite.live.met:Requisito cumprido: ao menos ${MIN_PASSWORD_LENGTH}:min: caracteres.`
          : $localize`:@@auth.invite.live.unmet:Requisito pendente: ao menos ${MIN_PASSWORD_LENGTH}:min: caracteres.`,
      );
    }
    if (now.met && now.level !== before.level) {
      parts.push(
        $localize`:@@auth.invite.live.strength:Força da senha: ${this.strengthLabel()}:label:.`,
      );
    }
    if (now.match !== before.match && this.account.confirmation().length > 0) {
      parts.push(
        now.match
          ? $localize`:@@auth.invite.live.match:As senhas conferem.`
          : $localize`:@@auth.invite.live.mismatch:As senhas não conferem.`,
      );
    }
    this.announced = now;
    if (parts.length > 0) this.announcement.set(parts.join(' '));
  }
}
