import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { skip } from 'rxjs';
import { ModuleRegistry } from '../modules/module-registry';
import { AppHandover } from '../native/app-handover/app-handover.service';
import { INSTALL_ENV } from '../pwa/install-hint.service';
import { registerUnsavedWork } from '../pwa/unsaved-work';
import { ApiProblem } from './api-problem';
import { AuthField } from './auth-field';
import { AuthGlyph, AuthGlyphName } from './auth-glyph';
import { AuthLayout } from './auth-layout';
import { AuthBanner, AuthCountdown, AuthNotice } from './auth-notice';
import { AuthState } from './auth-state';
import { isPlausibleEmail } from './auth-validation';
import { AuthService } from './auth.service';
import { createCountdown, describeWait, formatCountdown } from './countdown';
import { inviteProgress } from './invite-progress';
import { InviteReady, inviteStep } from './invite-ready';
import { MIN_PASSWORD_LENGTH, checkPassword } from './password-strength';

/** O segredo do convite é base64url de 32 bytes (43 caracteres); qualquer coisa fora disso nem é enviada. */
const INVITE_SECRET = /^[A-Za-z0-9_-]{20,64}$/;

/** Quanto o "tudo pronto" sem nada a ler fica na tela antes de seguir sozinho (o botão "Continuar" segue na hora). */
export const WELCOME_MS = 1_200;

/** Silêncio depois da última tecla para o leitor de tela falar do estado da senha: sem isto ele narraria cada letra. */
const ANNOUNCE_DELAY_MS = 900;

type InviteView = 'form' | 'missing' | 'incomplete' | 'gone' | 'welcome';
/** O módulo do catálogo que o link nomeou. */
interface InvitedModule {
  readonly id: string;
  readonly title: string;
  readonly path: string;
}

type InviteError = 'too-short' | 'bad-request' | 'rate-limited' | 'network' | 'failed';
type Rule = 'pending' | 'met' | 'invalid';

/** O que o leitor de tela já ouviu sobre a senha: só se anuncia o que mudou desde então. */
interface PasswordAnnouncement {
  readonly met: boolean;
  readonly level: number;
  readonly match: boolean;
}

/**
 * Tela de aceite do convite do dono. O link traz o segredo no fragmento (`/convite#...`), que o navegador nunca
 * envia ao servidor nem a outro site; a tela o guarda só em memória, tira o fragmento do endereço e o manda no
 * corpo do pedido. A pessoa escolhe o próprio e-mail e a própria senha (o dono nunca a conhece) e, ao terminar, já
 * está dentro. A senha pode ser recuperada por e-mail depois.
 *
 * A tela tem cinco estados: o formulário; o endereço sem convite (`missing`) ou com convite fora do padrão
 * (`incomplete`); o convite que a API não aceita mais (`gone`); e o "tudo pronto" (`welcome`), que diz o próximo passo no aparelho da
 * pessoa (`InviteReady`) e espera a escolha dela; só segue sozinho quando não há nada a dizer.
 *
 * O link pode trazer a dica de um módulo (`/convite?m=tv#...`): quando ela vale, a tela diz o que o convite
 * libera, e o "tudo pronto" leva direto ao módulo (a convidada cai no controle da TV sem passar
 * pela Início). A dica não é segredo nem autoriza nada: quem abre o acesso continua sendo o segredo do fragmento.
 */
@Component({
  selector: 'app-accept-invite-page',
  imports: [RouterLink, AuthLayout, AuthField, AuthGlyph, AuthNotice, AuthState, InviteReady],
  templateUrl: './accept-invite.page.html',
  styleUrl: './accept-invite.page.css',
})
export class AcceptInvitePage {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly registry = inject(ModuleRegistry);
  private readonly injector = inject(Injector);
  private readonly handover = inject(AppHandover);
  private readonly win = inject(DOCUMENT).defaultView;

  private readonly emailField = viewChild<AuthField>('emailField');
  private readonly passwordField = viewChild<AuthField>('passwordField');
  private readonly confirmationField = viewChild<AuthField>('confirmationField');
  private readonly sendButton = viewChild<ElementRef<HTMLElement>>('sendButton');
  private readonly notice = viewChild(AuthNotice);
  private readonly stateBox = viewChild(AuthState);
  private readonly ready = viewChild(InviteReady);

