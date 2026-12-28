import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthApi, GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { AccountTv, GuestPermissions, PeopleApi, PersonUsage } from './people-api';
import { homeModuleTitles } from './people-home';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { PeoplePermissionsSheet } from './people-permissions-sheet';
import { permissionSummary } from './people-permissions';
import { SettingsGlyph } from './settings-glyph';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { SessionsSection } from './sessions-section';

/** Um aviso curto: o texto e se é um erro (o erro vira alerta para o leitor de tela). */
interface Note {
  readonly text: string;
  readonly isError: boolean;
}

/**
 * Pessoas: quem já entrou, com a pausa, a retirada, as permissões e o uso de cada conta, e os convites ainda abertos, que se
 * podem cancelar. Convidar alguém é na Família (`/familia/convidar`).
 *
 * Abre para o dono e para quem administra pessoas (ADR 0051). Este só libera o que também tem, não vê os acessos e não mexe
 * no dono, em outro administrador nem em si mesmo.
 *
 * Só esconde o que o servidor também recusa: a API confere toda ação daqui (revogar, mudar permissões).
 */
@Component({
  selector: 'app-guests-section',
  imports: [
    NgTemplateOutlet,
    PeoplePermissionsSheet,
    RouterLink,
    SettingsGlyph,
    LoadingSkeleton,
    SessionsSection,
  ],
  templateUrl: './guests-section.html',
  styleUrls: ['./settings-shared.css', './guests-section.css'],
})
export class GuestsSection {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly people = inject(PeopleApi);
  private readonly session = inject(SessionState);
  private readonly registry = inject(ModuleRegistry);
  private readonly injector = inject(Injector);

  /** Quem abriu a folha de permissões: o foco volta para o botão quando ela fecha. */
  private sheetOpener: HTMLElement | null = null;

  protected readonly invites = signal<readonly GuestInviteSummary[] | null>(null);
  protected readonly guests = signal<readonly GuestSummary[] | null>(null);
  /** O uso de cada conta, por id. Falhar em lê-lo nunca atrapalha a lista de pessoas. */
  protected readonly usage = signal<ReadonlyMap<string, PersonUsage>>(new Map());
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  /** O aviso da última ação, no alto da lista. */
  protected readonly listNote = signal<Note | null>(null);

  protected readonly owner = computed(() => this.session.role() === 'owner');
  /** O que esta conta pode liberar; `null`: tudo (o dono). */
  protected readonly held = computed(() => (this.owner() ? null : this.session.permissions()));
  protected readonly editing = signal<GuestSummary | null>(null);
  protected readonly revokingInviteId = signal<string | null>(null);
  protected readonly revokingGuestId = signal<string | null>(null);
  protected readonly openedSessionGuestId = signal<string | null>(null);

  protected readonly pending = computed(() =>
    (this.invites() ?? []).filter((invite) => invite.status === 'pending'),
  );
  /** Quem tem acesso primeiro; quem foi revogado vai para o fim, sem mexer na ordem do resto. */
  protected readonly sortedGuests = computed(() =>
    [...(this.guests() ?? [])].sort(
      (a, b) => Number(a.disabledAt !== null) - Number(b.disabledAt !== null),
    ),
  );
  /** O nome de cada TV que a conta vê, para dizer quais um convite aberto compartilha. */
  private readonly tvs = signal<readonly AccountTv[]>([]);
  protected readonly dateFormat = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  constructor() {
    // Carrega quando há sessão confirmada (também quando uma sessão pendente é confirmada depois) e se sabe que a conta
    // administra pessoas: quem não administra nunca deve gerar essa chamada.
    effect(() => {
      if (
        this.session.status() === 'authenticated' &&
        this.session.manages('people') &&
        untracked(() => this.invites()) === null
      ) {
        untracked(() => void this.load());
      }
    });
  }

  protected summary(permissions: readonly string[]): string {
    return permissionSummary(permissions);
  }

