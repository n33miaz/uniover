import { describe, expect, it } from 'vitest';
import {
  InstagramImportError,
  MAX_AUTHOR_LENGTH,
  parseInstagramLinks,
  readInstagramLinksFile,
} from './instagram-export-import';
import { instagramLinksFixture, POST_B, REEL_A } from './testing/instagram-links.fixture';

describe('parseInstagramLinks', () => {
  it('reads url, utc date, caption as title and author', () => {
    const { links, skipped } = parseInstagramLinks(instagramLinksFixture([REEL_A, POST_B]));
    expect(skipped).toBe(0);
    expect(links).toEqual([
      {
        url: REEL_A.url,
        captured_at: '2026-01-02T12:00:00.000Z',
        title: 'Receita de pão inventada',
        author: 'perfil.ficticio',
      },
      { url: POST_B.url, captured_at: '2026-02-03T13:00:00.000Z', title: null, author: null },
    ]);
  });

  it('falls back to the local date and skips entries without url or date', () => {
    const { links, skipped } = parseInstagramLinks(
      instagramLinksFixture([
        { ...REEL_A, data_utc: undefined },
        { ...REEL_A, url: '' },
        { ...REEL_A, data: 'ontem', data_utc: 'ontem' },
        'texto solto',
      ]),
    );
    expect(links.map((l) => l.captured_at)).toEqual(['2026-01-02T12:00:00.000Z']);
    expect(skipped).toBe(3);
  });

  it('caps the author length', () => {
    const author = 'a'.repeat(MAX_AUTHOR_LENGTH + 10);
    const { links } = parseInstagramLinks(
      instagramLinksFixture([{ ...REEL_A, autor_original: author }]),
    );
    expect(links[0].author).toHaveLength(MAX_AUTHOR_LENGTH);
  });

  it('drops a whole emoji that crosses the author cap', () => {
    const before = 'a'.repeat(MAX_AUTHOR_LENGTH - 1);
    const { links } = parseInstagramLinks(
      instagramLinksFixture([{ ...REEL_A, autor_original: `${before}😀` }]),
    );
    expect(links[0].author).toBe(before);
    expect(() => encodeURIComponent(links[0].author as string)).not.toThrow();
  });

  it.each([
    ['not json', 'not_json'],
    ['{"schema":"outro/v1","itens":[]}', 'unknown_schema'],
    ['{"schema":"uniover.instagram-links/v1"}', 'unknown_schema'],
    ['[]', 'unknown_schema'],
  ])('rejects %s', (text, reason) => {
    expect(() => parseInstagramLinks(text)).toThrowError(
      expect.objectContaining({ reason }) as Error,
    );
  });
});

describe('readInstagramLinksFile', () => {
  it('refuses a file over the size limit before reading it', async () => {
    const file = new Blob([instagramLinksFixture([REEL_A])]);
    await expect(readInstagramLinksFile(file, file.size - 1)).rejects.toBeInstanceOf(
      InstagramImportError,
    );
    await expect(readInstagramLinksFile(file, file.size)).resolves.toMatchObject({
      skipped: 0,
    });
  });
});
