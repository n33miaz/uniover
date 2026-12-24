import { Injectable, effect, inject } from '@angular/core';
import { SessionState } from '../../core/session/session-state';
import { VIDEO_INBOX_DB_FACTORY, VideoInboxDb } from './video-inbox-db';
import {
  type RawSharePayload,
  type TriagedVideoInboxItem,
  type VideoInboxCapture,
  type VideoInboxItem,
  type VideoTriage,
  withTriage,
} from './video-inbox.model';
import { extractVideoUrl } from './video-url-extractor';
import { clampShareParam, clampSharePayload, MAX_SHARE_PARAM_LENGTH } from './share-input-limits';
import {
  type NormalizedVideoUrl,
  isHttpUrl,
  normalizeVideoUrl,
  videoSourceKey,
} from './video-url-normalizer';
import { clearPendingShare, peekPendingShare } from './pending-share-storage';
import type { ExportedLink } from './instagram-export-import';
import { isClipRange, restoreTriageText } from './video-triage';

export interface ImportSummary {
  /** Links novos gravados na caixa. */
  readonly added: number;
  /** Links que já estavam na caixa ou repetidos no próprio arquivo. */
  readonly existing: number;
  /** Links recusados (sem URL http/https de vídeo). */
  readonly invalid: number;
}

@Injectable({ providedIn: 'root' })
export class VideoInboxService {
  private readonly session = inject(SessionState);
  private readonly dbFactory = inject(VIDEO_INBOX_DB_FACTORY);

  private database: VideoInboxDb | undefined;
  private account: string | undefined;

  constructor() {
    // Sign out or another account: close at once, without waiting for the next call. The data stays on the device,
    // and a closed Dexie instance never reopens, so a call still running on it cannot bring it back.
    effect(() => {
      const accountId = this.session.accountId();
      if (this.account === accountId) return;
      this.database?.close();
      this.database = undefined;
      this.account = undefined;
    });
  }

  private db(): VideoInboxDb {
    const accountId = this.session.accountId();
    if (!accountId) throw new Error('É preciso entrar para acessar a caixa de vídeos.');
    if (!this.database || this.account !== accountId) {
      this.database?.close();
      this.database = this.dbFactory(accountId);
      this.account = accountId;
    }
    return this.database;
  }

  /**
   * Lista todos os links salvos na caixa, em ordem cronológica inversa (mais recentes primeiro).
   */
  async list(): Promise<TriagedVideoInboxItem[]> {
    const db = this.db();
    return (await db.items.orderBy('captured_at').reverse().toArray()).map(withTriage);
  }

  /**
   * Salva diretamente um item capturado no banco local.
   */
  async add(item: VideoInboxCapture): Promise<TriagedVideoInboxItem> {
    const db = this.db();
    return db.transaction('rw', db.items, async () => {
      const validated = this.validated(item);
      const stored = await db.items.get(item.id);
      if (!stored) {
        // The same link captured again keeps its row, so a discarded link stays discarded.
        const sameLink = await db.items.where('source_key').equals(validated.source_key!).first();
        if (sameLink) return withTriage(sameLink);
      }
      const saved = withTriage({ ...stored, ...validated });
      await db.items.put(saved);
      return saved;
    });
  }

  /**
   * Grava os links de uma exportação do Instagram. O mesmo vídeo nunca entra duas vezes:
   * a chave é o código do link (`instagram:<código>`), já salvo antes ou repetido no arquivo.
   */
  async importLinks(links: readonly ExportedLink[]): Promise<ImportSummary> {
    const fresh = new Map<string, VideoInboxCapture>();
    let invalid = 0;
    let repeated = 0;
    for (const link of links) {
      // A exportação traz URLs absolutas; caminho de anexo (relativo) não vira https://.
      if (!isHttpUrl(link.url)) {
        invalid++;
        continue;
      }
      const normalized = normalizeVideoUrl(link.url);
      let item: VideoInboxCapture;
      try {
        item = this.validated({
          id: crypto.randomUUID(),
          canonical_url: normalized.canonical_url,
          platform: normalized.platform,
          captured_at: link.captured_at,
          raw_text: normalized.canonical_url,
          captured_via: 'instagram_export',
          status: 'link_only',
          title: link.title,
          author: link.author,
        });
      } catch {
        invalid++;
        continue;
      }
      const key = item.source_key!;
      const previous = fresh.get(key);
      if (!previous) {
        fresh.set(key, item);
        continue;
      }
      repeated++;
      // Vale a mensagem mais antiga; legenda e autor vazios são completados pela outra.
      const [oldest, other] =
        item.captured_at < previous.captured_at ? [item, previous] : [previous, item];
      fresh.set(key, {
        ...oldest,
        title: oldest.title || other.title,
        author: oldest.author || other.author,
      });
    }
    const db = this.db();
    return db.transaction('rw', db.items, async () => {
      const known = new Set(
        await db.items
          .where('source_key')
          .anyOf([...fresh.keys()])
          .uniqueKeys(),
      );
      const added = [...fresh.values()].filter((item) => !known.has(item.source_key!));
      await db.items.bulkAdd(added.map(withTriage));
      return { added: added.length, existing: repeated + fresh.size - added.length, invalid };
    });
  }