  /** Só em memória: nunca em signal, em armazenamento ou na tela. */
  #secret: string | null = null;

  /** O módulo que a dica do link (`?m=`) nomeou, quando ele existe no catálogo e tem tela; `null` sem dica válida. */
  protected readonly invited = signal<InvitedModule | null>(null);

  /** O que o convite dá e o que vem depois, numa frase; com a dica do link ela diz o módulo. */
  protected readonly lead = computed(() => {
    const invited = this.invited();
    return invited
      ? $localize`:@@auth.invite.module-lead:Seu convite para usar ${invited.title}:title:: crie a conta e entre em seguida.`
      : $localize`:@@auth.invite.lead:Seu convite para o UniOver: crie a conta e entre em seguida.`;
  });

  /** O próximo passo neste aparelho, depois da conta criada. */
  protected readonly step = inviteStep(inject(INSTALL_ENV));
  /** O "tudo pronto" segue sozinho: acabou de aparecer e não tem nada a ler. */
  protected readonly leaving = signal(false);
  /** O navegador voltou para cá porque não havia app para abrir. */
  protected readonly withoutApp = this.route.snapshot.queryParamMap.has(this.handover.mark);

  protected readonly view = signal<InviteView>('form');
  protected readonly minLength = MIN_PASSWORD_LENGTH;

  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly confirmation = signal('');
  protected readonly emailTouched = signal(false);
  protected readonly confirmationTouched = signal(false);
  /** Já tentou enviar: a partir daí os avisos de campo aparecem sem esperar o foco sair. */
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<InviteError | null>(null);
  /** A API recusou o e-mail (409): o aviso fica no campo até a pessoa editá-lo. */
  protected readonly emailTaken = signal(false);
  /** O que o leitor de tela ouve sobre a senha (região cortês, atualizada só quando a digitação para). */
  protected readonly announcement = signal('');

  private readonly wait = createCountdown();
  private readonly waitTotal = signal(0);
  protected readonly blocked = computed(() => this.wait.remaining() > 0);
  protected readonly countdown = computed<AuthCountdown>(() => ({
    label: formatCountdown(this.wait.remaining()),
    words: describeWait(this.waitTotal()),
    total: this.waitTotal(),
  }));

