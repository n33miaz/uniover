import { reinstallLink } from './reinstall-link';

const ORIGIN = 'https://example.com';
const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';

function link(userAgent: string, ...brands: string[]) {
  const userAgentData = brands.length ? { brands: brands.map((brand) => ({ brand })) } : undefined;
  return reinstallLink({
    navigator: { userAgent, userAgentData },
    location: { origin: ORIGIN },
  } as unknown as Window);
}

describe('reinstallLink', () => {
  it.each([
    ['Chrome', `${CHROME} Chrome/150.0.0.0 Mobile Safari/537.36`, 'com.android.chrome'],
    [
      'Samsung Internet',
      `${CHROME} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`,
      'com.sec.android.app.sbrowser',
    ],
    [
      'Edge',
      `${CHROME} Chrome/150.0.0.0 Mobile Safari/537.36 EdgA/150.0.0.0`,
      'com.microsoft.emmx',
    ],
  ])('leaves the installed app for %s itself', (name, userAgent, browser) => {
    const href = link(userAgent, 'Chromium', name === 'Chrome' ? 'Google Chrome' : name);
    expect(href).toMatch(/^intent:\/\/example\.com\/instalar\?trocar#Intent;scheme=https;/);
    expect(href).toContain(`;package=${browser};`);
    const back = new URL(decodeURIComponent(/S\.browser_fallback_url=([^;]+);end$/.exec(href)![1]));
    expect(back.origin + back.pathname).toBe(`${ORIGIN}/instalar`);
    expect(back.searchParams.has('trocar')).toBe(true);
  });

  it.each([
    ['another browser made from Chromium', ['Chromium', 'Brave']],
    ['a browser that does not tell its brand', []],
  ])('is the ordinary address in %s', (_, brands) => {
    expect(link(`${CHROME} Chrome/150.0.0.0 Mobile Safari/537.36`, ...brands)).toBe(
      '/instalar?trocar',
    );
  });
});
