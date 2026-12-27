import { describe, expect, it } from 'vitest';
import type { VideoInboxItem } from './video-inbox.model';
import { refResolver, triageRef } from './video-triage-refs';

const link = (canonical_url: string, source_key?: string): VideoInboxItem => ({
  id: canonical_url,
  canonical_url,
  source_key,
  platform: 'other',
  captured_at: '2026-01-01T00:00:00.000Z',
  raw_text: '',
  status: 'link_only',
  captured_via: 'instagram_export',
});

describe('video triage references', () => {
  it('uses the Instagram code, stored or read from the link', () => {
    expect(triageRef(link('https://www.instagram.com/reel/Example/'))).toBe('Example');
    expect(triageRef(link('https://example.com/v', 'instagram:Stored'))).toBe('Stored');
  });

  it('escapes the separators of the copied text and the escape character', () => {
    expect(triageRef(link('https://example.com/a,b;c%2C d'))).toBe(
      'https://example.com/a%2Cb%3Bc%252C%20d',
    );
  });

  it('resolves the current form and both older forms to the current one', () => {
    const item = link('https://example.com/a;b%20c');
    const resolve = refResolver([item]);
    for (const form of [
      triageRef(item),
      'https://example.com/a%3Bb%20c',
      'https://example.com/a;b%20c',
    ]) {
      expect(resolve(form), form).toBe('https://example.com/a%3Bb%2520c');
    }
    expect(resolve('https://example.com/other')).toBeUndefined();
  });

  it('never resolves an older form shared by two links', () => {
    const comma = link('https://example.com/a,b');
    const escaped = link('https://example.com/a%2Cb');
    const resolve = refResolver([
      comma,
      escaped,
      link('https://example.com/a;b%'),
      link('https://example.com/a%3Bb%'),
    ]);
    expect(resolve('https://example.com/a%3Bb%')).toBeUndefined();
    expect(resolve(triageRef(comma))).toBe(triageRef(comma));
    expect(resolve(triageRef(escaped))).toBe(triageRef(escaped));
  });
});
