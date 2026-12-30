import { summarizeUserAgent } from './audit-user-agent';

describe('summarizeUserAgent', () => {
  it.each([null, '', '   ', '\t\n'])('returns null when no user agent is recorded: %s', (userAgent) => {
    expect(summarizeUserAgent(userAgent)).toBeNull();
  });

  it.each([
    ['Edg/126.0', 'Edge'],
    ['EdgA/126.0', 'Edge'],
    ['EdgiOS/126.0', 'Edge'],
    ['OPR/110.0', 'Opera'],
    ['OPiOS/4.0', 'Opera'],
    ['Opera/9.80', 'Opera'],
    ['Firefox/127.0', 'Firefox'],
    ['FxiOS/127.0', 'Firefox'],
    ['SamsungBrowser/26.0', 'Samsung Internet'],
    ['CriOS/126.0', 'Chrome'],
    ['Chrome/126.0', 'Chrome'],
    ['Chromium/126.0', 'Chrome'],
    ['Version/17.5 Safari/605.1', 'Safari'],
  ])('detects %s as %s', (token, browser) => {
    expect(summarizeUserAgent(`Mozilla/5.0 ${token}`)).toBe(browser);
  });

  it.each([
    ['Edg/126.0 OPR/110.0 Firefox/127.0 Chrome/126.0', 'Edge'],
    ['OPR/110.0 Firefox/127.0 Chrome/126.0', 'Opera'],
    ['Firefox/127.0 SamsungBrowser/26.0 Chrome/126.0', 'Firefox'],
    ['SamsungBrowser/26.0 Chrome/126.0', 'Samsung Internet'],
    ['CriOS/126.0 Chrome/126.0', 'Chrome'],
  ])('uses browser detection priority for %s', (tokens, browser) => {
    expect(summarizeUserAgent(tokens)).toBe(browser);
  });

  it('requires both Safari and Version tokens', () => {
    expect(summarizeUserAgent('Mozilla/5.0 Safari/605.1')).toBe('Aparelho não identificado');
    expect(summarizeUserAgent('Mozilla/5.0 Version/17.5')).toBe('Aparelho não identificado');
  });

  it.each([
    ['iPhone', 'iPhone'],
    ['iPad', 'iPad'],
    ['Android', 'Android'],
    ['CrOS x86_64', 'Chromebook'],
    ['Windows NT 10.0', 'Windows'],
    ['Macintosh; Intel Mac OS X', 'Mac'],
    ['Linux x86_64', 'Linux'],
    ['X11; Ubuntu', 'Linux'],
  ])('detects device token %s as %s', (token, device) => {
    expect(summarizeUserAgent(token)).toBe(device);
  });

  it('combines browser and device labels, and returns either label alone', () => {
    expect(summarizeUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/126.0')).toBe(
      'Chrome no Windows',
    );
    expect(summarizeUserAgent('Firefox/127.0')).toBe('Firefox');
    expect(summarizeUserAgent('iPad')).toBe('iPad');
  });

  it('returns a non-browser product name and uses the unknown fallback otherwise', () => {
    expect(summarizeUserAgent('UniOverAgent/1.0')).toBe('UniOverAgent');
    expect(summarizeUserAgent('UniOverAgent/1.0 (Windows)')).toBe('Windows');
    expect(summarizeUserAgent('Mozilla/5.0')).toBe('Aparelho não identificado');
    expect(summarizeUserAgent('unrecognized value')).toBe('Aparelho não identificado');
  });
});
