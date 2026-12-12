import {
  Component,
  LOCALE_ID,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { clearPendingShare, interruptedShareId } from './pending-share-storage';
import { type ImportSummary, VideoInboxService } from './video-inbox.service';
import { IMPORT_ACCEPT, InstagramImportError, MAX_IMPORT_LINKS } from './instagram-export-import';
import { readInstagramExportFile } from './instagram-export-zip';
import { ZipFormatError } from './zip-reader';
import { isHttpUrl } from './video-url-normalizer';
import {
  type VideoInboxItem,
  type VideoPlatform,
  canAccessVideoInbox,
  platformLabel,
  statusLabel,
  viaLabel,
} from './video-inbox.model';

@Component({
  selector: 'app-video-inbox-page',
  templateUrl: './video-inbox.page.html',
  styleUrl: './video-inbox.page.css',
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

  protected readonly items = signal<VideoInboxItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly feedback = signal<string | null>(null);
  protected readonly inputUrl = signal('');
  protected readonly adding = signal(false);
  protected readonly copiedId = signal<string | null>(null);
  protected readonly importing = signal(false);
  protected readonly importAccept = IMPORT_ACCEPT;

  constructor() {
    let previousAccount = this.activeAccountId();
    effect(() => {
      const accountId = this.activeAccountId();
      if (accountId === previousAccount) return;
      previousAccount = accountId;
      this.items.set([]);
      this.feedback.set(null);
      this.copiedId.set(null);
      this.inputUrl.set('');
      this.adding.set(false);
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
    try {
      await this.processIncomingOrPending(accountId);
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showFeedback(
        $localize`:@@videos.inbox.save-error:Não foi possível salvar o link. Tente novamente.`,
      );
    }
    if (this.activeAccountId() === accountId) await this.loadItems();
  }

  private async processIncomingOrPending(accountId: string): Promise<void> {
    const query = this.route.snapshot.queryParamMap;
    const share = query.get('share');
    const url = query.get('url');
    const text = query.get('text');
    const title = query.get('title');
    const hasIncomingShare = !!(share || url?.trim() || text?.trim() || title?.trim());

    // Em uma visita sem conteúdo novo, retoma o compartilhamento que o guard desviou nesta aba.
    const interrupted = hasIncomingShare ? null : interruptedShareId(accountId);
    if (interrupted) {
      const resumed = await this.inboxService.processPendingShare(interrupted);
      if (this.activeAccountId() !== accountId) return;
      if (resumed) {
        this.showFeedback($localize`:@@videos.inbox.feedback.saved:Link salvo com sucesso!`);
      } else {
        // O registro já não existe: descarta também a marca que apontava para ele.
        clearPendingShare(interrupted);
      }
    }

    if (hasIncomingShare) {
      const captured = share
        ? await this.inboxService.processPendingShare(share)
        : await this.inboxService.captureShare({ url, text, title });
      if (this.activeAccountId() !== accountId) return;
      if (captured) {
        this.showFeedback($localize`:@@videos.inbox.feedback.saved:Link salvo com sucesso!`);
      }
      // Limpa a query string para não duplicar se recarregar
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: {},
        replaceUrl: true,
      });
    }
  }

  protected async loadItems(): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) return;
    this.loading.set(true);
    try {
      const list = await this.inboxService.list();
      if (this.activeAccountId() === accountId) this.items.set(list);
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showFeedback(
        $localize`:@@videos.inbox.load-error:Não foi possível carregar os links salvos.`,
      );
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
        this.showFeedback($localize`:@@videos.inbox.feedback.saved:Link salvo com sucesso!`);
        await this.loadItems();
      } else {
        this.showFeedback(
          $localize`:@@videos.inbox.feedback.invalid:Nenhum link válido encontrado no texto informado.`,
        );
      }
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showFeedback(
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
      this.showFeedback(this.importErrorLabel(error));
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

  protected async deleteItem(id: string): Promise<void> {
    const accountId = this.activeAccountId();
    if (!accountId) return;
    try {
      await this.inboxService.delete(id);
    } catch {
      if (this.activeAccountId() !== accountId) return;
      this.showFeedback($localize`:@@videos.inbox.delete-error:Não foi possível excluir o link.`);
      return;
    }
    if (this.activeAccountId() !== accountId) return;
    this.items.update((prev) => prev.filter((item) => item.id !== id));
    this.showFeedback($localize`:@@videos.inbox.feedback.deleted:Link removido da caixa.`);
  }

  protected async copyLink(item: VideoInboxItem): Promise<void> {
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
      this.showFeedback(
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

  protected getStatusLabel(status: VideoInboxItem['status']): string {
    return statusLabel(status);
  }

  protected getViaLabel(via: VideoInboxItem['captured_via']): string {
    return viaLabel(via);
  }

  protected getItemsCountLabel(count: number): string {
    return $localize`:@@videos.inbox.items-count:${count} itens na caixa`;
  }

  protected getCopyAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.action.copy-aria:Copiar link de ${url}`;
  }

  protected getDeleteAriaLabel(url: string): string {
    return $localize`:@@videos.inbox.action.delete-aria:Excluir link de ${url}`;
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

  private showFeedback(message: string): void {
    const accountId = this.activeAccountId();
    this.feedback.set(message);
    setTimeout(() => {
      if (this.activeAccountId() === accountId && this.feedback() === message) {
        this.feedback.set(null);
      }
    }, 3500);
  }
}
