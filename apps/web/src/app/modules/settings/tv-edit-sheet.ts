import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  OnInit,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ApiProblem, isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { AuthApi, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { Router } from '@angular/router';
import { cleanupKindText, cleanupOutcomeText } from '../../shared/tv-cleanup-text';
import { FOCUS_APP_NAMES } from './focus-app-names';
import { SettingsGlyph } from './settings-glyph';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { TvPermissionSheet } from '../../core/tv-permission/tv-permission-sheet';
import {
  NearbyTv,
  SystemApi,
  TvAppOption,
  TvCleanupReportItem,
  TvComputer,
  TvFocusCatalog,
  TvItem,
} from './system-api';
import { isOwnTv } from './tv-ownership';

/** Tamanho máximo do nome da TV, o mesmo da API. */
const NAME_MAX = 60;
const LEGACY_DEFAULT_TV_NAME = 'TV';

function editableNickname(tv: TvItem | null): string {
  if (!tv) return '';
  if (tv.nickname !== undefined) return tv.nickname ?? '';
  return tv.name === LEGACY_DEFAULT_TV_NAME ? '' : tv.name;
}
/** Anunciada pelo agente que fecha os outros apps no Modo Foco; sem ela o campo nem é enviado. */
const FOCUS_CLOSES_CAPABILITY = 'tv.focus-closes-background.v1';
/** Anunciada pelo agente que aceita o catálogo de apps do Modo Foco; sem ela a lista nem aparece. */
const FOCUS_CATALOG_CAPABILITY = 'tv.focus-catalog.v1';

/** Um app da lista do catálogo do Modo Foco: ligado, ele liga o Modo Foco sozinho quando está tocando. */
interface CatalogRow {
  readonly package: string;
  readonly label: string;
  readonly on: boolean;
}
/** Anunciada pelo agente que faz a manutenção automática por conta própria (a Samsung, sem ADB). */
const MAINTENANCE_CAPABILITY = 'tv.maintenance.v1';

/** O que a folha estava fazendo quando deu erro: cada passo tem as suas recusas. */
type Step = 'create' | 'update' | 'members' | 'delete' | 'merge';

/** Uma TV que um computador achou na rede dele, com o computador que a achou. */
interface NearbyRow {
  readonly key: string;
  readonly slug: string;
  readonly computerName: string;
  readonly tv: NearbyTv;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * Folha que cria ou edita uma TV (só do administrador): o nome, o computador que a controla e quem a usa. Sobe de baixo,
 * sem botão de fechar (a saída é "Cancelar", Esc ou "Salvar"). Salvar faz só o que mudou, na ordem: criar ou mudar a TV e,
 * depois, a lista de pessoas; cada escrita pede a passkey (o interceptador abre o diálogo e repete o pedido). Se a TV foi
 * criada e a lista de pessoas falhou, a folha segue aberta já tratando a TV criada, e "Salvar" tenta só as pessoas.
 *
 * "Remover" fica no fim e pede uma confirmação em linha; a TV padrão não tem esse botão (a API também a recusa). Cada conta
 * vê só as TVs dos computadores que ela pareou e as compartilhadas com ela, também na TV padrão e no administrador.
 *
 * `closed` leva `true` quando algo mudou no servidor (a página relê a lista) e `false` quando nada mudou.
 */
@Component({
  selector: 'app-tv-edit-sheet',
  imports: [SettingsGlyph, LoadingSkeleton, TvPermissionSheet],
  templateUrl: './tv-edit-sheet.html',
  styleUrls: ['./settings-shared.css', './tv-edit-sheet.css'],
})
export class TvEditSheet implements OnInit {
  private readonly api = inject(SystemApi);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly router = inject(Router);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  /** A TV a editar; `null` cria uma nova. */
  readonly tv = input<TvItem | null>(null);
  /** Os computadores que a TV pode usar: os pareados que ainda não têm TV e o dela, se tiver. */
  readonly computers = input.required<readonly TvComputer[]>();
  readonly closed = output<boolean>();

  protected readonly maxName = NAME_MAX;
  /** A TV de que a folha trata agora: a editada ou, depois de criar, a criada (para tentar de novo só as pessoas). */
  protected readonly current = linkedSignal<TvItem | null>(() => this.tv());
  protected readonly name = linkedSignal(() => editableNickname(this.tv()));
  protected readonly agent = linkedSignal<string | null>(() => {
    const own = this.tv()?.agentSlug;
    if (own) return own;
    // A TV without a PC only gets one when the person picks it.
    if (this.tv()?.appOnly) return null;
    const free = this.computers();
    return free.length === 1 ? free[0].slug : null;
  });

  /** Fechar apps em segundo plano na limpeza desta TV. Desligado por padrão. */
  protected readonly closeBackground = linkedSignal(
    () => this.tv()?.allowBackgroundAppClosing ?? false,
  );
  /** Manutenção automática desta TV: ligada por padrão; só o agente que a anuncia a oferece. */
  protected readonly maintenance = linkedSignal(() => this.tv()?.autoMaintenanceEnabled ?? true);
  protected readonly supportsMaintenance = computed(
    () => this.tv()?.capabilities.includes(MAINTENANCE_CAPABILITY) === true,
  );
  protected readonly focusMode = linkedSignal(() => this.tv()?.focusModeEnabled ?? false);
  /**
   * Fechar os outros apps enquanto o Modo Foco está ativo. Começa desligada e só muda por clique
   * próprio: encerrar apps à força é um consentimento à parte, não vem junto com o Modo Foco.
   */
  protected readonly focusCloses = linkedSignal(() => this.tv()?.focusClosesBackground ?? false);
  /** Só o agente que anuncia a capacidade entende o campo; aos outros a opção nem aparece. */
  protected readonly supportsFocusCloses = computed(
    () => this.tv()?.capabilities.includes(FOCUS_CLOSES_CAPABILITY) === true,
  );
  /** Só o agente que anuncia a capacidade recebe o catálogo; aos outros a lista nem aparece. */
  protected readonly supportsFocusCatalog = computed(
    () => this.tv()?.capabilities.includes(FOCUS_CATALOG_CAPABILITY) === true,
  );
  /** O catálogo como está no servidor (`null` até chegar, ou se não deu para ler: aí a lista não aparece). */
  private readonly savedCatalog = signal<TvFocusCatalog | null>(null);
  /** O que o administrador marcou agora, antes de salvar. */
  protected readonly catalog = signal<readonly string[]>([]);
  /** Os apps do catálogo primeiro, depois os outros instalados: cada um com um interruptor. */
  protected readonly catalogRows = computed<readonly CatalogRow[]>(() => {
    if (this.savedCatalog() === null) return [];
    const chosen = new Set(this.catalog());
    const labels = new Map(this.apps().map((app) => [app.package, app.label]));
    const rows = [...new Set([...chosen, ...labels.keys()])].map((name) => ({
      package: name,
      label: labels.get(name) ?? FOCUS_APP_NAMES[name] ?? name,
      on: chosen.has(name),
    }));
    return rows.sort(
      (a, b) => Number(b.on) - Number(a.on) || a.label.localeCompare(b.label, 'pt-BR'),
    );
  });
  protected readonly shortAnimations = linkedSignal(
    () => this.tv()?.shortAnimationsEnabled ?? false,
  );
  protected readonly restrictedPackages = linkedSignal<readonly string[]>(
    () => this.tv()?.restrictedBackgroundPackages ?? [],
  );
  protected readonly apps = signal<readonly TvAppOption[]>([]);
  /** A lista de apps tem três estados distintos: chegando, com erro (com nova tentativa) e pronta (talvez vazia). */
  protected readonly appsState = signal<'loading' | 'error' | 'ready'>('loading');

  /** As últimas limpezas desta TV (`null` até chegarem); só quem edita uma TV que já existe as vê. */
  protected readonly reports = signal<readonly TvCleanupReportItem[] | null>(null);
  protected readonly reportsFailed = signal(false);

  protected readonly people = signal<readonly GuestSummary[] | null>(null);
  /** As contas marcadas e as que já estavam (`null` até a lista da TV chegar: sem ela não há o que comparar). */
  protected readonly members = signal<readonly string[]>([]);
  private readonly savedMembers = signal<readonly string[] | null>(null);
  protected readonly peopleFailed = signal(false);

  /**
   * Ao criar: as TVs compatíveis que os computadores ligados acharam na rede deles, para escolher primeiro entre elas.
   * `searching` enquanto o agente varre a rede (leva alguns segundos); a folha nunca espera por isso para salvar.
   */
  protected readonly nearby = signal<readonly NearbyRow[]>([]);
  protected readonly searching = signal(false);
  /** Os computadores que sobram depois das TVs achadas: só eles aparecem na lista de baixo ao criar. */
  protected readonly otherComputers = computed(() => {
    const found = new Set(this.nearby().map((row) => row.slug));
    return this.computers().filter((computer) => !found.has(computer.slug));
  });
  protected readonly listedComputers = computed(() =>
    this.creating() ? this.otherComputers() : this.computers(),
  );
  protected readonly computersLegend = computed(() =>
    this.creating() && this.nearby().length > 0
      ? $localize`:@@settings.system.tv.sheet.other-computers:Outros Computadores`
      : $localize`:@@settings.system.tv.sheet.computer:Computador`,
  );

  /** Só a TV Samsung tem permissão a conceder; o resto da folha não muda. */
  protected readonly showPermission = computed(() => {
    const tv = this.current();
    return (
      tv !== null && !this.appOnly() && (tv.kind === 'samsung' || tv.permissionNeeded === true)
    );
  });
  protected readonly permissionNeeded = computed(() => this.current()?.permissionNeeded === true);
  protected readonly permissionOpen = signal(false);

  protected readonly busy = signal(false);
  protected readonly leaving = signal(false);
  protected readonly confirmingRemove = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Algo já mudou no servidor (a TV criada, por exemplo): ao sair, a página relê a lista. */
  private dirty = false;

  protected readonly creating = computed(() => this.current() === null);
  /** A TV without a PC: what the PC does to the TV (settings, cleanup, permission) does not exist for it. */
  protected readonly appOnly = computed(() => this.current()?.appOnly === true);
  /** The TVs on a PC of this account that may be this same one: the owner says which, and nothing is joined alone. */
  protected readonly twins = signal<readonly TvItem[]>([]);
  protected readonly twin = signal<string | null>(null);
  protected readonly title = computed(() =>
    this.creating()
      ? $localize`:@@settings.system.tv.sheet.title-new:Nova TV`
      : $localize`:@@settings.system.tv.sheet.title-edit:Editar TV`,
  );
  protected readonly canRemove = computed(() => {
    const tv = this.current();
    return tv !== null && !tv.isDefault;
  });
  protected readonly membersHint = computed(
    () =>
      $localize`:@@settings.system.tv.sheet.members-hint:Além de você, só quem estiver marcado vê esta TV.`,
  );

  private readonly nameUpdate = computed(() => {
    const tv = this.current();
    if (!tv) return undefined;
    const name = this.name().trim();
    if (tv.nickname === undefined) {
      // The legacy API stores the display name and requires a nonblank replacement.
      const legacyName = name || LEGACY_DEFAULT_TV_NAME;
      return legacyName === tv.name ? undefined : legacyName;
    }
    return name === (tv.nickname ?? '') ? undefined : name;
  });
  private readonly agentChanged = computed(
    () => this.agent() !== null && this.agent() !== this.current()?.agentSlug,
  );
  private readonly closeBackgroundChanged = computed(
    () =>
      !this.creating() &&
      this.closeBackground() !== (this.current()?.allowBackgroundAppClosing ?? false),
  );
  private readonly maintenanceChanged = computed(
    () =>
      !this.creating() &&
      this.supportsMaintenance() &&
      this.maintenance() !== (this.current()?.autoMaintenanceEnabled ?? true),
  );
  private readonly lightSettingsChanged = computed(
    () =>
      !this.creating() &&
      (this.focusMode() !== (this.current()?.focusModeEnabled ?? false) ||
        (this.supportsFocusCloses() &&
          this.focusCloses() !== (this.current()?.focusClosesBackground ?? false)) ||
        this.shortAnimations() !== (this.current()?.shortAnimationsEnabled ?? false) ||
        !sameSet(this.restrictedPackages(), this.current()?.restrictedBackgroundPackages ?? [])),
  );
  private readonly catalogChanged = computed(() => {
    const saved = this.savedCatalog();
    return (
      !this.creating() &&
      this.supportsFocusCatalog() &&
      saved !== null &&
      !sameSet(this.catalog(), saved.packages)
    );
  });
  private readonly membersChanged = computed(() => {
    const base = this.savedMembers();
    return base !== null && !sameSet(this.members(), base);
  });
  protected readonly canSave = computed(() => {
    if (this.busy() || this.leaving() || this.confirmingRemove()) return false;
    const name = this.name().trim();
    if (name.length > NAME_MAX) return false;
    if (this.creating()) return this.agent() !== null;
    return (
      this.nameUpdate() !== undefined ||
      this.agentChanged() ||
      this.closeBackgroundChanged() ||
      this.maintenanceChanged() ||
      this.lightSettingsChanged() ||
      this.catalogChanged() ||
      this.membersChanged()
    );
  });

  constructor() {
    afterNextRender(() => {
      // showModal prende o foco na folha, deixa o resto da tela inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.cancel());
    });
  }

  /** Só aqui os inputs já chegaram: a TV a editar decide de quem é a lista de pessoas a ler. */
  ngOnInit(): void {
    void this.loadPeople();
    if (this.appOnly()) {
      void this.loadTwins();
      return;
    }
    void this.loadReports();
    void this.loadApps();
    void this.loadFocusCatalog();
    if (this.creating()) void this.searchNearby();
  }

  /** Pergunta, computador por computador, que TVs ele acha na rede; erro de um não atrapalha os outros. */
  private async searchNearby(): Promise<void> {
    const online = this.computers().filter((computer) => computer.online);
    if (online.length === 0) return;
    this.searching.set(true);
    try {
      for (const computer of online) {
        try {
          const result = await this.api.nearbyTvs(computer.slug);
          if (this.leaving()) return;
          const rows = result.items.map((tv) => ({
            key: `${computer.slug}:${tv.id}`,
            slug: computer.slug,
            computerName: computer.name,
            tv,
          }));
          if (rows.length > 0) this.nearby.update((list) => [...list, ...rows]);
        } catch {
          // Sem lista deste computador: ele continua na lista de baixo, como sempre.
        }
      }
    } finally {
      this.searching.set(false);
    }
  }

  /** Select the computer that discovered the TV. */
  protected pickNearby(row: NearbyRow): void {
    this.agent.set(row.slug);
  }

  protected nearbyTitle(row: NearbyRow): string {
    return row.tv.name ?? { samsung: 'Samsung', roku: 'Roku', android: 'Android TV' }[row.tv.kind];
  }

  /** O aceite foi dado (ou a folha só fechou): a TV deixa de aparecer como pendente e a página relê a lista. */
  protected permissionClosed(granted: boolean): void {
    this.permissionOpen.set(false);
    if (!granted) return;
    this.dirty = true;
    this.current.update((tv) => (tv ? { ...tv, permissionNeeded: false } : tv));
  }

  /** A TV desta folha ainda precisa do aceite? Lê a lista de TVs que a conta vê. */
  protected readonly permissionProbe = async (): Promise<boolean> => {
    const id = this.current()?.id;
    const list = await this.api.tvs();
    return list.find((tv) => tv.id === id)?.permissionNeeded === true;
  };

  /** A linha de uma limpeza: o tipo e quando foi, e embaixo o que fez ou por que foi pulada. */
  protected reportTitle(report: TvCleanupReportItem): string {
    const when = new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(report.startedAt));
    if (report.trigger === 'focus') {
      return $localize`:@@settings.system.tv.sheet.report-focus:Modo Foco · ${when}:when:`;
    }
    if (report.trigger === 'maintenance') {
      return $localize`:@@settings.system.tv.sheet.report-maintenance:Manutenção · ${when}:when:`;
    }
    return report.trigger === 'automatic'
      ? $localize`:@@settings.system.tv.sheet.report-auto:${cleanupKindText(report.kind)}:kind: automática · ${when}:when:`
      : $localize`:@@settings.system.tv.sheet.report-manual:${cleanupKindText(report.kind)}:kind: manual · ${when}:when:`;
  }

  protected reportOutcome(report: TvCleanupReportItem): string {
    return cleanupOutcomeText(report);
  }

  /** Os apps que o Modo Foco fechou, pelo nome que a tela já conhece (ou o pacote, se não houver). */
  protected reportApps(report: TvCleanupReportItem): string {
    if (report.trigger !== 'focus') return '';
    const labels = new Map(this.apps().map((app) => [app.package, app.label]));
    return report.closedPackages.map((item) => labels.get(item) ?? item).join(', ');
  }

  protected platform(computer: TvComputer): string {
    switch (computer.platform) {
      case 'windows':
        return 'Windows';
      case 'macos':
        return 'macOS';
      case 'linux':
        return 'Linux';
      default:
        return computer.platform.charAt(0).toUpperCase() + computer.platform.slice(1);
    }
  }

  protected computerState(computer: TvComputer): string {
    return computer.online
      ? $localize`:@@settings.system.tv.state-online:Ligado`
      : $localize`:@@settings.system.tv.state-offline:Desligado`;
  }

  protected isMember(id: string): boolean {
    return this.members().includes(id);
  }

  protected toggleMember(id: string, event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    this.members.update((list) =>
      on ? (list.includes(id) ? list : [...list, id]) : list.filter((item) => item !== id),
    );
  }

  protected toggleMaintenance(event: Event): void {
    this.maintenance.set((event.target as HTMLInputElement).checked);
  }

  protected toggleCloseBackground(event: Event): void {
    this.closeBackground.set((event.target as HTMLInputElement).checked);
  }

  protected isRestricted(packageName: string): boolean {
    return this.restrictedPackages().includes(packageName);
  }

  protected toggleRestricted(packageName: string, event: Event): void {
    const enabled = (event.target as HTMLInputElement).checked;
    this.restrictedPackages.update((items) =>
      enabled
        ? [...new Set([...items, packageName])]
        : items.filter((item) => item !== packageName),
    );
  }

  protected isInCatalog(packageName: string): boolean {
    return this.catalog().includes(packageName);
  }

  protected toggleCatalog(packageName: string, event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    this.catalog.update((items) =>
      on ? [...new Set([...items, packageName])] : items.filter((item) => item !== packageName),
    );
  }

  /** "Voltar ao Padrão" do catálogo: a lista de fábrica do agente (a API a entrega junto do catálogo). */
  protected restoreFocusCatalog(): void {
    const saved = this.savedCatalog();
    if (saved) this.catalog.set(saved.defaults);
  }

  protected restoreLightSettings(): void {
    this.focusMode.set(false);
    this.focusCloses.set(false);
    this.shortAnimations.set(false);
    this.restrictedPackages.set([]);
  }

  protected setName(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  protected cancel(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    if (!this.busy()) this.leave(this.dirty);
  }

  protected askRemove(): void {
    this.error.set(null);
    this.confirmingRemove.set(true);
  }

  protected keep(): void {
    this.confirmingRemove.set(false);
  }

  protected async remove(): Promise<void> {
    const tv = this.current();
    if (!tv || this.busy() || tv.isDefault) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.deleteTv(tv.id);
      this.leave(true);
    } catch (error) {
      this.confirmingRemove.set(false);
      this.error.set(this.errorText(problemOf(error), 'delete'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.canSave()) return;
    this.busy.set(true);
    this.error.set(null);
    let step: Step = this.creating() ? 'create' : 'update';
    try {
      let tv = this.current();
      const nameUpdate = this.nameUpdate();
      if (!tv) {
        tv = await this.api.createTv(this.agent()!, this.name().trim() || LEGACY_DEFAULT_TV_NAME);
        this.dirty = true;
        this.current.set(tv);
        // Uma TV nova não tem ninguém: o que estiver marcado agora ainda é só rascunho.
        this.savedMembers.set([]);
      } else if (
        nameUpdate !== undefined ||
        this.agentChanged() ||
        this.closeBackgroundChanged() ||
        this.maintenanceChanged() ||
        this.lightSettingsChanged() ||
        this.catalogChanged()
      ) {
        tv = await this.api.updateTv(tv.id, {
          ...(nameUpdate !== undefined ? { name: nameUpdate } : {}),
          ...(this.agentChanged() ? { agentSlug: this.agent()! } : {}),
          ...(this.closeBackgroundChanged()
            ? { allowBackgroundAppClosing: this.closeBackground() }
            : {}),
          ...(this.maintenanceChanged() ? { autoMaintenanceEnabled: this.maintenance() } : {}),
          ...(this.lightSettingsChanged()
            ? {
                focusModeEnabled: this.focusMode(),
                ...(this.supportsFocusCloses()
                  ? { focusClosesBackground: this.focusCloses() }
                  : {}),
                shortAnimationsEnabled: this.shortAnimations(),
                restrictedBackgroundPackages: this.restrictedPackages(),
              }
            : {}),
          ...(this.catalogChanged() ? { focusPackages: this.catalog() } : {}),
        });
        this.dirty = true;
        this.current.set(tv);
      }
      if (this.membersChanged()) {
        step = 'members';
        const saved = await this.api.setTvMembers(tv.id, this.members());
        this.dirty = true;
        this.savedMembers.set(saved);
      }
      this.leave(true);
    } catch (error) {
      this.error.set(this.errorText(problemOf(error), step));
    } finally {
      this.busy.set(false);
    }
  }

  /** Without the list there is nothing to join; the rest of the sheet goes on. */
  private async loadTwins(): Promise<void> {
    const kind = this.current()?.kind;
    try {
      const list = await this.api.tvs();
      this.twins.set(
        list.filter((tv) => isOwnTv(tv) && !tv.appOnly && (tv.kind === null || tv.kind === kind)),
      );
    } catch {
      this.twins.set([]);
    }
  }

  protected async merge(): Promise<void> {
    const tv = this.current();
    const into = this.twin();
    if (!tv || !into || this.busy() || this.leaving()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.mergeTv(tv.id, into);
      this.leave(true);
    } catch (error) {
      this.error.set(this.errorText(problemOf(error), 'merge'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async loadReports(): Promise<void> {
    const tv = this.current();
    if (!tv) return;
    this.reportsFailed.set(false);
    try {
      this.reports.set(await this.api.tvCleanupReports(tv.id));
    } catch {
      this.reportsFailed.set(true);
    }
  }

  /** O catálogo só se lê onde ele existe: numa Android TV que já existe (Samsung e Roku não têm o Modo Foco). */
  private async loadFocusCatalog(): Promise<void> {
    const tv = this.current();
    if (!tv || tv.kind === 'samsung' || tv.kind === 'roku') return;
    try {
      const saved = await this.api.tvFocusCatalog(tv.id);
      this.savedCatalog.set(saved);
      this.catalog.set(saved.packages);
    } catch {
      // Sem o catálogo a lista não aparece; o resto da folha segue como sempre.
    }
  }

  /** O histórico da TV é uma tela do administrador: a folha sai e a tela abre (o histórico não mora aqui). */
  protected openHistory(): void {
    const tv = this.current();
    if (!tv || this.busy() || this.leaving()) return;
    this.leave(this.dirty);
    void this.router.navigate(['/ajustes/tv', tv.id, 'historico']);
  }

  protected retryApps(): void {
    void this.loadApps();
  }

  private async loadApps(): Promise<void> {
    const tv = this.current();
    if (!tv) return;
    this.appsState.set('loading');
    try {
      this.apps.set(await this.api.tvApps(tv.id));
      this.appsState.set('ready');
    } catch {
      this.appsState.set('error');
    }
  }

  /** As pessoas que podem ser marcadas (contas ativas) e, ao editar, quem já usa a TV. */
  protected async loadPeople(): Promise<void> {
    this.peopleFailed.set(false);
    try {
      const tv = this.current();
      const [guests, members] = await Promise.all([
        this.auth.authorized((token) => this.authApi.guests(token)),
        tv ? this.api.tvMembers(tv.id) : Promise.resolve<string[]>([]),
      ]);
      this.people.set(guests.filter((guest) => guest.disabledAt === null));
      this.members.set(members);
      this.savedMembers.set(members);
    } catch {
      this.peopleFailed.set(true);
    }
  }

  /** Toca a descida da folha e só então avisa a página. */
  private leave(changed: boolean): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit(changed);
    });
  }

  /**
   * O texto de cada recusa. O 403 de passkey vem primeiro: se a confirmação foi cancelada, o interceptador devolve o 403
   * original, e é dele que a pessoa precisa saber ("nada mudou").
   */
  private errorText(problem: ApiProblem | null, step: Step): string {
    if (problem && isStepUpRequired(problem)) {
      return $localize`:@@settings.system.tv.sheet.error.unconfirmed:A mudança não foi confirmada com a passkey. Nada foi alterado.`;
    }
    // O 409 de "ajuste não suportado" tem tipo próprio: não é o 409 de "computador já em uso".
    if (problem?.kind === 'tv-light-settings-unsupported') {
      return $localize`:@@settings.system.tv.sheet.error.unsupported:Não Suportado Nesta TV.`;
    }
    if (problem?.kind === 'tv-merge-refused') {
      return $localize`:@@settings.system.tv.sheet.error.merge-refused:Essas duas TVs não podem ser a mesma.`;
    }
    switch (problem?.status) {
      case 0:
        return $localize`:@@settings.system.tv.sheet.error.network:Sem conexão. Tente de novo.`;
      case 400:
        if (
          problem.fieldErrors['restrictedBackgroundPackages'] ||
          problem.fieldErrors['focusPackages']
        ) {
          return $localize`:@@settings.system.tv.sheet.error.apps-invalid:A lista de apps tem algo inválido. Atualize a lista e escolha de novo.`;
        }
        break;
      case 404:
        return $localize`:@@settings.system.tv.sheet.error.not-found:Essa TV não existe mais. Feche e veja a lista.`;
      case 409:
        return step === 'delete'
          ? $localize`:@@settings.system.tv.sheet.error.default:A TV padrão não pode ser removida.`
          : $localize`:@@settings.system.tv.sheet.error.in-use:Esse computador já controla outra TV. Escolha outro.`;
      case 429:
        return $localize`:@@settings.system.tv.sheet.error.rate-limited:Muitas tentativas seguidas. Espere um pouco.`;
      default:
        break;
    }
    return step === 'members'
      ? $localize`:@@settings.system.tv.sheet.error.members-failed:A TV foi salva, mas as pessoas não. Salve de novo.`
      : $localize`:@@settings.system.tv.sheet.error.failed:Não foi possível salvar agora. Tente de novo.`;
  }
}
