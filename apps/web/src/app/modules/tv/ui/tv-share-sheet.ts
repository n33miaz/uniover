import {
  Component,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import { AuthApi } from '../../../core/auth/auth-api';
import { AuthService } from '../../../core/auth/auth.service';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { TvMember, TvPeople, tvPeopleError } from '../../../core/tv-people/tv-people';
import { TvShareApi, TvShareLink } from '../data/tv-share-api';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { TvPeopleList } from './tv-people-list';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/** A confirmação que a API aceita com a senha, de quem não é administrador (as outras pedem a passkey). */
const PASSWORD_ACTION = 'devices.pair-self';

/**
 * O conteúdo da folha "Compartilhar TV" (vai dentro de um `TvPanel`), para quem é dono da TV: quem a usa, os links que
 * esperam alguém e o botão de criar outro. O administrador escolhe quem a usa em `TvPeopleList`; os outros donos, a quem a
 * API só deixa tirar, têm a lista com "Remover". O link novo aparece uma vez só e vive só nesta folha: o segredo vai no fragmento,
 * que o navegador nunca envia a ninguém. A confirmação do administrador (passkey) vem do interceptador; a das outras contas
 * é a senha, pedida aqui, e depois dela o que a pessoa pediu é repetido.
 */
@Component({
  selector: 'app-tv-share-sheet',
  imports: [LoadingFrame, Skeleton, TvPeopleList],
  templateUrl: './tv-share-sheet.html',
  styleUrl: './tv-share-sheet.css',
})
export class TvShareSheet implements OnInit {
  private readonly api = inject(TvShareApi);
  private readonly tvPeople = inject(TvPeople);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly session = inject(SessionState);
  private readonly keep = viewChild<ElementRef<HTMLButtonElement>>('keep');
  private readonly passwordField = viewChild<ElementRef<HTMLInputElement>>('passwordField');

  readonly tvId = input.required<string>();

  protected readonly me = this.session.accountId;
  /** O dono da TV que também administra as pessoas. */
  protected readonly admin = computed(() => this.session.role() === 'owner');
  /** `null` enquanto a lista não chegou. */
  protected readonly members = signal<readonly TvMember[] | null>(null);
  protected readonly links = signal<readonly TvShareLink[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly newLink = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** A pessoa cujo acesso a folha pergunta se é para remover. */
  protected readonly removing = signal<string | null>(null);
  protected readonly password = signal('');
  /** O pedido que espera a senha. */
  protected readonly waiting = signal<(() => Promise<unknown>) | null>(null);
  protected readonly canSend = typeof navigator.share === 'function';
  protected readonly dates = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  constructor() {
    registerUnsavedWork(() => this.newLink() !== null, 'secret');
    effect(() => this.passwordField()?.nativeElement.focus());
    // A pergunta começa no lado seguro.
    effect(() => this.keep()?.nativeElement.focus());
  }

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const [members, links] = await Promise.all([
        this.admin() ? [] : this.tvPeople.members(this.tvId()),
        this.api.links(this.tvId()),
      ]);
      this.members.set(members);
      this.links.set(links);
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected date(value: string): string {
    return this.dates.format(new Date(value));
  }

  protected create(): Promise<void> {
    return this.run(async () => {
      const { secret } = await this.api.createLink(this.tvId());
      this.copied.set(false);
      this.newLink.set(`${location.origin}/tv/convite#${secret}`);
    });
  }

  protected cancelLink(link: TvShareLink): Promise<void> {
    return this.run(() => this.api.revokeLink(this.tvId(), link.id));
  }

  protected keepMember(member: TvMember): void {
    this.removing.set(null);
    // O botão volta no próximo desenho.
    setTimeout(() => document.getElementById(`tv-share-remove-${member.userId}`)?.focus());
  }

  protected remove(member: TvMember): Promise<void> {
    this.removing.set(null);
    return this.run(() => this.tvPeople.change(this.tvId(), new Map([[member.userId, false]])));
  }

  protected async confirm(event: Event): Promise<void> {
    event.preventDefault();
    const request = this.waiting();
    if (!request || !this.password() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.authorized(
        (token) => this.authApi.stepUpWithPassword(token, PASSWORD_ACTION, this.password()),
        { stepUp: false },
      );
    } catch (error) {
      this.error.set(errorText(error));
      return;
    } finally {
      this.busy.set(false);
    }
    this.dismissPassword();
    await this.run(request);
  }

  protected dismissPassword(): void {
    this.password.set('');
    this.waiting.set(null);
    this.error.set(null);
  }

  protected async copy(link: string): Promise<void> {
    this.error.set(null);
    try {
      await navigator.clipboard.writeText(link);
      this.copied.set(true);
    } catch {
      this.error.set(
        $localize`:@@tv.share.copy-failed:Não deu para copiar. Toque no link, selecione e copie.`,
      );
    }
  }

  protected async send(url: string): Promise<void> {
    try {
      await navigator.share({ url });
    } catch {
      // A pessoa fechou a folha do aparelho: o link continua aqui.
    }
  }

  /** Faz o pedido e relê as listas. Sem a confirmação de quem usa senha, guarda o pedido e a pergunta. */
  private async run(request: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.dismissPassword();
    try {
      await request();
      await this.load();
    } catch (error) {
      const problem = problemOf(error);
      if (problem && isStepUpRequired(problem) && problem.action === PASSWORD_ACTION) {
        this.waiting.set(request);
      } else {
        this.error.set(errorText(error));
      }
    } finally {
      this.busy.set(false);
    }
  }
}

function errorText(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.kind === 'invalid-password') {
    return $localize`:@@tv.share.error.password:Senha incorreta. Confira e tente de novo.`;
  }
  if (problem?.kind === 'tv-too-many-share-links') {
    return $localize`:@@tv.share.error.too-many:Há links demais esperando. Cancele um e tente de novo.`;
  }
  return tvPeopleError(error, $localize`:@@tv.share.error.failed:Não deu certo. Tente de novo.`);
}
