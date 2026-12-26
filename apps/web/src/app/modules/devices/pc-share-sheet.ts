import {
  Component,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { PAIR_SELF_ACTION } from './guest-pair-sheet';
import {
  type PcMember,
  PcShareApi,
  type PcShareLink,
  type PcShareOption,
  type PcShareScope,
  optionsOf,
  scopesWith,
} from './pc-share-api';
import { PcShareHistory } from './pc-share-history';

/**
 * O link que abre a tela de aceitar. O segredo vai no fragmento, que o navegador nunca envia a ninguém; depois do ponto vai
 * o que a tela mostra antes do aceite (de quem é o computador e o que ele libera), porque a API só responde isso depois.
 */
export function pcShareUrl(
  secret: string,
  about: { pc: string; owner: string; scopes: readonly PcShareScope[] },
): string {
  const bytes = new TextEncoder().encode(JSON.stringify(about));
  const text = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${location.origin}/pc/convite#${secret}.${text}`;
}

/**
 * A folha "Compartilhar" de um computador, para quem o pareou: o que a outra pessoa vai poder, o link novo, quem usa o
 * computador, os links que esperam alguém e o histórico. Segue a da TV: o link novo aparece uma vez só, e a confirmação do administrador
 * (passkey) vem do interceptador; a das outras contas é a senha, pedida aqui, e depois dela o que foi pedido é repetido.
 */
@Component({
  selector: 'app-pc-share-sheet',
  imports: [LoadingFrame, PcShareHistory, Skeleton],
  templateUrl: './pc-share-sheet.html',
  styleUrl: './pc-share-sheet.css',
})
export class PcShareSheet {
  private readonly api = inject(PcShareApi);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly session = inject(SessionState);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly title = viewChild.required<ElementRef<HTMLElement>>('title');
  private readonly passwordField = viewChild<ElementRef<HTMLInputElement>>('passwordField');
  private readonly keep = viewChild<ElementRef<HTMLButtonElement>>('keep');
  private opener: Element | null = null;

  readonly pcId = input.required<string>();
  readonly name = input.required<string>();
  readonly closed = output<void>();

  protected readonly options: readonly { readonly id: PcShareOption; readonly label: string }[] = [
    { id: 'screen', label: $localize`:@@devices.share.screen:Ver a tela` },
    { id: 'power', label: $localize`:@@devices.share.power:Desligar e reiniciar` },
  ];
  /** O que o próximo link libera, além do controle. */
  protected readonly chosen = signal<ReadonlySet<PcShareOption>>(new Set());
  /** `null` enquanto a lista não chegou. */
  protected readonly members = signal<readonly PcMember[] | null>(null);
  protected readonly links = signal<readonly PcShareLink[]>([]);
  protected readonly loadFailed = signal(false);
  protected readonly newLink = signal<string | null>(null);
  protected readonly copied = signal(false);
  /** O id do link que está na tela: cancelado, ele sai de lá. */
  private newLinkId: string | null = null;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly password = signal('');
  /** O pedido que espera a senha. */
  protected readonly waiting = signal<(() => Promise<void>) | null>(null);
  /** A pessoa cujo acesso a folha pergunta se é para remover. */
  protected readonly removing = signal<string | null>(null);
  protected readonly canSend = typeof navigator.share === 'function';
  private readonly dates = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  constructor() {
    registerUnsavedWork(() => this.newLink() !== null, 'secret');
    effect(() => this.passwordField()?.nativeElement.focus());
    effect(() => this.keep()?.nativeElement.focus());
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      this.title().nativeElement.focus();
      onDialogBackdropClick(dialog, () => this.close());
      void this.load();
    });
  }

  protected close(event?: Event): void {
    event?.preventDefault();
    this.dismissPassword();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const [members, links] = await Promise.all([
        this.api.members(this.pcId()),
        this.api.links(this.pcId()),
      ]);
      this.members.set(members);
      this.links.set(links);
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected expires(link: PcShareLink): string {
    const time = this.dates.format(new Date(link.expiresAt));
    return $localize`:@@devices.share.expires:Vale até ${time}:time:`;
  }

  protected lastUse(member: PcMember): string {
    if (!member.lastUsedAt) return $localize`:@@devices.share.never-used:Ainda não usou`;
    const time = this.dates.format(new Date(member.lastUsedAt));
    return $localize`:@@devices.share.last-use:Último uso em ${time}:time:`;
  }

  /** O que um link libera, por extenso: "Controlar, ver a tela". */
  protected allows(link: PcShareLink): string {
    const control = $localize`:@@devices.share.allows-control:Controlar`;
    const names = this.options.filter(({ id }) => link.scopes.includes(id));
    return [control, ...names.map(({ label }) => label.toLowerCase())].join(', ');
  }

  protected pick(option: PcShareOption, event: Event): void {
    this.chosen.update((chosen) => withOption(chosen, option, isOn(event)));
  }

  protected create(): Promise<void> {
    return this.run(async () => {
      const scopes = scopesWith(this.chosen());
      const { id, secret } = await this.api.createLink(this.pcId(), scopes);
      const owner = this.session.user()?.displayName ?? '';
      this.copied.set(false);
      this.newLinkId = id;
      this.newLink.set(pcShareUrl(secret, { pc: this.name(), owner, scopes }));
    });
  }

  protected cancelLink(link: PcShareLink): Promise<void> {
    return this.run(async () => {
      try {
        await this.api.revokeLink(this.pcId(), link.id);
      } catch (error) {
        // Já usado ou vencido: some da tela do mesmo jeito.
        if (problemOf(error)?.status !== 404) throw error;
      }
      if (link.id === this.newLinkId) this.newLink.set(null);
    });
  }

  /** A chave só fica no lado novo depois de a API aceitar: até lá ela mostra o que vale. */
  protected async change(member: PcMember, option: PcShareOption, event: Event): Promise<void> {
    const toggle = event.target as HTMLInputElement;
    const scopes = scopesWith(withOption(optionsOf(member.scopes), option, toggle.checked));
    await this.run(() => this.api.setScopes(this.pcId(), member.userId, scopes));
    const now = this.members()?.find(({ userId }) => userId === member.userId);
    toggle.checked = now?.scopes.includes(option) ?? false;
  }

  protected async remove(member: PcMember): Promise<void> {
    await this.run(() => this.api.removeMember(this.pcId(), member.userId));
    this.removing.set(null);
    this.title().nativeElement.focus();
  }

  protected keepMember(member: PcMember): void {
    this.removing.set(null);
    const id = `pc-share-remove-${member.userId}`;
    // O botão volta no próximo desenho.
    setTimeout(() => document.getElementById(id)?.focus());
  }

  protected async confirm(event: Event): Promise<void> {
    event.preventDefault();
    const request = this.waiting();
    if (!request || !this.password() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.authorized(
        (token) => this.authApi.stepUpWithPassword(token, PAIR_SELF_ACTION, this.password()),
        { stepUp: false },
      );
    } catch (error) {
      if (this.waiting() === request) this.error.set(errorText(error));
      return;
    } finally {
      this.busy.set(false);
    }
    // Voltou ou fechou a folha durante a conferência: o pedido foi abandonado.
    if (this.waiting() !== request) return;
    this.dismissPassword();
    this.title().nativeElement.focus();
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
        $localize`:@@devices.share.copy-failed:Não deu para copiar. Toque no link, selecione e copie.`,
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
  private async run(request: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.dismissPassword();
    try {
      await request();
      await this.load();
    } catch (error) {
      const problem = problemOf(error);
      if (problem && isStepUpRequired(problem) && problem.action === PAIR_SELF_ACTION) {
        this.waiting.set(request);
      } else if (problem?.status === 404) {
        // Quem ou o que se pediu já não está lá: as listas mostram o que vale.
        await this.load();
      } else {
        this.error.set(errorText(error));
      }
    } finally {
      this.busy.set(false);
    }
  }
}

function isOn(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function withOption(
  options: ReadonlySet<PcShareOption>,
  option: PcShareOption,
  on: boolean,
): ReadonlySet<PcShareOption> {
  const next = new Set(options);
  if (on) next.add(option);
  else next.delete(option);
  return next;
}

function errorText(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.kind === 'invalid-password') {
    return $localize`:@@devices.share.error.password:Senha incorreta. Confira e tente de novo.`;
  }
  if (problem?.kind.endsWith('too-many-share-links')) {
    return $localize`:@@devices.share.error.too-many:Há links demais esperando. Cancele um e tente de novo.`;
  }
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@devices.share.error.unconfirmed:Faltou a confirmação. Nada mudou.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@devices.share.error.offline:Sem sinal. Tente de novo quando voltar.`;
  }
  return $localize`:@@devices.share.error.failed:Não deu certo. Tente de novo.`;
}
