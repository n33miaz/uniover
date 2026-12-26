import {
  Component,
  Injector,
  afterNextRender,
  ElementRef,
  LOCALE_ID,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { TOUR_CONFIG } from '../../shared/ui/tour/tour-step';
import { TourService } from '../../shared/ui/tour/tour.service';
import {
  SHARE_WITHOUT_LINK,
  clearPendingShare,
  interruptedShareId,
  markInterruptedShare,
  peekPendingShare,
} from './pending-share-storage';
import { type ImportSummary, VideoInboxService } from './video-inbox.service';
import { IMPORT_ACCEPT, InstagramImportError, MAX_IMPORT_LINKS } from './instagram-export-import';
import { readInstagramExportFile } from './instagram-export-zip';
import { ZipFormatError } from './zip-reader';
import { isHttpUrl } from './video-url-normalizer';
import { VideoPlayerComponent } from './video-player.component';
import {
  type RawSharePayload,
  TRIAGE_DECISIONS,
  type TriagedVideoInboxItem,
  type TriageDecision,
  type VideoPlatform,
  type VideoTriage,
  canAccessVideoInbox,
  platformLabel,
  statusLabel,
  viaLabel,
} from './video-inbox.model';
import {
  DEFAULT_TRIAGE_FILTERS,
  type TriageFilters,
  filterInbox,
  formatClips,
  formatTriageText,
  parseClips,
} from './video-triage';
import { VIDEOS_TOUR } from './tour/videos-tour';

const DECISION_KEYS: Readonly<Record<string, TriageDecision | undefined>> = {
  t: 'transcribe',
  m: 'keep',
  l: 'trash',
  '0': 'pending',
};

/** A link received from another app, waiting for the person to save it or not. */
interface SharedLink {
  /** The pending record it came from, or `null` when it came in the address. */
  readonly id: string | null;
  readonly payload: RawSharePayload;
  readonly url: string;
}

@Component({
  selector: 'app-video-inbox-page',
  imports: [LoadingSkeleton, VideoPlayerComponent],
  templateUrl: './video-inbox.page.html',
  styleUrl: './video-inbox.page.css',
  host: { '(document:keydown)': 'handleShortcut($event)' },
})
export class VideoInboxPage implements OnInit {
  private readonly inboxService = inject(VideoInboxService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(SessionState);
  private readonly locale = inject(LOCALE_ID, { optional: true }) ?? 'pt-BR';
  protected readonly activeAccountId = computed(() =>
    canAccessVideoInbox(this.session.role(), this.session.knownPermissions())
      ? this.session.accountId()
      : null,
  );

  protected readonly items = signal<TriagedVideoInboxItem[]>([]);
  protected readonly previewId = signal<string | null>(null);
  /** The link whose less used controls are open. */
  protected readonly openId = signal<string | null>(null);
  protected readonly filters = signal(DEFAULT_TRIAGE_FILTERS);
  protected readonly filtersOpen = signal(false);
  /** The menus away from their first option: they change the list even while they are out of sight. */
  protected readonly activeFilters = computed(
    () =>
      this.filterMenus.filter(({ key }) => this.filters()[key] !== DEFAULT_TRIAGE_FILTERS[key])
        .length,
  );
  protected readonly visibleItems = computed(() =>
    filterInbox(this.items(), this.filters(), this.locale),
  );
  protected readonly decisions = TRIAGE_DECISIONS;
  protected readonly useOptions = {
    video: $localize`Vídeo`,
    text: $localize`Texto`,
  };
  protected readonly useKeys = ['video', 'text'] as const;
  protected readonly filterMenus = [
    {
      key: 'decision',
      label: $localize`Filtrar por decisão`,
      options: {
        active: $localize`Fora da lixeira`,
        ...Object.fromEntries(
          TRIAGE_DECISIONS.map((decision) => [decision, this.decisionLabel(decision)]),
        ),
      },
    },
    {
      key: 'platform',
      label: $localize`Filtrar por plataforma`,
      options: {
        all: $localize`Todas as redes`,
        ...Object.fromEntries(
          (['instagram', 'youtube', 'tiktok', 'twitter', 'other'] as const).map((platform) => [
            platform,
            platformLabel(platform),
          ]),
        ),
      },
    },
    {
      key: 'use',
      label: $localize`Filtrar por uso`,
      options: {
        all: $localize`Todos os usos`,
        video: $localize`Usar vídeo`,
        text: $localize`Usar texto`,
      },
    },
    {
      key: 'sort',
      label: $localize`Ordenar links`,
      options: {
        date: $localize`Mais recentes`,
        author: $localize`Autor`,
        duration: $localize`Menor duração`,
      },
    },
  ].map(({ key, label, options }) => ({
    key: key as keyof TriageFilters,
    label,
    options: Object.entries(options),
  }));
  protected readonly selectedId = signal<string | null>(null);
  protected readonly activeItem = computed(
    () =>
      this.visibleItems().find((item) => item.id === this.selectedId()) ?? this.visibleItems()[0],
  );
  private readonly injector = inject(Injector);
  private readonly cards = viewChildren<ElementRef<HTMLLIElement>>('inboxCard');
  protected readonly formatClips = formatClips;
  protected readonly loading = signal(true);
  /** The list could not be read and there is nothing on the screen: an error to retry, never an empty box. */
  protected readonly loadFailed = signal(false);
  /** The number of links is only told when it is known. */
  protected readonly counted = computed(
    () => !this.loadFailed() && (!this.loading() || this.items().length > 0),
  );
  protected readonly feedback = signal<{ text: string; bad: boolean } | null>(null);
  protected readonly inputUrl = signal('');
  protected readonly adding = signal(false);
  protected readonly sharedLink = signal<SharedLink | null>(null);
  protected readonly savingShare = signal(false);
  protected readonly copiedId = signal<string | null>(null);
  protected readonly importing = signal(false);
  protected readonly importAccept = IMPORT_ACCEPT;
  private readonly tours = inject(TourService);
  protected readonly toursOn = inject(TOUR_CONFIG).enabled;
  /** Looked up again whenever a tour opens or closes: that is when the mark changes. */
  protected readonly tourUnfinished = computed(() => {
    this.tours.open();
    return this.tours.unfinished(VIDEOS_TOUR);
  });

  constructor() {
    let previousAccount = this.activeAccountId();
    effect(() => {
      const accountId = this.activeAccountId();
      if (accountId === previousAccount) return;
      previousAccount = accountId;
      this.items.set([]);
      this.selectedId.set(null);
      this.previewId.set(null);
      this.openId.set(null);
      this.filters.set(DEFAULT_TRIAGE_FILTERS);
      this.filtersOpen.set(false);
      this.feedback.set(null);
      this.loadFailed.set(false);
      this.copiedId.set(null);
      this.inputUrl.set('');
      this.adding.set(false);
      this.sharedLink.set(null);
      this.savingShare.set(false);
      this.importing.set(false);
      if (accountId) untracked(() => void this.loadItems());
      else this.loading.set(false);
    });
  }

  async ngOnInit(): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) {
      this.loading.set(false);
      return;
    }
    this.receiveShare(accountId);
    await this.loadItems();
  }

  /** Any app can send a link here, so it is only shown: `confirmShare` saves it. */
  private receiveShare(accountId: string): void {
    const query = this.route.snapshot.queryParamMap;
    const share = query.get('share');
    const payload = { url: query.get('url'), text: query.get('text'), title: query.get('title') };

    if (!share && !Object.values(payload).some((value) => value?.trim())) {
      // Em uma visita sem conteúdo novo, retoma o compartilhamento que ficou sem resposta nesta aba.
      const interrupted = interruptedShareId(accountId);
      // O registro já não existe: descarta também a marca que apontava para ele.
      if (interrupted && !this.askAboutPending(interrupted, accountId)) {
        clearPendingShare(interrupted);
      }
      return;
    }

    const asking = share ? this.askAboutPending(share, accountId) : this.askAbout(payload, null);
    if (!asking && (!share || share === SHARE_WITHOUT_LINK)) {
      // An id without a record (already saved or expired) says nothing about the link: no notice.
      this.showError(this.noLinkMessage());
    }
    // A reload asks again: about a record through its mark, about a link in the address through the address.
    if (share || !asking) this.clearQuery();
  }

  private askAboutPending(id: string, accountId: string): boolean {
    const pending = peekPendingShare(id);
    if (!pending) return false;
    markInterruptedShare(id, accountId);
    return this.askAbout(pending, id);
  }

  private askAbout(payload: RawSharePayload, id: string | null): boolean {
    const link = this.inboxService.sharedLink(payload);
    if (!link) return false;
    this.sharedLink.set({ id, payload, url: link.canonical_url });
    return true;
  }

  protected async confirmShare(): Promise<void> {
    const accountId = this.activeAccountId();
    const shared = this.sharedLink();
    if (!accountId || !shared || this.savingShare()) return;

    this.savingShare.set(true);
    try {
      const pending = shared.id ? await this.inboxService.processPendingShare(shared.id) : null;
      if (this.activeAccountId() !== accountId) return;
      // The record can expire while the question is open: the link on the screen is still the one saved.
      const item = pending ?? (await this.inboxService.captureShare(shared.payload));
      if (this.activeAccountId() !== accountId) return;
      this.closeShare(shared);
      if (item) this.showFeedback(this.savedMessage(item));
      else this.showError(this.noLinkMessage());
      await this.loadItems();
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showError(
        $localize`:@@videos.inbox.save-error:Não foi possível salvar o link. Tente novamente.`,
      );
    } finally {
      if (this.activeAccountId() === accountId) this.savingShare.set(false);
    }
  }

  protected closeShare({ id }: SharedLink): void {
    this.sharedLink.set(null);
    if (id) clearPendingShare(id);
    else this.clearQuery();
  }

  /** Limpa a query string para não repetir o compartilhamento ao recarregar. */
  private clearQuery(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }

  private savedMessage(item: { triage?: VideoTriage['triage'] }): string {
    return item.triage === 'trash'
      ? $localize`:@@videos.inbox.feedback.discarded:Este link já foi descartado antes. Veja os descartados no filtro.`
      : $localize`:@@videos.inbox.feedback.saved:Link salvo com sucesso!`;
  }

  private noLinkMessage(): string {
    return $localize`:@@videos.inbox.feedback.invalid:Nenhum link válido encontrado no texto informado.`;
  }

  protected async loadItems(): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) return;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const list = await this.inboxService.list();
      if (this.activeAccountId() === accountId) this.items.set(list);
    } catch {
      if (this.activeAccountId() !== accountId) return;
      if (!this.items().length) this.loadFailed.set(true);
      else {
        this.showError(
          $localize`:@@videos.inbox.load-error:Não foi possível carregar os links salvos.`,
        );
      }
    } finally {
      if (this.activeAccountId() === accountId) this.loading.set(false);
    }
  }

  protected async addManual(): Promise<void> {
    const accountId = this.activeAccountId();
    const raw = this.inputUrl().trim();
    if (!accountId || !raw) return;

    this.adding.set(true);
    try {
      const item = await this.inboxService.captureShare({ text: raw }, 'manual');
      if (this.activeAccountId() !== accountId) return;
      if (item) {
        this.inputUrl.set('');
        this.showFeedback(this.savedMessage(item));
        await this.loadItems();
      } else {
        this.showError(this.noLinkMessage());
      }
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showError(
        $localize`:@@videos.inbox.save-error:Não foi possível salvar o link. Tente novamente.`,
      );
    } finally {
      if (this.activeAccountId() === accountId) this.adding.set(false);
    }
  }

  /** Importa o .zip da exportação do Instagram (ou o `links.json`), lido só no aparelho. */
  protected async importExport(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    const accountId = this.activeAccountId();
    if (!files.length || !accountId) return;

    this.importing.set(true);
    try {
      // A exportação grande vem em várias partes: todas entram num lote só.
      const links: Awaited<ReturnType<typeof readInstagramExportFile>> = [];
      const skippedFiles: string[] = [];
      let firstSkip: InstagramImportError | null = null;
      for (const file of files) {
        try {
          for (const link of await readInstagramExportFile(file)) {
            if (links.length >= MAX_IMPORT_LINKS) break;
            links.push(link);
          }
        } catch (error) {
          // Uma parte sem a conversa consigo mesmo não invalida as demais.
          // Parte só de mídia (ZIP sem mensagens) também é ignorada.
          const skippable =
            error instanceof InstagramImportError &&
            (error.reason === 'no_self_conversation' || error.reason === 'no_messages');
          if (!skippable) throw error;
          // A causa mais útil: "sem conversa consigo mesmo" vale mais que "sem mensagens".
          if (firstSkip?.reason !== 'no_self_conversation') firstSkip = error;
          skippedFiles.push(file.name);
        }
      }
      if (skippedFiles.length === files.length && firstSkip) throw firstSkip;
      if (this.activeAccountId() !== accountId) return;
      const summary = await this.inboxService.importLinks(links);
      if (this.activeAccountId() !== accountId) return;
      const label = this.importSummaryLabel(summary);
      const skipped = skippedFiles.join(', ');
      this.showFeedback(
        skippedFiles.length
          ? label +
              ' ' +
              $localize`:@@videos.inbox.import.skipped-files:Arquivos ignorados por falta da conversa com você mesmo: ${skipped}:files:.`
          : label,
      );
      await this.loadItems();
    } catch (error) {
      if (this.activeAccountId() !== accountId) return;
      this.showError(this.importErrorLabel(error));
    } finally {
      if (this.activeAccountId() === accountId) this.importing.set(false);
    }
  }

  private importSummaryLabel({ added, existing, invalid }: ImportSummary): string {
    const base = $localize`:@@videos.inbox.import.summary:Importação concluída: ${added}:added: novos, ${existing}:existing: já estavam na caixa.`;
    return invalid
      ? base + ' ' + $localize`:@@videos.inbox.import.invalid:${invalid}:invalid: links recusados.`
      : base;
  }

  private importErrorLabel(error: unknown): string {
    const reason =
      error instanceof InstagramImportError || error instanceof ZipFormatError
        ? error.reason
        : null;
    switch (reason) {
      case 'too_large':
        return $localize`:@@videos.inbox.import.too-large:O arquivo é grande demais para importar.`;
      case 'unsupported_compression':
        return $localize`:@@videos.inbox.import.unsupported-compression:O ZIP usa um método de compactação incompatível.`;
      case 'invalid_zip_entry':
        return $localize`:@@videos.inbox.import.invalid-zip-entry:O ZIP tem uma entrada inválida. Baixe a exportação novamente.`;
      case 'no_self_conversation':
        return $localize`:@@videos.inbox.import.no-self:A exportação não tem a conversa com você mesmo. Exporte as mensagens em formato JSON.`;
      case 'no_messages':
        return $localize`:@@videos.inbox.import.no-messages:O ZIP não tem mensagens. Exporte as mensagens em formato JSON.`;
      case 'not_json':
      case 'unknown_schema':
        return $localize`:@@videos.inbox.import.unknown:O arquivo não é uma lista de links da exportação do Instagram.`;
      default:
        return $localize`:@@videos.inbox.import.error:Não foi possível importar os links. Tente novamente.`;
    }
  }

  protected onInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.inputUrl.set(target.value);
  }

  protected setFilter<K extends keyof TriageFilters>(key: K, value: TriageFilters[K]): void {
    this.filters.update((filters) => ({ ...filters, [key]: value }));
  }

  protected clearFilters(): void {
    this.filters.set(DEFAULT_TRIAGE_FILTERS);
  }

  protected decisionLabel(decision: TriageDecision): string {
    switch (decision) {
      case 'pending':
        return $localize`:@@videos.inbox.triage.pending:Pendente`;
      case 'transcribe':
        return $localize`:@@videos.inbox.triage.transcribe:Transcrever`;
      case 'keep':
        return $localize`:@@videos.inbox.triage.keep:Manter sem transcrição`;
      case 'trash':
        return $localize`:@@videos.inbox.triage.trash:Descartar`;
    }
  }

  protected decide(id: string, triage: TriageDecision): Promise<void> {
    return this.saveTriage(id, () => ({ triage }));
  }

  /**
   * Saves the chosen decision and shows the stored one again when the save does not go through.
   * The native select already shows the choice, so a failed save rolls it back on purpose.
   */
  protected async decideFromSelect(id: string, select: HTMLSelectElement): Promise<void> {
    await this.decide(id, select.value as TriageDecision);
    const stored = this.items().find((item) => item.id === id);
    if (stored && select.value !== stored.triage) select.value = stored.triage;
  }

  protected toggleUse(id: string, key: keyof VideoTriage['use']): Promise<void> {
    return this.saveTriage(id, ({ use }) => ({ use: { ...use, [key]: !use[key] } }));
  }

  protected toggleMore(id: string): void {
    this.previewId.set(null);
    this.openId.update((current) => (current === id ? null : id));
  }

  protected togglePreview(id: string): void {
    this.previewId.update((current) => (current === id ? null : id));
  }

  protected addClip(id: string, clip: { start: number; end: number }): Promise<void> {
    const round = (value: number) => Math.round(value * 100) / 100;
    const added = { start: round(clip.start), end: round(clip.end) };
    return this.saveTriage(id, ({ clips }) => ({ clips: [...clips, added] }));
  }

  protected saveClips(id: string, input: HTMLInputElement): void {
    const clips = parseClips(input.value);
    input.setCustomValidity(
      clips
        ? ''
        : $localize`:@@videos.inbox.triage.invalid-clips:Informe intervalos em segundos, por exemplo 0-12.5, 20-30.`,
    );
    if (!clips) {
      input.reportValidity();
      return;
    }
    // Only the `clips` parsed above are saved; text typed while the save runs is never written,
    // and the field keeps it instead of being reset to the stored ranges.
    const submittedValue = input.value;
    void this.saveTriage(id, () => ({ clips })).then(() => {
      if (input.value !== submittedValue) return;
      const stored = this.items().find((item) => item.id === id);
      if (stored) input.value = formatClips(stored.clips);
    });
  }

  protected copyDecisions(input: HTMLTextAreaElement): void {
    input.value = formatTriageText(this.items());
    input.select();
    navigator.clipboard?.writeText(input.value).catch(() => {
      this.showError(
        $localize`:@@videos.inbox.triage.copy-error:Não foi possível copiar as decisões.`,
      );
    });
  }

  protected async restoreDecisions(text: string): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) return;
    try {
      const summary = await this.inboxService.restoreTriage(text);
      if (this.activeAccountId() !== accountId) return;
      if (!summary) {
        this.showError(
          $localize`:@@videos.inbox.triage.invalid-text:Cole um texto de decisões copiado antes.`,
        );
        return;
      }
      const { restored, skipped } = summary;
      this.showFeedback(
        $localize`:@@videos.inbox.triage.restored:${restored}:restored: decisões restauradas. ${skipped}:skipped: códigos sem correspondência.`,
      );
      await this.loadItems();
    } catch {
      if (this.activeAccountId() === accountId) {
        this.showError(
          $localize`:@@videos.inbox.triage.restore-error:Não foi possível restaurar as decisões.`,
        );
      }
    }
  }

  protected openTour(): void {
    this.tours.request(VIDEOS_TOUR);
  }

  protected handleShortcut(event: KeyboardEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      target?.closest(
        'dialog, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
      )
    )
      return;
    const item = this.activeItem();
    if (!this.activeAccountId() || this.loading() || !item) return;
    const key = event.key.toLowerCase();
    const decision = DECISION_KEYS[key];
    if (decision || key === 'v' || key === 'x') {
      event.preventDefault();
      if (event.repeat) return;
      if (decision) void this.decide(item.id, decision);
      else void this.toggleUse(item.id, key === 'v' ? 'video' : 'text');
    } else if (key === 'j' || key === 'k') {
      event.preventDefault();
      const cards = this.cards();
      const index = this.visibleItems().indexOf(item) + (key === 'j' ? 1 : -1);
      // The first and last cards keep the focus: there is no wrap-around.
      if (index >= 0 && index < cards.length) cards[index].nativeElement.focus();
    }
  }

  /** The card that left the list hands the selection and focus to the next one (or the previous one). */
  private advanceTo(next: TriagedVideoInboxItem | undefined): void {
    this.selectedId.set(next?.id ?? null);
    if (!next) return;
    afterNextRender(
      () =>
        this.cards()
          .find((card) => card.nativeElement.dataset['id'] === next.id)
          ?.nativeElement.focus(),
      { injector: this.injector },
    );
  }

  private async saveTriage(
    id: string,
    update: (triage: VideoTriage) => Partial<VideoTriage>,
  ): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) return;
    try {
      const updated = await this.inboxService.updateTriage(id, update);
      if (updated && this.activeAccountId() === accountId) {
        const wasActive = this.activeItem()?.id === id;
        const before = this.visibleItems();
        const index = before.findIndex((item) => item.id === id);
        this.items.update((items) => items.map((item) => (item.id === id ? updated : item)));
        const remaining = this.visibleItems();
        if (wasActive && index >= 0 && !remaining.some((item) => item.id === id)) {
          // Neighbours are picked by identity, so a reordered list cannot hand focus to another card.
          const stillVisible = (candidate: TriagedVideoInboxItem | undefined) =>
            candidate && remaining.find((item) => item.id === candidate.id);
          this.advanceTo(stillVisible(before[index + 1]) ?? stillVisible(before[index - 1]));
        }
      }
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showError(
        $localize`:@@videos.inbox.triage.save-error:Não foi possível salvar a decisão.`,
      );
    }
  }

  protected async copyLink(item: TriagedVideoInboxItem): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId || !isHttpUrl(item.canonical_url)) return;
    try {
      await navigator.clipboard.writeText(item.canonical_url);
      if (this.activeAccountId() !== accountId) return;
      this.copiedId.set(item.id);
      setTimeout(() => {
        if (this.activeAccountId() === accountId && this.copiedId() === item.id) {
          this.copiedId.set(null);
        }
      }, 2000);
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showError(
        $localize`:@@videos.inbox.feedback.copy-error:Não foi possível copiar o link.`,
      );
    }
  }

  /**
   * Retorna a URL se o protocolo for estritamente http: ou https:, ou null caso contrário.
   * Impede que URLs com esquemas como javascript:, data:, blob: ou file: sejam colocadas em href.
   */
  protected safeHref(url: string): string | null {
    return isHttpUrl(url) ? url : null;
  }

  protected getPlatformLabel(platform: VideoPlatform): string {
    return platformLabel(platform);
  }

  protected getStatusLabel(status: TriagedVideoInboxItem['status']): string {
    return statusLabel(status);
  }

  protected getViaLabel(via: TriagedVideoInboxItem['captured_via']): string {
    return viaLabel(via);
  }

  protected getItemsCountLabel(count: number): string {
    return $localize`:@@videos.inbox.items-count:${count} itens na caixa`;
  }

  protected getActiveFiltersLabel(count: number): string {
    return $localize`:@@videos.inbox.filters.active:Em uso: ${count}:count:`;
  }

  protected getMoreAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.action.more-aria:Mais opções de ${url}:url:`;
  }

  protected getDecisionAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.triage.decision-aria:Decisão do item ${url}:url:`;
  }

  protected getUseAriaLabel(use: string, url: string): string {
    return $localize`:@@videos.inbox.triage.use-aria:${use}:use: de ${url}:url:`;
  }

  protected getClipsAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.triage.clips-aria:Trechos em segundos de ${url}:url:`;
  }

  protected getCopyAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.action.copy-aria:Copiar link de ${url}`;
  }

  protected formatCapturedDate(iso: string): string {
    try {
      const d = new Date(iso);
      return (
        d.toLocaleDateString(this.locale, {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        }) +
        ' ' +
        d.toLocaleTimeString(this.locale, {
          hour: '2-digit',
          minute: '2-digit',
        })
      );
    } catch {
      return iso;
    }
  }

  private showError(text: string): void {
    this.showFeedback(text, true);
  }

  private showFeedback(text: string, bad = false): void {
    const accountId = this.activeAccountId();
    const message = { text, bad };
    this.feedback.set(message);
    setTimeout(() => {
      if (this.activeAccountId() === accountId && this.feedback() === message) {
        this.feedback.set(null);
      }
    }, 3500);
  }
}
