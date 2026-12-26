import { describe, expect, it } from 'vitest';
import { extractVideoUrl } from './video-url-extractor';
import { MAX_SHARE_PARAM_LENGTH } from './share-input-limits';

describe('extractVideoUrl', () => {
  it('extracts direct URL when present in payload.url', () => {
    const url = extractVideoUrl({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      text: 'Title of video',
      title: 'Title',
    });
    expect(url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('extracts URL from text when url is empty or null (Android share behavior)', () => {
    const url = extractVideoUrl({
      url: '',
      text: 'Olha que video legal https://www.instagram.com/reel/C3abc123/ compartilhado',
      title: 'Instagram',
    });
    expect(url).toBe('https://www.instagram.com/reel/C3abc123/');
  });

  it('prefers the url field when every field has a different valid link', () => {
    const url = extractVideoUrl({
      url: 'https://youtu.be/from-url',
      text: 'https://youtu.be/from-text',
      title: 'https://youtu.be/from-title',
    });
    expect(url).toBe('https://youtu.be/from-url');
  });

  it('prefers the text link over the title link when url is absent', () => {
    const url = extractVideoUrl({
      text: 'https://youtu.be/from-text',
      title: 'https://youtu.be/from-title',
    });
    expect(url).toBe('https://youtu.be/from-text');
  });

  it('extracts URL from title when url and text are empty', () => {
    const url = extractVideoUrl({
      url: null,
      text: null,
      title: 'https://youtu.be/dQw4w9WgXcQ',
    });
    expect(url).toBe('https://youtu.be/dQw4w9WgXcQ');
  });

  it('extracts URL from title when title contains descriptive text and URL', () => {
    const url = extractVideoUrl({
      title: 'Destaque: https://x.com/uniover/status/1234567890',
    });
    expect(url).toBe('https://x.com/uniover/status/1234567890');
  });

  it('handles typical Android YouTube app share format with newlines', () => {
    const url = extractVideoUrl({
      text: 'Never Gonna Give You Up\nhttps://youtu.be/dQw4w9WgXcQ',
    });
    expect(url).toBe('https://youtu.be/dQw4w9WgXcQ');
  });

  it.each(['\t', '\r', '\n'])('rejects credentials split by %j in the url field', (separator) => {
    expect(extractVideoUrl({ url: `https://user${separator}:senha@example.org/video` })).toBeNull();
  });

  it.each(['@perfil', 'nota: contato@example.org'])(
    'extracts a link followed by %s on a separate line',
    (description) => {
      expect(extractVideoUrl({ text: `https://example.org\n${description}` })).toBe(
        'https://example.org/',
      );
    },
  );

  it('handles typical Android TikTok app share format', () => {
    const url = extractVideoUrl({
      text: 'Confira este video incrivel! https://vm.tiktok.com/ZM8abc123/',
    });
    expect(url).toBe('https://vm.tiktok.com/ZM8abc123/');
  });

  it('strips trailing punctuation like periods, commas, exclamation marks, or closing brackets', () => {
    expect(extractVideoUrl({ text: 'Link: https://youtube.com/watch?v=123.' })).toBe(
      'https://youtube.com/watch?v=123',
    );

    expect(extractVideoUrl({ text: 'Link: https://youtube.com/watch?v=123!' })).toBe(
      'https://youtube.com/watch?v=123',
    );

    expect(extractVideoUrl({ text: 'Link: (https://youtube.com/watch?v=123).' })).toBe(
      'https://youtube.com/watch?v=123',
    );

    expect(extractVideoUrl({ text: 'Veja em [https://instagram.com/p/123] agora' })).toBe(
      'https://instagram.com/p/123',
    );
  });

  it('strips punctuation exposed by closing parentheses and keeps balanced path parentheses', () => {
    expect(extractVideoUrl({ text: '(https://youtu.be/dQw4w9WgXcQ.)' })).toBe(
      'https://youtu.be/dQw4w9WgXcQ',
    );
    expect(extractVideoUrl({ text: '(https://example.org/a_(b).)' })).toBe(
      'https://example.org/a_(b)',
    );
  });

  it('detects and adds https protocol to domain-prefixed URLs without protocol', () => {
    expect(extractVideoUrl({ text: 'Acesse www.youtube.com/watch?v=123' })).toBe(
      'https://www.youtube.com/watch?v=123',
    );

    expect(extractVideoUrl({ text: 'No instagram.com/reel/12345' })).toBe(
      'https://instagram.com/reel/12345',
    );
  });

  it('skips ordinary words and malformed candidates before a valid URL', () => {
    expect(extractVideoUrl({ url: 'Vídeo', text: 'Destaque', title: 'HTTPS://youtu.be/abc' })).toBe(
      'https://youtu.be/abc',
    );
    expect(extractVideoUrl({ text: 'https://bad:port/ veja https://example.org/a_(b)' })).toBe(
      'https://example.org/a_(b)',
    );
    expect(extractVideoUrl({ text: 'https://youtu.be/abc veja agora' })).toBe(
      'https://youtu.be/abc',
    );
    expect(extractVideoUrl({ title: 'Instagram' })).toBeNull();
  });

  it('returns null when no URL is present in any field', () => {
    expect(extractVideoUrl({ text: 'Apenas uma mensagem sem link nenhum' })).toBeNull();
    expect(extractVideoUrl({ title: 'Apenas titulo', text: 'Apenas texto' })).toBeNull();
    expect(extractVideoUrl({})).toBeNull();
    expect(extractVideoUrl(null)).toBeNull();
    expect(extractVideoUrl(undefined)).toBeNull();
  });

  it('truncates text longer than MAX_SHARE_PARAM_LENGTH and extracts URL within range', () => {
    const prefix = 'https://youtu.be/dQw4w9WgXcQ ';
    const oversized = prefix + 'x'.repeat(MAX_SHARE_PARAM_LENGTH * 2);
    const result = extractVideoUrl({ text: oversized });
    expect(result).toBe('https://youtu.be/dQw4w9WgXcQ');
  });

  it('does not extract URL placed beyond the truncation boundary', () => {
    const padding = 'a'.repeat(MAX_SHARE_PARAM_LENGTH);
    const tail = ' https://youtu.be/abc';
    const result = extractVideoUrl({ text: padding + tail });
    expect(result).toBeNull();
  });

  it('handles all fields oversized without throwing', () => {
    const big = 'x'.repeat(MAX_SHARE_PARAM_LENGTH + 1000);
    expect(() => extractVideoUrl({ url: big, text: big, title: big })).not.toThrow();
    expect(extractVideoUrl({ url: big, text: big, title: big })).toBeNull();
  });

  it('does not hang on pathological regex input within the limit', () => {
    // Repetitive near-match pattern that could cause backtracking on the LINK regex.
    const evil = 'https://youtu.be/' + 'a/'.repeat(MAX_SHARE_PARAM_LENGTH / 2);
    const start = performance.now();
    extractVideoUrl({ text: evil.slice(0, MAX_SHARE_PARAM_LENGTH) });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(2000);
  });

  describe('unsafe protocol rejection', () => {
    it('returns null for javascript: scheme in url field', () => {
      expect(extractVideoUrl({ url: 'javascript:alert(1)' })).toBeNull();
    });

    it('returns null for javascript: scheme in text field', () => {
      expect(extractVideoUrl({ text: 'click here javascript:alert(1)' })).toBeNull();
    });

    it('returns null for data: scheme', () => {
      expect(extractVideoUrl({ url: 'data:text/html,<script>alert(1)</script>' })).toBeNull();
    });

    it('returns null for blob: scheme', () => {
      expect(extractVideoUrl({ url: 'blob:https://example.com/uuid-1234' })).toBeNull();
    });

    it('returns null for file: scheme', () => {
      expect(extractVideoUrl({ url: 'file:///etc/passwd' })).toBeNull();
    });

    it('returns null for vbscript: scheme', () => {
      expect(extractVideoUrl({ url: 'vbscript:MsgBox(1)' })).toBeNull();
    });

    it('skips links wrapped by another scheme and keeps the next safe link', () => {
      expect(
        extractVideoUrl({
          text: 'view-source:https://evil.example/x e o vídeo https://youtu.be/abc',
        }),
      ).toBe('https://youtu.be/abc');
    });

    it('still extracts a link right after a pt-BR label with colon', () => {
      expect(extractVideoUrl({ text: 'Veja:https://youtu.be/abc' })).toBe('https://youtu.be/abc');
    });
  });

  describe('extra unmatched closing parentheses', () => {
    it('strips extra unmatched closing parentheses at the end', () => {
      expect(extractVideoUrl({ text: 'Link: https://youtube.com/watch?v=123)))' })).toBe(
        'https://youtube.com/watch?v=123',
      );
      expect(extractVideoUrl({ text: 'Veja (https://youtu.be/abc)) aqui' })).toBe(
        'https://youtu.be/abc',
      );
    });

    it('keeps balanced parentheses inside the path', () => {
      expect(extractVideoUrl({ text: 'https://example.org/a_(b)' })).toBe(
        'https://example.org/a_(b)',
      );
      expect(extractVideoUrl({ text: 'https://example.org/a_(b))' })).toBe(
        'https://example.org/a_(b)',
      );
    });
  });

  describe('credentialed URLs in text and title fields', () => {
    it('returns null when text contains credentialed URL even if valid URL appears later', () => {
      expect(
        extractVideoUrl({
          text: 'https://user:pass@youtube.com/watch?v=123 e depois https://youtu.be/abc',
        }),
      ).toBeNull();
    });

    it('returns null when title contains credentialed URL', () => {
      expect(
        extractVideoUrl({
          title: 'https://user:senha@instagram.com/reel/123',
        }),
      ).toBeNull();
    });

    it('returns null when url field contains credentialed URL', () => {
      expect(
        extractVideoUrl({
          url: 'https://user:pass@tiktok.com/@user/video/123',
        }),
      ).toBeNull();
    });

    it('returns null when credentials appear in any field with valid URL in another', () => {
      expect(
        extractVideoUrl({
          url: 'https://user:pass@youtube.com/watch?v=123',
          text: 'https://youtu.be/abc',
        }),
      ).toBeNull();
      expect(
        extractVideoUrl({
          text: 'https://user:pass@youtube.com/watch?v=123',
          title: 'https://youtu.be/abc',
        }),
      ).toBeNull();
    });
  });

  describe('embedded wrapper schemes', () => {
    it('skips blob:https://... and returns null when no safe URL follows', () => {
      expect(extractVideoUrl({ url: 'blob:https://example.com/uuid-1234' })).toBeNull();
      expect(extractVideoUrl({ text: 'blob:https://example.com/uuid-1234' })).toBeNull();
    });

    it('skips blob:https://... and extracts next safe URL from text', () => {
      expect(
        extractVideoUrl({
          text: 'blob:https://example.com/uuid-1234 e o vídeo https://youtu.be/abc',
        }),
      ).toBe('https://youtu.be/abc');
    });

    it('skips view-source:https://... and extracts next safe URL', () => {
      expect(
        extractVideoUrl({
          text: 'view-source:https://evil.example/x e o vídeo https://youtu.be/abc',
        }),
      ).toBe('https://youtu.be/abc');
    });

    it('skips javascript:https://... and extracts next safe URL', () => {
      expect(
        extractVideoUrl({
          text: 'javascript:https://evil.example/x e o vídeo https://youtu.be/abc',
        }),
      ).toBe('https://youtu.be/abc');
    });

    it('returns null when only embedded wrapper URLs are present', () => {
      expect(
        extractVideoUrl({ text: 'blob:https://example.com/uuid view-source:https://x.com' }),
      ).toBeNull();
    });
  });

  describe('protocol-less domain links', () => {
    it('extracts youtu.be links without protocol', () => {
      expect(extractVideoUrl({ text: 'youtu.be/dQw4w9WgXcQ' })).toBe(
        'https://youtu.be/dQw4w9WgXcQ',
      );
    });

    it('extracts www.instagram.com/reel/... links without protocol', () => {
      expect(extractVideoUrl({ text: 'www.instagram.com/reel/C3abc123/' })).toBe(
        'https://www.instagram.com/reel/C3abc123/',
      );
    });

    it('extracts instagram.com/reel/... links without protocol', () => {
      expect(extractVideoUrl({ text: 'instagram.com/reel/C3abc123/' })).toBe(
        'https://instagram.com/reel/C3abc123/',
      );
    });

    it('extracts www.youtube.com/watch?v=... links without protocol', () => {
      expect(extractVideoUrl({ text: 'www.youtube.com/watch?v=dQw4w9WgXcQ' })).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      );
    });

    it('extracts tiktok.com links without protocol', () => {
      expect(extractVideoUrl({ text: 'tiktok.com/@user/video/123' })).toBe(
        'https://tiktok.com/@user/video/123',
      );
    });

    it('extracts x.com and twitter.com links without protocol', () => {
      expect(extractVideoUrl({ text: 'x.com/user/status/123' })).toBe(
        'https://x.com/user/status/123',
      );
      expect(extractVideoUrl({ text: 'twitter.com/user/status/123' })).toBe(
        'https://twitter.com/user/status/123',
      );
    });
  });

  describe('unicode punctuation boundaries', () => {
    it('strips trailing unicode right corner bracket', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc」' })).toBe('https://youtu.be/abc');
    });

    it('strips trailing guillemet right', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc»' })).toBe('https://youtu.be/abc');
    });

    it('strips trailing double angle bracket right', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc》' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL from within unicode left corner bracket', () => {
      expect(extractVideoUrl({ text: '「https://youtu.be/abc' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL from within guillemets', () => {
      expect(extractVideoUrl({ text: '«https://youtu.be/abc»' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL from within double angle brackets', () => {
      expect(extractVideoUrl({ text: '《https://youtu.be/abc》' })).toBe('https://youtu.be/abc');
    });
    it.each(['«»', '»«', '‹›', '「」', '『』', '《》', '〈〉'])(
      'ends the link at %s with text right after it',
      (pair) => {
        const [open, close] = pair;
        expect(extractVideoUrl({ text: `${open}https://youtu.be/abc${close}text` })).toBe(
          'https://youtu.be/abc',
        );
        expect(extractVideoUrl({ text: `(https://youtu.be/abc)${close}.` })).toBe(
          'https://youtu.be/abc',
        );
      },
    );
  });

  describe('broken urls across lines', () => {
    it.fails('returns null for URL split across lines', () => {
      // Known gap: partial URL extracted when split by newline
      expect(extractVideoUrl({ text: 'https://youtu.be/\nabc' })).toBeNull();
    });

    it.fails('returns null for URL split by a carriage return', () => {
      // Known gap: partial URL extracted when split by CR
      expect(extractVideoUrl({ text: 'https://youtu.be/\rabc' })).toBeNull();
    });

    it('extracts complete URL when not split across lines', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc\nnext line' })).toBe(
        'https://youtu.be/abc',
      );
    });
  });

  describe('multiline text boundaries', () => {
    it('extracts URL after multiple blank lines', () => {
      expect(extractVideoUrl({ text: 'First\n\n\nhttps://youtu.be/abc\n\n\nLast' })).toBe(
        'https://youtu.be/abc',
      );
    });

    it('extracts URL with Windows line endings', () => {
      expect(extractVideoUrl({ text: 'Line 1\r\nhttps://youtu.be/abc\r\nLine 3' })).toBe(
        'https://youtu.be/abc',
      );
    });

    it('extracts URL with mixed line endings', () => {
      expect(extractVideoUrl({ text: 'Line 1\nhttps://youtu.be/abc\r\nLine 3' })).toBe(
        'https://youtu.be/abc',
      );
    });
  });

  describe('additional adjacent punctuation', () => {
    it('strips trailing semicolon', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc;' })).toBe('https://youtu.be/abc');
    });

    it('strips trailing colon', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc:' })).toBe('https://youtu.be/abc');
    });

    it('strips trailing comma', () => {
      expect(extractVideoUrl({ text: 'https://youtu.be/abc,' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL after leading colon', () => {
      expect(extractVideoUrl({ text: 'Link:https://youtu.be/abc' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL after leading semicolon', () => {
      expect(extractVideoUrl({ text: 'See;https://youtu.be/abc' })).toBe('https://youtu.be/abc');
    });

    it('extracts URL after leading comma', () => {
      expect(extractVideoUrl({ text: 'Here,https://youtu.be/abc' })).toBe('https://youtu.be/abc');
    });
  });
});