  protected readonly check = computed(() => checkPassword(this.password()));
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
    this.check().meetsMinimum ? 'met' : this.submitted() ? 'invalid' : 'pending',
  );

  protected readonly matches = computed(
    () => this.confirmation().length > 0 && this.confirmation() === this.password(),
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
    if (!this.confirmationTouched() && !this.submitted()) return null;
    if (this.confirmation() === this.password()) return null;
    const refused = this.submitted();
    return {
      tone: refused ? 'bad' : 'warn',
      icon: refused ? 'alert-circle' : 'warning',
      text:
        this.confirmation().length === 0
          ? $localize`:@@auth.invite.confirmation-empty:Repita a senha para conferir.`
          : $localize`:@@auth.invite.confirmation-mismatch:As senhas ainda não são iguais.`,
    };
  });
  /** O campo da confirmação fica reprovado (borda e `aria-invalid`) sempre que o texto abaixo dele é de aviso ou de erro. */
  protected readonly confirmationInvalid = computed(() => {
    const tone = this.confirmationStatus()?.tone;
    return tone === 'warn' || tone === 'bad';
  });

  protected readonly emailError = computed(() => {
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

  protected readonly banner = computed<AuthBanner | null>(() => {
    // O e-mail recusado (409) explica o que fazer na faixa; o foco vai ao campo, que repete o essencial.
    if (this.emailTaken()) {
      return this.plain(
        'alert-circle',
        $localize`:@@auth.invite.error.email-taken:Este e-mail não pode ser usado.`,
        $localize`:@@auth.invite.error.email-taken-detail:O seu convite continua valendo: escolha outro e-mail e tente de novo.`,
        'warn',
      );
    }
    switch (this.error()) {
      case null:
        return null;
      case 'too-short':
        return this.plain(
          'alert-circle',
          $localize`:@@auth.invite.error.too-short:A senha precisa ter ao menos ${MIN_PASSWORD_LENGTH}:min: caracteres.`,
        );
      case 'bad-request':
        return this.plain(
          'alert-circle',
          $localize`:@@auth.invite.error.bad-request:Confira o e-mail e a senha digitados.`,
        );
      case 'rate-limited':
        return this.rateLimitBanner();
      case 'network':
        return this.plain(
          'wifi-off',
          $localize`:@@auth.invite.error.network:Sem conexão com o servidor.`,
          $localize`:@@auth.invite.error.network-detail:Verifique a sua internet e tente de novo.`,
          'warn',
        );
      default:
        return this.plain(
          'alert-circle',
          $localize`:@@auth.invite.error.failed:Não foi possível criar a conta agora.`,
          $localize`:@@auth.invite.error.failed-detail:Algo deu errado do nosso lado. Tente de novo em instantes.`,
          'warn',
        );
    }
  });

  private announced: PasswordAnnouncement = { met: false, level: 0, match: false };
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  private welcomeTimer: ReturnType<typeof setTimeout> | undefined;
  private continued = false;

  constructor() {
    // O segredo do convite só existe nesta memória (saiu do endereço): recarregar ou sair da tela o perde. Só conta enquanto o
    // formulário está à vista: um convite que não vale mais (410) ou já aceito não tem o que perder.
    registerUnsavedWork(() => this.#secret !== null && this.view() === 'form', 'secret');
    const fragment = this.route.snapshot.fragment;
    this.view.set(fragment ? 'form' : 'missing');
    if (fragment) this.readFragment(fragment);
    else this.resume();
    // Quem cola outro link de convite na mesma aba só muda o fragmento: a tela acompanha. (A emissão vazia que vem
    // de tirar o segredo do endereço é ignorada.)
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.readFragment(next));
    // A conta saiu deste navegador: o "tudo pronto" não é de quem chegar depois.
    effect(() => {
      if (this.view() !== 'welcome' || this.auth.status() !== 'anonymous') return;
      inviteProgress.clear(this.win);
      this.view.set('missing');
    });
    inject(DestroyRef).onDestroy(() => {
      this.wait.stop();
      clearTimeout(this.announceTimer);
      clearTimeout(this.welcomeTimer);
    });
  }

  /** A cada mudança nas senhas: a ajuda que aparece ou some muda a altura, e a fala espera a digitação parar. */
  protected passwordTyped(): void {
    this.scheduleAnnouncement();
    // Com o teclado aberto, a linha nova empurraria o botão de enviar para baixo dele; onde ele já aparece, nada se mexe.
    afterNextRender(() => this.sendButton()?.nativeElement.scrollIntoView?.({ block: 'nearest' }), {
      injector: this.injector,
    });
  }

  private scheduleAnnouncement(): void {
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => this.announce(), ANNOUNCE_DELAY_MS);
  }

  protected editEmail(): void {
    this.emailTaken.set(false);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const secret = this.#secret;
    if (this.busy() || this.blocked() || secret === null) return;

    this.submitted.set(true);
    this.error.set(null);
    // Dado inválido: o foco vai para o primeiro campo com problema, sem ir ao servidor.
    if (this.emailError()) return this.emailField()?.focus();
    if (!this.check().meetsMinimum) return this.refuse('too-short', this.passwordField());
    if (this.password() !== this.confirmation()) return this.refuseConfirmation();

    this.busy.set(true);
    try {
      await this.auth.acceptInvite(secret, this.email().trim(), this.password());
      this.password.set('');
      this.confirmation.set('');
      this.welcome();
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  /** Segue para o app: com dica de módulo, direto a ele (o convite da TV cai no controle); sem ela, à Início. */
  protected continueToApp(): void {
    if (this.continued) return;
    this.continued = true;
    clearTimeout(this.welcomeTimer);
    // Se a próxima tela não abrir (sem rede, por exemplo), o botão volta a valer.
    void this.router
      .navigateByUrl(this.invited()?.path ?? '/', { replaceUrl: true })
      .finally(() => (this.continued = false));
  }

  /** A dica do link só vale para módulo do catálogo com tela; o resto (módulo planejado, `m` inventado) é ignorado. */
  private findModule(hint: string | null): InvitedModule | null {
    if (!hint) return null;
    const definition = this.registry.find(hint);
    const path = definition ? this.registry.path(definition) : null;
    return definition && path ? { id: definition.id, title: definition.title, path } : null;
  }

  /** Recarregar o "tudo pronto", ou voltar a ele sem ter o app, cai nele de novo: o link já foi usado e o segredo se foi. */
  private resume(): void {
    if (this.withoutApp) {
      this.handover.cameBack();
      void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    }
    const module = inviteProgress.read(this.win);
    if (module === null) return;
    this.invited.set(this.findModule(module));
    this.view.set('welcome');
  }

  /** Guarda o segredo se ele tem a forma certa, escolhe a tela e o tira do endereço (e do histórico). */
  private readFragment(fragment: string): void {
    const valid = INVITE_SECRET.test(fragment);
    this.#secret = valid ? fragment : null;
    // Cada link traz a sua dica: lida junto do segredo, antes da navegação que tira os dois do endereço.
    this.invited.set(this.findModule(this.route.snapshot.queryParamMap.get('m')));
    // Outro convite aberto na aba do "tudo pronto" toma o lugar dele.
    clearTimeout(this.welcomeTimer);
    inviteProgress.clear(this.win);
    this.view.set(valid ? 'form' : 'incomplete');
    // O limite é do servidor, por IP, e não do convite: enquanto a espera corre, o aviso continua explicando o botão.
    if (!this.blocked()) this.error.set(null);
    void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
  }

  private welcome(): void {
    this.#secret = null;
    this.leaving.set(this.step === 'shell' || this.step === 'plain');
    this.view.set('welcome');
    if (this.step === 'shell') return this.continueToApp();
    inviteProgress.save(this.win, this.invited()?.id ?? null);
    afterNextRender(() => this.ready()?.focus(), { injector: this.injector });
    if (this.leaving()) this.welcomeTimer = setTimeout(() => this.continueToApp(), WELCOME_MS);
  }

  private refuse(kind: InviteError, field: AuthField | undefined): void {
    this.error.set(kind);
    field?.focus();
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
    const problem = error instanceof ApiProblem ? error : null;
    switch (problem?.status) {
      case 410:
        // Vencido, já usado ou revogado: a API não diz qual, e o convite não serve mais para nada.
        this.view.set('gone');
        afterNextRender(() => this.stateBox()?.focus(), { injector: this.injector });
        return;
      case 409:
        this.emailTaken.set(true);
        afterNextRender(() => this.emailField()?.focus(true), { injector: this.injector });
        return;
      case 400:
        this.error.set('bad-request');
        break;
      case 429:
        this.error.set('rate-limited');
        this.waitTotal.set(Math.max(0, Math.ceil(problem.retryAfterSeconds ?? 0)));
        this.wait.start(this.waitTotal());
        break;
      default:
        this.error.set(problem?.isNetwork ? 'network' : 'failed');
    }
    // O erro é anunciado (role="alert") e recebe o foco, para quem usa leitor de tela ou teclado.
    afterNextRender(() => this.notice()?.focus(), { injector: this.injector });
  }

  private plain(
    icon: AuthGlyphName,
    heading: string,
    detail: string | null = null,
    tone: 'bad' | 'warn' = 'bad',
  ): AuthBanner {
    return { tone, role: 'alert', icon, heading, detail, waiting: false };
  }

  /** Limite de tentativas: conta a espera e, quando ela acaba, vira "pronto" sozinha (sem tempo do servidor, só avisa). */
  private rateLimitBanner(): AuthBanner {
    if (this.waitTotal() > 0 && !this.blocked()) {
      return {
        tone: 'ok',
        role: 'status',
        icon: 'check-circle',
        heading: $localize`:@@auth.invite.wait-over:Pronto, você já pode tentar de novo.`,
        detail: null,
        waiting: false,
      };
    }
    return {
      tone: 'warn',
      role: 'alert',
      icon: 'clock',
      heading: $localize`:@@auth.invite.error.rate-limited:Muitas tentativas seguidas.`,
      detail: $localize`:@@auth.invite.error.rate-limited-detail:Espere um pouco antes de tentar de novo.`,
      waiting: this.blocked(),
    };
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
    if (now.match !== before.match && this.confirmation().length > 0) {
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
