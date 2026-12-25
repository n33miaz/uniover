import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { problemOf } from '../../core/auth/api-problem';
import { AuthApi, GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { AccountTv, GuestPermissions, PeopleApi, PersonUsage } from './people-api';
import { homeModuleTitles } from './people-home';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { PeoplePermissionPicker } from './people-permission-picker';
import { PeoplePermissionsSheet } from './people-permissions-sheet';
import {
  COMPLETE_ACCESS,
  TV_MODULE,
  applyModel,
  giveable,
  hasModule,
  inviteModuleHint,
  modelFits,
  modelLabel,
  modelOf,
  permissionSummary,
} from './people-permissions';
import { PeopleTvShare } from './people-tv-share';
import { SlideSwitch } from '../../shared/ui/slide-switch';
import { SettingsGlyph } from './settings-glyph';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { SessionsSection } from './sessions-section';

/** Limite de caracteres do nome do convidado na API. */
const MAX_NAME = 100;

/** O link que o dono entrega: o segredo vai no fragmento, que o navegador nunca envia a servidor algum. */
interface CreatedLink {
  readonly name: string;
  readonly url: string;
  readonly expiresAt: string;
  readonly permissions: readonly string[];
}

/** Um aviso curto: o texto e se é um erro (o erro vira alerta para o leitor de tela). */
interface Note {
  readonly text: string;
  readonly isError: boolean;
}

/** As abas, na ordem da tela. */
const TABS = ['people', 'invites'] as const;
type PeopleTab = (typeof TABS)[number];

/**
 * Pessoas: quem já entrou, os convites ainda abertos e o convite de uma nova pessoa. O dono decide, ao convidar, o que a
 * pessoa poderá ver e fazer (e muda isso depois, em "Permissões"); o convite sai com a confirmação da passkey. O sistema
 * não envia e-mail: o dono entrega o link, e quem o recebe escolhe a própria senha, que o dono nunca vê. O segredo do
 * link só aparece aqui, uma vez.
 *
 * Abre para o dono e para quem administra pessoas (ADR 0051). Este só libera o que também tem, não compartilha TV, não vê os
 * acessos e não mexe no dono, em outro administrador nem em si mesmo.
 *
 * Só esconde o que o servidor também recusa: a API confere toda ação daqui (criar, revogar, mudar permissões).
 */
@Component({
  selector: 'app-guests-section',
  imports: [
    NgTemplateOutlet,
    PeoplePermissionPicker,
    PeoplePermissionsSheet,
    PeopleTvShare,
    RouterLink,
    SettingsGlyph,
    SlideSwitch,
    LoadingSkeleton,
    SessionsSection,
  ],
  templateUrl: './guests-section.html',
  styleUrls: ['../../shared/ui/slide-switch.css', './settings-shared.css', './guests-section.css'],
})
export class GuestsSection {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly people = inject(PeopleApi);
  private readonly session = inject(SessionState);
  private readonly doc = inject(DOCUMENT);
  private readonly registry = inject(ModuleRegistry);
  private readonly injector = inject(Injector);

  private readonly tabList = viewChild.required<ElementRef<HTMLElement>>('tabList');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly inviteButton = viewChild<ElementRef<HTMLButtonElement>>('inviteButton');
  private readonly linkBox = viewChild<ElementRef<HTMLElement>>('linkBox');
  /** Quem abriu a folha de permissões: o foco volta para o botão quando ela fecha. */
  private sheetOpener: HTMLElement | null = null;

  protected readonly maxName = MAX_NAME;
  protected readonly invites = signal<readonly GuestInviteSummary[] | null>(null);
  protected readonly guests = signal<readonly GuestSummary[] | null>(null);
  /** O uso de cada conta, por id. Falhar em lê-lo nunca atrapalha a lista de pessoas. */
  protected readonly usage = signal<ReadonlyMap<string, PersonUsage>>(new Map());
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  /** Avisos de cada lugar, perto de onde a pessoa acabou de agir: a lista (no alto), o formulário e o link. */
  protected readonly listNote = signal<Note | null>(null);
  protected readonly formNote = signal<Note | null>(null);
  protected readonly linkNote = signal<Note | null>(null);

  protected readonly owner = computed(() => this.session.role() === 'owner');
  /** O que esta conta pode liberar; `null`: tudo (o dono). */
  protected readonly held = computed(() => (this.owner() ? null : this.session.permissions()));
  private readonly everything = computed(() => giveable(COMPLETE_ACCESS, this.held()));

  protected readonly inviteOpen = signal(false);
  /** Pessoas e convites dividem a mesma tela para manter a ação perto de quem a receberá. */
  protected readonly activeTab = signal<PeopleTab>('people');
  protected readonly tabs = TABS;
  protected readonly tabIndex = computed(() => TABS.indexOf(this.activeTab()));
  protected readonly newName = signal('');
  /** O que o convite novo concede: começa completo, para a conta nova usar as próprias coisas sem pedir a ninguém. */
  protected readonly permissions = linkedSignal<readonly string[]>(() => this.everything());
  /** Os dois modelos à mão com o seletor recolhido; os outros ficam dentro dele. */
  protected readonly quickModels = ['complete', 'tv-control'] as const;
  protected readonly model = computed(() => modelOf(this.permissions()));
  /** As TVs que a conta vê: as dela são oferecidas no convite; as outras só dão nome aos convites pendentes. */
  private readonly tvs = signal<readonly AccountTv[] | null>(null);
  private readonly tvsFailed = signal(false);
  /** O que a pessoa marcou; `null` enquanto ela não mexeu e vale o padrão do modelo. */
  private readonly chosenTvs = signal<readonly string[] | null>(null);
  protected readonly permissionsOpen = signal(false);
  protected readonly created = signal<CreatedLink | null>(null);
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
  protected readonly permissionsValid = computed(() => hasModule(this.permissions()));
  protected readonly permissionsText = computed(() => permissionSummary(this.permissions()));
  protected readonly grantsTv = computed(() => this.permissions().includes(TV_MODULE));
  protected readonly ownTvs = computed(() => (this.tvs() ?? []).filter((tv) => tv.own));
  protected readonly tvsUnavailable = computed(() => this.tvs() === null && this.tvsFailed());
  /**
   * As TVs que o convite compartilha. Nenhuma sem a pessoa marcar, menos em "só controlar a TV", que sem uma TV não
   * daria acesso a nada: ali vem marcada uma só, a padrão (ou a primeira).
   */
  protected readonly sharedTvs = computed<readonly string[]>(() => {
    if (!this.grantsTv()) return [];
    const own = this.ownTvs();
    const chosen = this.chosenTvs();
    if (chosen) return own.filter((tv) => chosen.includes(tv.id)).map((tv) => tv.id);
    if (this.model() !== 'tv-control') return [];
    const preset = own.find((tv) => tv.isDefault) ?? own[0];
    return preset ? [preset.id] : [];
  });
  /** Espera a lista de TVs: criar antes dela deixaria de fora, sem aviso, a TV que o modelo marca. */
  protected readonly canCreate = computed(
    () =>
      !this.busy() &&
      this.newName().trim().length > 0 &&
      this.permissionsValid() &&
      (!this.grantsTv() || !this.owner() || this.tvs() !== null || this.tvsFailed()),
  );
  protected readonly canShare = computed(
    () => typeof this.doc.defaultView?.navigator?.share === 'function',
  );
  protected readonly dateFormat = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  constructor() {
    // O link do convite aparece uma vez só e vive só nesta tela: enquanto está aberto para copiar, nada o recarrega.
    registerUnsavedWork(() => this.created() !== null, 'secret');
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

  /** As setas trocam de aba e levam o foco junto: só a aba escolhida entra na ordem do Tab. */
  protected stepTab(step: number): void {
    const next = this.tabIndex() + step;
    if (next < 0 || next >= TABS.length) return;
    this.activeTab.set(TABS[next]);
    const tabs = this.tabList().nativeElement.querySelectorAll<HTMLElement>('[role="tab"]');
    tabs[next].focus();
  }

  protected summary(permissions: readonly string[]): string {
    return permissionSummary(permissions);
  }

  protected modelText(model: 'complete' | 'tv-control'): string {
    return modelLabel(model);
  }

  protected modelFits(model: 'complete' | 'tv-control'): boolean {
    return modelFits(model, this.held());
  }

  /** Só o dono mexe em quem também administra pessoas; ninguém mexe em si mesmo. */
  protected untouchable(guest: GuestSummary): boolean {
    return !this.owner() && (guest.managesPeople === true || guest.id === this.session.user()?.id);
  }

  protected timeLabel(guest: GuestSummary): string {
    return $localize`:@@settings.guests.time-label:Tempo e uso de ${guest.displayName}:name:`;
  }

  protected pickModel(model: 'complete' | 'tv-control'): void {
    this.setPermissions(giveable(applyModel(this.permissions(), model), this.held()));
  }

  /** Entrar em "só controlar a TV" sem nenhuma TV marcada devolve a marca que o modelo traz. */
  protected setPermissions(next: readonly string[]): void {
    const entering = modelOf(next) === 'tv-control' && this.model() !== 'tv-control';
    this.permissions.set(next);
    if (entering && !this.chosenTvs()?.length) this.chosenTvs.set(null);
  }

  protected shareTvs(ids: readonly string[]): void {
    this.chosenTvs.set(ids);
  }

  /** As TVs que o convite pendente compartilha, pelo nome; a que não existe mais fica de fora. */
  protected sharedText(invite: GuestInviteSummary): string | null {
    const names = (this.tvs() ?? [])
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

  protected linkExpires(link: CreatedLink): string {
    return $localize`:@@settings.guests.link-expires:O link vale até ${this.dateFormat.format(new Date(link.expiresAt))}:date:, serve uma vez só e aparece apenas agora.`;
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

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected openInvite(): void {
    this.activeTab.set('invites');
    this.listNote.set(null);
    this.formNote.set(null);
    this.inviteOpen.set(true);
    this.focusLater(() => this.nameInput()?.nativeElement);
  }

  protected cancelInvite(): void {
    this.resetInvite();
    this.focusLater(() => this.inviteButton()?.nativeElement);
  }

  protected async create(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newName().trim();
    if (!this.canCreate()) return;
    this.busy.set(true);
    this.formNote.set(null);
    try {
      // Sem a confirmação recente com a passkey a API recusa (403) e o interceptador abre o diálogo e repete.
      const invite = await this.people.createInvite(name, this.permissions(), this.sharedTvs());
      // Convite de um módulo só: o link leva a dica (`?m=`) para a tela de quem recebe explicar e levar direto a ele.
      const hint = inviteModuleHint(invite.permissions);
      this.created.set({
        name: invite.displayName,
        url: `${this.origin()}/convite${hint ? `?m=${hint}` : ''}#${invite.token}`,
        expiresAt: invite.expiresAt,
        permissions: invite.permissions,
      });
      this.linkNote.set(null);
      this.resetInvite();
      this.focusLater(() => this.linkBox()?.nativeElement);
      await this.load();
    } catch (error) {
      this.formNote.set({ text: this.createError(error), isError: true });
      if (problemOf(error)?.kind === 'invite-tv-unavailable') {
        // A lista daqui está velha. Guarda a escolha antes de reler, para o modelo não marcar outra TV no lugar.
        this.chosenTvs.set(this.sharedTvs());
        await this.loadTvs();
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async copy(): Promise<void> {
    const link = this.created();
    const clipboard = this.doc.defaultView?.navigator?.clipboard;
    if (!link) return;
    try {
      if (!clipboard) throw new Error('sem área de transferência');
      await clipboard.writeText(link.url);
      this.linkNote.set({
        text: $localize`:@@settings.guests.copied:Link copiado.`,
        isError: false,
      });
    } catch {
      this.linkNote.set({
        text: $localize`:@@settings.guests.copy-failed:Não deu para copiar sozinho: toque no link, selecione e copie.`,
        isError: true,
      });
    }
  }

  protected async share(): Promise<void> {
    const link = this.created();
    const nav = this.doc.defaultView?.navigator;
    if (!link || typeof nav?.share !== 'function') return;
    try {
      await nav.share({
        title: $localize`:@@settings.guests.share-title:Convite UniOver`,
        url: link.url,
      });
    } catch {
      // Compartilhamento cancelado: nada a fazer.
    }
  }

  protected closeLink(): void {
    this.created.set(null);
    this.linkNote.set(null);
    this.focusLater(() => this.inviteButton()?.nativeElement);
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

  private resetInvite(): void {
    this.inviteOpen.set(false);
    this.permissionsOpen.set(false);
    this.newName.set('');
    this.permissions.set(this.everything());
    this.chosenTvs.set(null);
    this.formNote.set(null);
  }

  private focusLater(target: () => HTMLElement | undefined): void {
    afterNextRender(() => target()?.focus(), { injector: this.injector });
  }

  private origin(): string {
    return this.doc.defaultView?.location.origin ?? '';
  }

  /** As TVs do convite. Falhar em lê-las não atrapalha o resto da tela, e uma lista já lida continua valendo. */
  protected async loadTvs(): Promise<void> {
    this.tvsFailed.set(false);
    try {
      this.tvs.set(await this.people.tvs());
    } catch {
      this.tvsFailed.set(true);
    }
  }

  protected async load(): Promise<void> {
    if (this.owner()) void this.loadTvs();
    this.loadFailed.set(false);
    try {
      const [invites, guests] = await Promise.all([
        this.auth.authorized((token) => this.api.guestInvites(token)),
        this.auth.authorized((token) => this.api.guests(token)),
      ]);
      this.invites.set(invites);
      this.guests.set(guests);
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

  private createError(error: unknown): string {
    const problem = problemOf(error);
    if (problem?.kind === 'too-many-invites') {
      return $localize`:@@settings.guests.too-many:Há convites pendentes demais. Remova um antes de criar outro.`;
    }
    if (problem?.kind === 'invite-tv-unavailable') {
      return $localize`:@@settings.guests.tv-unavailable:O convite não foi criado: uma das TVs escolhidas não pode ser compartilhada. Confira a lista e tente de novo.`;
    }
    if (problem?.kind === 'invite-tvs-need-module') {
      return $localize`:@@settings.guests.tvs-need-module:O convite não foi criado: para compartilhar uma TV, ligue "Ver a TV" no que a pessoa poderá fazer.`;
    }
    if (problem?.kind === 'permission-not-held') {
      return $localize`:@@settings.guests.not-held:O convite não foi criado: você só pode liberar o que a sua conta também tem.`;
    }
    if (problem?.status === 403) {
      return $localize`:@@settings.guests.unconfirmed:O convite não foi criado: falta a confirmação com a passkey. Cadastre uma passkey em Segurança e tente de novo.`;
    }
    if (problem?.status === 400) {
      return $localize`:@@settings.guests.invalid:O convite não foi criado: confira o nome e o que a pessoa poderá fazer.`;
    }
    if (problem?.status === 429) {
      return $localize`:@@settings.guests.rate-limited:Muitas tentativas seguidas. Espere um pouco.`;
    }
    if (problem?.isNetwork) {
      return $localize`:@@settings.guests.network:Sem conexão. Tente de novo.`;
    }
    return $localize`:@@settings.guests.create-failed:Não foi possível criar o convite agora.`;
  }
}
