import { describe, expect, it } from 'vitest';
import { type VideoInboxItem, withTriage } from './video-inbox.model';
import {
  DEFAULT_TRIAGE_FILTERS,
  filterInbox,
  formatTriageText,
  restoreTriageText,
} from './video-triage';

const legacy: VideoInboxItem = {
  id: 'link-1',
  canonical_url: 'https://www.instagram.com/reel/Example/',
  platform: 'instagram',
  captured_at: '2026-01-01T00:00:00.000Z',
  raw_text: 'Pão caseiro',
  author: 'editor',
  status: 'link_only',
  captured_via: 'instagram_export',
};

describe('video inbox triage', () => {
  it('defaults existing items to pending and retains explicit choices', () => {
    expect(withTriage(legacy)).toEqual({
      ...legacy,
      triage: 'pending',
      use: { video: false, text: false },
      clips: [],
    });
    const discarded = { ...withTriage(legacy), triage: 'trash' as const };
    expect(withTriage(discarded)).toEqual(discarded);
  });

  it('filters decisions, sources and uses, and searches captions, authors and codes', () => {
    const useful = withTriage({ ...legacy, triage: 'keep', use: { video: true, text: true } });
    const other = withTriage({ ...legacy, id: 'link-2', platform: 'youtube', triage: 'trash' });
    for (const search of ['PÃO', 'EDITOR', 'exAMple']) {
      expect(
        filterInbox(
          [other, useful],
          {
            ...DEFAULT_TRIAGE_FILTERS,
            decision: 'keep',
            use: 'video',
            platform: 'instagram',
            search,
          },
          'pt-BR',
        ),
      ).toEqual([useful]);
    }
    expect(filterInbox([other, useful], DEFAULT_TRIAGE_FILTERS, 'pt-BR')).toEqual([useful]);
    expect(
      filterInbox([other, useful], { ...DEFAULT_TRIAGE_FILTERS, decision: 'trash' }, 'pt-BR'),
    ).toEqual([other]);
  });

  it('sorts by date, author and known duration', () => {
    const oldest = withTriage({ ...legacy, author: 'bravo', duration_seconds: 5 });
    const newest = withTriage({
      ...legacy,
      id: 'new',
      author: 'alpha',
      captured_at: '2026-02-01T00:00:00.000Z',
    });
    const items = [oldest, newest];
    expect(filterInbox(items, DEFAULT_TRIAGE_FILTERS, 'pt-BR')).toEqual([newest, oldest]);
    expect(filterInbox(items, { ...DEFAULT_TRIAGE_FILTERS, sort: 'author' }, 'pt-BR')).toEqual([
      newest,
      oldest,
    ]);
    expect(filterInbox(items, { ...DEFAULT_TRIAGE_FILTERS, sort: 'duration' }, 'pt-BR')).toEqual(
      items,
    );
  });

  it('round-trips decisions, uses and clips through the copied text', () => {
    const pending = withTriage(legacy);
    const marked = withTriage({
      ...legacy,
      id: 'link-2',
      canonical_url: 'https://www.instagram.com/reel/Other/',
      triage: 'trash',
      use: { video: true, text: false },
      clips: [
        { start: 0, end: 59.96 },
        { start: 70, end: 80.5 },
      ],
    });
    const text = formatTriageText([pending, marked]);
    expect(text).toContain('LIXO (1): Other');
    expect(text).toContain('SEM DECISÃO (1): Example');
    expect(text).toContain('USAR O VÍDEO (1): Other');
    expect(text).toContain('TRECHOS (1): Other 0:00.0-1:00.0, 1:10.0-1:20.5');

    const blank = [pending, { ...marked, triage: 'pending' as const, use: pending.use, clips: [] }];
    const restored = restoreTriageText(blank, text.replaceAll('\n', '\r\n'))!;
    expect(restored).toMatchObject({ matched: 1, unknown: 0 });
    expect(restored.changed).toEqual([
      { ...marked, clips: [{ start: 0, end: 60 }, marked.clips[1]] },
    ]);
  });

  it('keeps uses and clips when the text has only decisions, and counts unknown codes', () => {
    const item = withTriage({
      ...legacy,
      use: { video: true, text: true },
      clips: [{ start: 1, end: 2 }],
    });
    const restored = restoreTriageText([item], 'TRANSCREVER (2): Example, Missing')!;
    expect(restored.changed).toEqual([{ ...item, triage: 'transcribe' }]);
    expect(restored).toMatchObject({ matched: 1, unknown: 1 });
  });

  it('rejects unrelated text and skips invalid clip ranges', () => {
    const item = withTriage(legacy);
    expect(restoreTriageText([item], 'hello')).toBeNull();
    expect(restoreTriageText([item], 'TRECHOS (1): Example 0:20.0-0:10.0')!.changed).toEqual([]);
  });
});
