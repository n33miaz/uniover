import { canUseModule } from '../../core/auth/guest-home';
import type { AccountRole } from '../../core/session/session-state';

export type VideoPlatform = 'instagram' | 'youtube' | 'tiktok' | 'twitter' | 'other';

export const TRIAGE_DECISIONS = ['pending', 'transcribe', 'keep', 'trash'] as const;
export type TriageDecision = (typeof TRIAGE_DECISIONS)[number];

export interface VideoClip {
  readonly start: number;
  readonly end: number;
}

export interface VideoTriage {
  readonly triage: TriageDecision;
  readonly use: { readonly video: boolean; readonly text: boolean };
  readonly clips: readonly VideoClip[];
}

export interface VideoInboxItem extends Partial<VideoTriage> {
  readonly id: string;
  readonly canonical_url: string;
  readonly platform: VideoPlatform;
  readonly captured_at: string;
  readonly raw_text: string;
  readonly captured_via: 'share_target' | 'manual' | 'instagram_export';
  readonly status: 'link_only';
  readonly title?: string | null;
  /** Perfil de quem publicou o vídeo, quando a origem informa (exportação do Instagram). */
  readonly author?: string | null;
  /** Chave de deduplicação: `instagram:<código>` para reels e posts; nos demais, a URL canônica. */
  readonly source_key?: string;
  readonly duration_seconds?: number;
}

/** What a capture supplies; the triage fields are only ever set through `updateTriage`. */
export type VideoInboxCapture = Omit<VideoInboxItem, keyof VideoTriage>;

export type TriagedVideoInboxItem = VideoInboxItem & VideoTriage;

export function withTriage(item: VideoInboxItem): TriagedVideoInboxItem {
  return {
    ...item,
    triage: item.triage ?? 'pending',
    use: item.use ?? { video: false, text: false },
    clips: item.clips ?? [],
  };
}

export interface RawSharePayload {
  readonly url?: string | null;
  readonly text?: string | null;
  readonly title?: string | null;
  readonly timestamp?: number;
}

/** Com papel ou permissões ainda desconhecidos a caixa espera; o dono não precisa da lista. */
export function canAccessVideoInbox(
  role: AccountRole | null,
  permissions: readonly string[] | null,
): boolean {
  if (role === 'owner') return true;
  return role !== null && permissions !== null && canUseModule(role, permissions, 'videos');
}

export function platformLabel(platform: VideoPlatform): string {
  switch (platform) {
    case 'instagram':
      return $localize`:@@videos.platform.instagram:Instagram`;
    case 'youtube':
      return $localize`:@@videos.platform.youtube:YouTube`;
    case 'tiktok':
      return $localize`:@@videos.platform.tiktok:TikTok`;
    case 'twitter':
      return $localize`:@@videos.platform.twitter:X (Twitter)`;
    case 'other':
      return $localize`:@@videos.platform.other:Outros`;
  }
}

export function statusLabel(status: VideoInboxItem['status']): string {
  switch (status) {
    case 'link_only':
      return $localize`:@@videos.inbox.status.link-only:Apenas link`;
  }
}

export function viaLabel(via: VideoInboxItem['captured_via']): string {
  switch (via) {
    case 'manual':
      return $localize`:@@videos.inbox.via.manual:Adicionado à mão`;
    case 'share_target':
      return $localize`:@@videos.inbox.via.share-target:Compartilhamento`;
    case 'instagram_export':
      return $localize`:@@videos.inbox.via.instagram-export:Exportação do Instagram`;
  }
}