  /** Aplica os limites de texto e recusa o que não for link http/https de vídeo. */
  private validated(input: VideoInboxCapture): VideoInboxCapture {
    // Triage fields never come from a capture, even when a caller passes them anyway.
    const item: { -readonly [K in keyof VideoInboxItem]: VideoInboxItem[K] } = { ...input };
    delete item.triage;
    delete item.use;
    delete item.clips;
    const raw_text = clampShareParam(item.raw_text) ?? '';
    if (item.canonical_url.length > MAX_SHARE_PARAM_LENGTH) {
      throw new Error('URL de vídeo longa demais.');
    }
    const title = clampShareParam(item.title);
    if (
      !isHttpUrl(item.canonical_url) ||
      !extractVideoUrl({ url: item.canonical_url, text: raw_text, title })
    ) {
      throw new Error('URL de vídeo inválida.');
    }
    const source_key = videoSourceKey(item.canonical_url);
    if (source_key.length > MAX_SHARE_PARAM_LENGTH) throw new Error('Chave de vídeo longa demais.');
    return { ...item, raw_text, title, source_key };
  }

  async updateTriage(
    id: string,
    update: (triage: VideoTriage) => Partial<VideoTriage>,
  ): Promise<TriagedVideoInboxItem | undefined> {
    const db = this.db();
    return db.transaction('rw', db.items, async () => {
      const stored = await db.items.get(id);
      if (!stored) return;
      const item = withTriage(stored);
      const changes = update(item);
      if (changes.clips?.some(({ start, end }) => !isClipRange(start, end))) {
        throw new Error('Trecho de vídeo inválido.');
      }
      const updated = { ...item, ...changes };
      await db.items.put(updated);
      return updated;
    });
  }

  async restoreTriage(text: string): Promise<{ restored: number; skipped: number } | null> {
    const db = this.db();
    return db.transaction('rw', db.items, async () => {
      const items = (await db.items.toArray()).map(withTriage);
      const result = restoreTriageText(items, text);
      if (!result) return null;
      if (result.changed.length) await db.items.bulkPut(result.changed);
      return { restored: result.changed.length, skipped: result.unknown };
    });
  }

  /**
   * Remove um item da caixa pelo seu identificador.
   */
  async delete(id: string): Promise<void> {
    const db = this.db();
    await db.items.delete(id);
  }

  /** The link a capture of this content would save, or `null` when it has no http/https link. */
  sharedLink(payload: RawSharePayload): NormalizedVideoUrl | null {
    const extractedUrl = extractVideoUrl(clampSharePayload(payload));
    if (!extractedUrl) return null;
    const normalized = normalizeVideoUrl(extractedUrl);
    // Só persiste links http/https; javascript:, data:, blob:, file: e afins são descartados.
    return isHttpUrl(normalized.canonical_url) ? normalized : null;
  }

  /**
   * Extrai a URL do payload compartilhado, normaliza, identifica plataforma e salva o item.
   */
  async captureShare(
    payload: RawSharePayload,
    via: VideoInboxItem['captured_via'] = 'share_target',
    id: string = crypto.randomUUID(),
  ): Promise<TriagedVideoInboxItem | null> {
    payload = clampSharePayload(payload);
    const normalized = this.sharedLink(payload);
    if (!normalized) return null;

    const originalText = payload.text?.trim() || payload.url?.trim() || payload.title?.trim() || '';

    const item: VideoInboxCapture = {
      id,
      canonical_url: normalized.canonical_url,
      platform: normalized.platform,
      captured_at: new Date(payload.timestamp ?? Date.now()).toISOString(),
      raw_text: originalText,
      captured_via: via,
      status: 'link_only',
      title: payload.title?.trim() || null,
    };

    return this.add(item);
  }

  /**
   * Processa o compartilhamento pendente (caso exista) e salva na caixa do usuário atual.
   */
  async processPendingShare(id: string): Promise<VideoInboxItem | null> {
    const pending = peekPendingShare(id);
    if (!pending) return null;
    const item = await this.captureShare(pending, 'share_target', pending.id);
    clearPendingShare(pending.id);
    return item;
  }
}
