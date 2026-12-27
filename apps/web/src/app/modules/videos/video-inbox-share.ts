import { inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  SHARE_WITHOUT_LINK,
  clearPendingShare,
  interruptedShareId,
  markInterruptedShare,
  peekPendingShare,
} from './pending-share-storage';
import { noLinkMessage, savedMessage } from './video-inbox-labels';
import type { RawSharePayload } from './video-inbox.model';
import { VideoInboxService } from './video-inbox.service';

/** A link received from another app, waiting for the person to save it or not. */
export interface SharedLink {
  /** The pending record it came from, or `null` when it came in the address. */
  readonly id: string | null;
  readonly payload: RawSharePayload;
  readonly url: string;
}

/** What the flow needs from the page that shows the question. */
interface SharePage {
  activeAccountId(): string | null;
  showError(text: string): void;
  showFeedback(text: string): void;
  loadItems(): Promise<void>;
}

/** The question about a link received from another app. Create it in an injection context. */
export class VideoInboxShare {
  private readonly inboxService = inject(VideoInboxService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly sharedLink = signal<SharedLink | null>(null);
  readonly savingShare = signal(false);

  constructor(private readonly page: SharePage) {}

  /** Any app can send a link here, so it is only shown: `confirm` saves it. */
  receive(accountId: string): void {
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
      this.page.showError(noLinkMessage());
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

  async confirm(): Promise<void> {
    const accountId = this.page.activeAccountId();
    const shared = this.sharedLink();
    if (!accountId || !shared || this.savingShare()) return;

    this.savingShare.set(true);
    try {
      const pending = shared.id ? await this.inboxService.processPendingShare(shared.id) : null;
      if (this.page.activeAccountId() !== accountId) return;
      // The record can expire while the question is open: the link on the screen is still the one saved.
      const item = pending ?? (await this.inboxService.captureShare(shared.payload));
      if (this.page.activeAccountId() !== accountId) return;
      this.close(shared);
      if (item) this.page.showFeedback(savedMessage(item));
      else this.page.showError(noLinkMessage());
      await this.page.loadItems();
    } catch {
      if (this.page.activeAccountId() !== accountId) return;
      this.page.showError(
        $localize`:@@videos.inbox.save-error:Não foi possível salvar o link. Tente novamente.`,
      );
    } finally {
      if (this.page.activeAccountId() === accountId) this.savingShare.set(false);
    }
  }

  close({ id }: SharedLink): void {
    this.sharedLink.set(null);
    if (id) clearPendingShare(id);
    else this.clearQuery();
  }

  /** Limpa a query string para não repetir o compartilhamento ao recarregar. */
  private clearQuery(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }
}