  /** Só o dono mexe em quem também administra pessoas; ninguém mexe em si mesmo. */
  protected untouchable(guest: GuestSummary): boolean {
    return !this.owner() && (guest.managesPeople === true || guest.id === this.session.user()?.id);
  }

  protected timeLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.time-label:Tempo e uso de ${guest.displayName}:name:`;
  }

  /** As TVs que o convite aberto compartilha, pelo nome; a que não existe mais fica de fora. */
  protected sharedText(invite: GuestInviteSummary): string | null {
    const names = this.tvs()
      .filter((tv) => invite.tvIds?.includes(tv.id))
      .map((tv) => tv.name);
    if (names.length === 0) return null;
    return names.length === 1
      ? $localize`:@@settings.guests.shares-tv:TV compartilhada: ${names[0]}:name:`
      : $localize`:@@settings.guests.shares-tvs:TVs compartilhadas: ${names.join(', ')}:names:`;
  }

  protected expires(invite: GuestInviteSummary): string {
    return $localize`:@@settings.guests.invite-expires:Vale até ${this.dateFormat.format(new Date(invite.expiresAt))}:date:`;
  }

  protected revokeInviteLabel(invite: GuestInviteSummary): string {
    return $localize`:@@settings.guests.revoke-invite-label:Remover convite de ${invite.displayName}:name:`;
  }

  protected revokeGuestLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.revoke-guest-label:Tirar o acesso de ${guest.displayName}:name:`;
  }

  protected permissionsLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.permissions-label:Permissões de ${guest.displayName}:name:`;
  }

  protected revokeGuestQuestion(guest: GuestSummary): string {
    return $localize`:@@settings.guests.revoke-guest-question:Tirar o acesso de ${guest.displayName}:name:? A pessoa perde o acesso em poucos minutos.`;
  }

  protected async revokeInvite(invite: GuestInviteSummary): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.auth.authorized((token) => this.api.revokeGuestInvite(token, invite.id));
      this.revokingInviteId.set(null);
      await this.load();
      this.say($localize`:@@settings.guests.invite-revoked:Convite removido.`, false);
    } catch {
      this.say(
        $localize`:@@settings.guests.revoke-failed:Não foi possível fazer isso agora.`,
        true,
      );
    } finally {
      this.busy.set(false);
    }
  }

  protected pauseGuestLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.pause-label:Pausar o acesso de ${guest.displayName}:name:`;
  }

  protected resumeGuestLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.resume-label:Retomar o acesso de ${guest.displayName}:name:`;
  }

  /** Pausa ou retoma: a conta e as permissões ficam como estão, só o acesso para enquanto durar. */
  protected async togglePause(guest: GuestSummary): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const pausing = !guest.pausedAt;
    try {
      await this.auth.authorized((token) =>
        pausing ? this.api.pauseGuest(token, guest.id) : this.api.resumeGuest(token, guest.id),
      );
      await this.load();
      this.say(
        pausing
          ? $localize`:@@settings.guests.paused:Acesso pausado.`
          : $localize`:@@settings.guests.resumed:Acesso retomado.`,
        false,
      );
    } catch {
      this.say($localize`:@@settings.guests.pause-failed:Não foi possível mudar agora.`, true);
    } finally {
      this.busy.set(false);
    }
  }

  protected async revokeGuest(guest: GuestSummary): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.auth.authorized((token) => this.api.revokeGuest(token, guest.id));
      this.revokingGuestId.set(null);
      await this.load();
      this.say($localize`:@@settings.guests.guest-revoked:Acesso removido.`, false);
    } catch {
      this.say(
        $localize`:@@settings.guests.revoke-failed:Não foi possível fazer isso agora.`,
        true,
      );
    } finally {
      this.busy.set(false);
    }
  }

  /** Abre a folha de permissões; ao fechar, o foco volta para o botão que a abriu. */
  protected editPermissions(guest: GuestSummary, event: Event): void {
    this.sheetOpener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.revokingGuestId.set(null);
    this.listNote.set(null);
    this.editing.set(guest);
  }

  protected closeSheet(): void {
    this.editing.set(null);
    const opener = this.sheetOpener;
    this.sheetOpener = null;
    // Só depois de a folha sair do DOM: enquanto ela está lá, a página é inerte e o foco não entra.
    afterNextRender(() => (opener?.isConnected ? opener.focus() : undefined), {
      injector: this.injector,
    });
  }

  /** Salvou: a linha já mostra o que a API devolveu, sem esperar outra leitura da lista. */
  protected onPermissionsSaved(updated: GuestPermissions): void {
    this.guests.update((list) =>
      (list ?? []).map((guest) => (guest.id === updated.id ? { ...guest, ...updated } : guest)),
    );
    this.closeSheet();
    this.say(
      $localize`:@@settings.guests.permissions-saved:Permissões de ${updated.displayName}:name: salvas. A mudança pode levar até 30 segundos para valer.`,
      false,
    );
  }

  /** A pessoa já não pode ser editada (saiu ou foi revogada em outro lugar): a lista aqui está velha. */
  protected onPermissionsOutdated(): void {
    void this.load();
  }

  /** Falhar em ler as TVs não atrapalha o resto da tela: o convite só fica sem o nome delas. */
  private async loadTvs(): Promise<void> {
    try {
      this.tvs.set(await this.people.tvs());
    } catch {
      this.tvs.set([]);
    }
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const [invites, guests] = await Promise.all([
        this.auth.authorized((token) => this.api.guestInvites(token)),
        this.auth.authorized((token) => this.api.guests(token)),
      ]);
      this.invites.set(invites);
      this.guests.set(guests);
      if (this.owner() && this.pending().some(({ tvIds }) => tvIds?.length)) void this.loadTvs();
    } catch {
      this.loadFailed.set(true);
      return;
    }
    try {
      const rows = await this.people.usage();
      this.usage.set(new Map(rows.map((row) => [row.id, row])));
    } catch {
      this.usage.set(new Map());
    }
  }

  /** O próprio administrador: a primeira conta do mapa com esse papel. */
  protected readonly ownerUsage = computed(() => {
    for (const row of this.usage().values()) if (row.role === 'owner') return row;
    return null;
  });

  /**
   * A Início da pessoa em poucas palavras: os módulos que ela deixou ligados, "Padrão" se nunca personalizou e "Sem dados
   * ainda" se nunca abriu o app depois de a sincronização existir. O convidado só tem o que as permissões dele liberam.
   */
  protected homeLine(row: PersonUsage): string {
    if (row.home.state === 'unknown')
      return $localize`:@@settings.usage.home-unknown:Sem dados ainda`;
    if (row.home.state === 'default') return $localize`:@@settings.usage.home-default:Padrão`;
    const role = row.role === 'guest' ? 'guest' : 'owner';
    const permissions =
      (this.guests() ?? []).find((guest) => guest.id === row.id)?.permissions ?? null;
    const titles = homeModuleTitles(row.home, this.registry.modules, role, permissions);
    return titles.length > 0
      ? titles.join(', ')
      : $localize`:@@settings.usage.home-none:Nenhum módulo`;
  }

  protected lastAccess(row: PersonUsage): string {
    if (!row.lastAccessAt) return $localize`:@@settings.usage.never:Nunca entrou`;
    const minutes = Math.max(
      0,
      Math.floor((Date.now() - new Date(row.lastAccessAt).getTime()) / 60_000),
    );
    if (minutes < 1) return $localize`:@@settings.usage.now:Agora`;
    if (minutes < 60) return $localize`:@@settings.usage.minutes:há ${minutes}:count: min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return $localize`:@@settings.usage.hours:há ${hours}:count: h`;
    const days = Math.floor(hours / 24);
    return $localize`:@@settings.usage.days:há ${days}:count: d`;
  }

  private say(text: string | null, isError = false): void {
    this.listNote.set(text === null ? null : { text, isError });
  }
}
