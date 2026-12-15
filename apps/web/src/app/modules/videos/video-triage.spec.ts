import { describe, expect, it } from 'vitest';
import { type VideoInboxItem, withTriage } from './video-inbox.model';
import {
  DEFAULT_TRIAGE_FILTERS,
  filterInbox,
  formatClips,
  formatClipTime,
  formatTriageText,
  parseClips,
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
    const oldest = withTriage({ ...legacy, author: 'alpha', duration_seconds: 5 });
    const newest = withTriage({
      ...legacy,
      id: 'new',
      author: 'bravo',
      captured_at: '2026-02-01T00:00:00.000Z',
    });
    const items = [oldest, newest];
    expect(filterInbox(items, DEFAULT_TRIAGE_FILTERS, 'pt-BR')).toEqual([newest, oldest]);
    expect(filterInbox(items, { ...DEFAULT_TRIAGE_FILTERS, sort: 'author' }, 'pt-BR')).toEqual([
      oldest,
      newest,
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
    expect(restored).toMatchObject({ matched: 2, unknown: 0 });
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

  it('filters by each use independently and searches the stored caption', () => {
    const video = withTriage({ ...legacy, id: 'v', use: { video: true, text: false } });
    const text = withTriage({
      ...legacy,
      id: 't',
      use: { video: false, text: true },
      title: 'Receita de brigadeiro',
      raw_text: 'https://www.instagram.com/reel/Example/',
    });
    const run = (filters: Partial<typeof DEFAULT_TRIAGE_FILTERS>) =>
      filterInbox([video, text], { ...DEFAULT_TRIAGE_FILTERS, ...filters }, 'pt-BR');
    expect(run({ use: 'video' })).toEqual([video]);
    expect(run({ use: 'text' })).toEqual([text]);
    expect(run({ search: 'BRIGADEIRO' })).toEqual([text]);
  });

  it('never wipes stored triage when the text matches nothing or is malformed', () => {
    const item = withTriage({
      ...legacy,
      triage: 'transcribe',
      use: { video: true, text: true },
      clips: [{ start: 1, end: 5 }],
    });
    for (const text of [
      'LIXO (1): nonexistent',
      'SEM DECISÃO (0): -',
      'TRANSCREVER (0): -',
      'TRECHOS (1): Example 0:20.0-0:10.0',
      'USAR O VÍDEO (1): Other',
    ]) {
      expect(restoreTriageText([item], text), text).toBeNull();
    }
  });

  it('replaces only the use and clip lines that carry valid data', () => {
    const item = withTriage({
      ...legacy,
      triage: 'transcribe',
      use: { video: true, text: true },
      clips: [{ start: 1, end: 5 }],
    });
    expect(
      restoreTriageText([item], 'TRANSCREVER (1): Example\nUSAR O VÍDEO (1): Example')!.changed,
    ).toEqual([]);
    expect(
      restoreTriageText([item], 'TRANSCREVER (1): Example\nTRECHOS (1): Example 0:20.0-0:10.0')!
        .changed,
    ).toEqual([]);
    expect(
      restoreTriageText([item], 'TRANSCREVER (1): Example\nUSAR O TEXTO (1): -')!.changed,
    ).toEqual([{ ...item, use: { video: true, text: false } }]);
  });

  it('keeps valid sibling clips and drops overflowing or malformed ranges', () => {
    const item = withTriage(legacy);
    const restore = (ranges: string) =>
      restoreTriageText([item], `TRANSCREVER (1): Example\nTRECHOS (1): Example ${ranges}`)!
        .changed[0].clips;
    expect(restore('0:01.0-0:05.0-0:09.0, 0:10.0-0:20.0')).toEqual([{ start: 10, end: 20 }]);
    expect(restore(`0:00.0-${'9'.repeat(310)}:00, 0:10.0-0:20.0`)).toEqual([
      { start: 10, end: 20 },
    ]);
    expect(restore('0:10.0-0:20.0, ')).toEqual([{ start: 10, end: 20 }]);
  });

  it('parses clips with finite, round-trippable ranges only', () => {
    expect(parseClips('')).toEqual([]);
    expect(parseClips('0-12.5, 20-30')).toEqual([
      { start: 0, end: 12.5 },
      { start: 20, end: 30 },
    ]);
    const tiny = [{ start: 0.0000001, end: 5 }];
    expect(formatClips(tiny)).toBe('1e-7-5');
    expect(parseClips(formatClips(tiny))).toEqual(tiny);
    for (const bad of ['0-1e308', '0-1e25', '0-0.04, 10-20', '5-5', '3-1', 'a-b', '1-2-3']) {
      expect(parseClips(bad), bad).toBeNull();
    }
    const clips = parseClips('0-59.96, 70-80.5')!;
    const text = formatTriageText([withTriage({ ...legacy, clips })]);
    expect(text).not.toMatch(/Infinity|NaN|e\+/);
    expect(formatClipTime(0)).toBe('0:00.0');
  });

  it('round-trips links with commas and semicolons', () => {
    const odd = withTriage({
      ...legacy,
      id: 'odd',
      canonical_url: 'https://example.com/v?a=1,2;b=3',
      platform: 'other',
      triage: 'keep',
      clips: [{ start: 1, end: 5 }],
    });
    const blank = { ...odd, triage: 'pending' as const, clips: [] };
    const restored = restoreTriageText([blank], formatTriageText([odd]))!;
    expect(restored).toMatchObject({ matched: 1, unknown: 0 });
    expect(restored.changed).toEqual([odd]);
  });

  it('keeps other sections when only one section names a known item', () => {
    const item = withTriage({
      ...legacy,
      triage: 'keep',
      use: { video: true, text: true },
      clips: [{ start: 1, end: 5 }],
    });
    const text = [
      'SEM DECISÃO (1): Other',
      'USAR O TEXTO (1): Example',
      'USAR O VÍDEO (1): Other',
      'TRECHOS (1): Other 0:02.0-0:03.0',
    ].join('\n');
    const restored = restoreTriageText([item], text)!;
    expect(restored.changed).toEqual([]);
    expect(restored).toMatchObject({ matched: 1, unknown: 1 });
  });

  it('restores distinct links that normalise alike without mixing them', () => {
    const make = (id: string, url: string, triage: 'keep' | 'trash', start: number) =>
      withTriage({
        ...legacy,
        id,
        canonical_url: url,
        platform: 'other',
        triage,
        clips: [{ start, end: start + 10 }],
      });
    const a = make('a', 'https://example.com/v/a,b', 'keep', 1);
    const b = make('b', 'https://example.com/v/a%2Cb', 'trash', 20);
    const restored = restoreTriageText([a, b], formatTriageText([a, b]))!;
    expect(restored).toMatchObject({ matched: 2, unknown: 0 });
    expect(restored.changed).toEqual([]);
  });

  it('still restores older copies that left semicolons unescaped', () => {
    const item = withTriage({
      ...legacy,
      canonical_url: 'https://example.com/a;b',
      platform: 'other',
    });
    const text =
      'MANTER SEM TRANSCREVER (1): https://example.com/a;b\nUSAR O VÍDEO (1): https://example.com/a;b';
    const restored = restoreTriageText([item], text)!;
    expect(restored.changed).toMatchObject([{ triage: 'keep', use: { video: true } }]);
  });

  it('keeps the decision of items that no decision line names', () => {
    const a = withTriage({ ...legacy, triage: 'keep' });
    const b = withTriage({
      ...legacy,
      id: 'link-2',
      canonical_url: 'https://www.instagram.com/reel/Other/',
      triage: 'trash',
    });
    const restored = restoreTriageText([a, b], 'TRANSCREVER (1): Example')!;
    expect(restored.changed).toEqual([{ ...a, triage: 'transcribe' }]);
    const reset = restoreTriageText([a, b], 'SEM DECISÃO (1): Other')!;
    expect(reset.changed).toEqual([{ ...b, triage: 'pending' }]);
  });

  it('keeps the clips of an item whose pasted entry is malformed', () => {
    const a = withTriage({ ...legacy, clips: [{ start: 1, end: 2 }] });
    const b = withTriage({
      ...legacy,
      id: 'link-2',
      canonical_url: 'https://www.instagram.com/reel/Other/',
      clips: [{ start: 3, end: 4 }],
    });
    const restored = restoreTriageText(
      [a, b],
      'TRECHOS (2): Example 0:05.0-0:09.0; Other 0:20.0-0:10.0',
    )!;
    expect(restored.changed).toEqual([{ ...a, clips: [{ start: 5, end: 9 }] }]);
  });

  it('does not rewrite stored clips that round to the pasted ones', () => {
    const item = withTriage({ ...legacy, clips: [{ start: 12.34, end: 20.04 }] });
    const restored = restoreTriageText([item], formatTriageText([item]))!;
    expect(restored.changed).toEqual([]);
  });

  it('rejects unrelated text', () => {
    expect(restoreTriageText([withTriage(legacy)], 'hello')).toBeNull();
  });
});
