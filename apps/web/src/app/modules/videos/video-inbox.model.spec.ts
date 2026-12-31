import type { AccountRole } from '../../core/session/session-state';
import {
  canAccessVideoInbox,
  platformLabel,
  statusLabel,
  viaLabel,
  VideoInboxItem,
  VideoPlatform,
  withTriage,
} from './video-inbox.model';

const item: VideoInboxItem = {
  id: 'item-1',
  canonical_url: 'https://example.com/video/1',
  platform: 'other',
  captured_at: '2026-01-01T00:00:00Z',
  raw_text: 'https://example.com/video/1',
  captured_via: 'manual',
  status: 'link_only',
};

describe('withTriage', () => {
  it('fills the defaults when the triage fields are omitted', () => {
    const input: VideoInboxItem = { ...item };

    expect(withTriage(input)).toEqual({
      ...item,
      triage: 'pending',
      use: { video: false, text: false },
      clips: [],
    });
    expect(input).toEqual(item);
  });

  it('preserves existing triage values', () => {
    const triaged: VideoInboxItem = {
      ...item,
      triage: 'keep',
      use: { video: true, text: true },
      clips: [{ start: 1, end: 5 }],
    };
    const input = structuredClone(triaged);

    const result = withTriage(input);

    expect(result).toEqual(triaged as ReturnType<typeof withTriage>);
    expect(input).toEqual(triaged);
    expect(result).not.toBe(input);
  });
});

describe('canAccessVideoInbox', () => {
  it('allows the owner', () => {
    expect(canAccessVideoInbox('owner')).toBe(true);
  });

  it('refuses other roles and an unknown role', () => {
    // Not an AccountRole today: any value other than the owner must be refused.
    expect(canAccessVideoInbox('member' as AccountRole)).toBe(false);
    expect(canAccessVideoInbox('guest')).toBe(false);
    expect(canAccessVideoInbox(null)).toBe(false);
  });
});

describe('video inbox model labels', () => {
  it('labels every platform', () => {
    const labels: Record<VideoPlatform, string> = {
      instagram: 'Instagram',
      youtube: 'YouTube',
      tiktok: 'TikTok',
      twitter: 'X (Twitter)',
      other: 'Outros',
    };

    for (const [platform, label] of Object.entries(labels)) {
      expect(platformLabel(platform as VideoPlatform)).toBe(label);
    }
  });

  it('labels the link only status', () => {
    expect(statusLabel('link_only')).toBe('Apenas link');
  });

  it('labels every capture source', () => {
    const labels: Record<VideoInboxItem['captured_via'], string> = {
      manual: 'Adicionado à mão',
      share_target: 'Compartilhamento',
      instagram_export: 'Exportação do Instagram',
    };

    for (const [via, label] of Object.entries(labels)) {
      expect(viaLabel(via as VideoInboxItem['captured_via'])).toBe(label);
    }
  });
});
