import { pngIcon, webpIcon } from '../tv-test-kit';
import { TV_KNOWN_APPS } from '../data/tv-suggestions';
import {
  fallbackSymbol,
  knownAppIcon,
  FALLBACK_HUES,
  fallbackGlyph,
  fallbackHue,
  iconSource,
  knownIconSource,
  showsIcon,
  systemAppGlyph,
} from './app-icon-source';

describe('iconSource', () => {
  it('accepts a PNG or a WebP as a data URI', () => {
    expect(iconSource(pngIcon(48, 48))).toBe(pngIcon(48, 48));
    expect(iconSource(webpIcon('lossy', 48, 48))).toBe(webpIcon('lossy', 48, 48));
  });

  it('turns everything else into "no icon": missing, empty, other types and network addresses', () => {
    for (const value of [
      undefined,
      null,
      '',
      42,
      {},
      'data:image/png;base64,',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:text/html;base64,PGI+',
      'data:image/png;charset=utf-8,abc',
      'https://exemplo.test/icone.png',
      'javascript:alert(1)',
    ]) {
      expect(iconSource(value), String(value)).toBeNull();
    }
  });
});

describe('knownIconSource', () => {
  it('uses a local branded asset for known Tizen aliases only', () => {
    expect(knownIconSource('samsung.app.id3201907018807')).toBe('/tv/app-icons/netflix.png');
    expect(knownIconSource('com.samsung.tv.tvPlusDeeplinker')).toBe(
      '/tv/app-icons/samsung-tv-plus.svg',
    );
    expect(knownIconSource('samsung.app.iddesconhecido')).toBeNull();
  });

  it('has an asset for the common Roku channels, by their alias', () => {
    expect(knownIconSource('roku.app.id12')).toBe('/tv/app-icons/netflix.png');
    expect(knownIconSource('roku.app.id837')).toBe('/tv/app-icons/youtube.png');
    expect(knownIconSource('roku.app.id999999')).toBeNull();
  });

  it('gives no asset to a package that only resembles a stable alias', () => {
    for (const name of [
      'exemplo.roku.app.id12',
      'roku.app.id12.exemplo',
      'ROKU.APP.ID12',
      'br.uniover.launcher.exemplo',
    ]) {
      expect(knownIconSource(name), name).toBeNull();
    }
  });

  it("uses the app's own icon for the UniOver launcher, whose APK only has a vector icon", () => {
    expect(knownIconSource('br.uniover.launcher')).toBe('/icons/icon-192.png');
  });

  it('gives every id of a known app the same drawing, on Android TV too', () => {
    const drawn = Object.fromEntries(
      TV_KNOWN_APPS.map((app) => [app.key, [...new Set(app.packages.map(knownIconSource))]]),
    );
    expect(drawn).toEqual({
      youtube: ['/tv/app-icons/youtube.png'],
      netflix: ['/tv/app-icons/netflix.png'],
      'prime-video': ['/tv/app-icons/prime-video.png'],
      'disney-plus': ['/tv/app-icons/disney-plus.png'],
      globoplay: ['/tv/app-icons/globoplay.png'],
      max: ['/tv/app-icons/max.png'],
      spotify: ['/tv/app-icons/spotify.png'],
      'paramount-plus': ['/tv/app-icons/paramount-plus.png'],
      'apple-tv': ['/tv/app-icons/apple-tv.png'],
      'youtube-kids': ['/tv/app-icons/youtube-kids.svg'],
      'pluto-tv': ['/tv/app-icons/pluto-tv.png'],
      twitch: ['/tv/app-icons/twitch.png'],
      deezer: ['/tv/app-icons/deezer.png'],
      // Sem desenho nos arquivos do app: vale o ícone da TV ou a reserva.
      'youtube-music': [null],
      crunchyroll: [null],
      plex: [null],
      kodi: [null],
      vlc: [null],
    });
  });
});

describe('showsIcon', () => {
  it('is false only for an app that would show the fallback tile', () => {
    const app = (name: string, iconDataUri: string | null = null) =>
      showsIcon({ package: name, iconDataUri });
    expect(app('com.exemplo.zebra', pngIcon(48, 48))).toBe(true);
    expect(app('com.netflix.ninja')).toBe(true);
    expect(app('com.android.tv.settings')).toBe(true);
    expect(app('org.videolan.vlc')).toBe(false);
    expect(app('com.exemplo.zebra', 'https://exemplo.test/icone.png')).toBe(false);
  });
});

describe('knownAppIcon', () => {
  const icon = (name: string, tvLabel: string | null) => knownAppIcon({ package: name, tvLabel });

  it('knows an app by its package and, failing that, by the exact name the TV gives it', () => {
    expect(icon('com.netflix.ninja', 'Qualquer')).toBe('/tv/app-icons/netflix.png');
    for (const [label, file] of [
      ['YouTube', 'youtube'],
      ['Prime Video', 'prime-video'],
      ['Amazon Prime Video', 'prime-video'],
      ['Disney+', 'disney-plus'],
      ['HBO Max', 'max'],
      ['Apple TV+', 'apple-tv'],
      ['globoplay', 'globoplay'],
    ]) {
      expect(icon('samsung.app.id9999', label), label).toBe(`/tv/app-icons/${file}.png`);
    }
  });

  it('never goes by a part of the name, and the package wins over the name', () => {
    for (const label of ['YouTube TV Guia', 'Meu Netflix', 'Maxx', '', null]) {
      expect(icon('samsung.app.id9999', label), String(label)).toBeNull();
    }
    expect(icon('com.google.android.youtube.tvmusic', 'YouTube')).toBeNull();
  });
});

describe('fallbackSymbol', () => {
  const symbol = (name: string, tvLabel: string | null = null, customLabel: string | null = null) =>
    fallbackSymbol({ package: name, tvLabel, customLabel });

  it('tells the kind of app by the words of its package and its name', () => {
    expect(symbol('org.videolan.vlc')).toBe('video');
    expect(symbol('com.exemplo.a', 'Filmes da Sala')).toBe('video');
    expect(symbol('com.google.android.youtube.tvmusic')).toBe('music');
    expect(symbol('com.exemplo.radio')).toBe('music');
    expect(symbol('com.exemplo.a', 'Jogos')).toBe('game');
    expect(symbol('com.exemplo.browser')).toBe('browser');
    expect(symbol('samsung.app.id1', 'Internet')).toBe('browser');
    expect(symbol('com.exemplo.a', 'HDMI 2')).toBe('input');
    expect(symbol('samsung.app.id1', null, 'Música')).toBe('music');
  });

  it('is the generic one when nothing tells, and a word inside another does not count', () => {
    expect(symbol('com.exemplo.zebra', 'Zebra')).toBe('app');
    expect(symbol('com.awesome.a', 'Awesome')).toBe('app');
    expect(symbol('com.android.tv.exemplo')).toBe('app');
  });
});

describe('fallbackHue', () => {
  it('is stable for a package and always one of the available colors', () => {
    expect(fallbackHue('com.spotify.tv.android')).toBe(fallbackHue('com.spotify.tv.android'));
    for (const name of ['', 'a', 'com.android.vending', 'com.google.android.youtube.tv']) {
      const hue = fallbackHue(name);
      expect(Number.isInteger(hue) && hue >= 0 && hue < FALLBACK_HUES, name).toBe(true);
    }
  });

  it('spreads different packages over several colors', () => {
    const hues = new Set(
      Array.from({ length: 40 }, (_, index) => fallbackHue(`exemplo.pacote.app${index}`)),
    );
    expect(hues.size).toBeGreaterThanOrEqual(4);
  });
});

describe('fallbackGlyph', () => {
  const base = { customLabel: null, tvLabel: null, position: 3 };

  it('is the capital initial of the owner name, then of the name the agent publishes', () => {
    expect(fallbackGlyph({ ...base, customLabel: 'sala' })).toBe('S');
    expect(fallbackGlyph({ ...base, tvLabel: 'Spotify' })).toBe('S');
    expect(fallbackGlyph({ ...base, customLabel: 'Jogos', tvLabel: 'Spotify' })).toBe('J');
    expect(fallbackGlyph({ ...base, customLabel: '   ', tvLabel: 'YouTube' })).toBe('Y');
  });

  it('keeps accents and numbers, and skips leading symbols and emoji', () => {
    expect(fallbackGlyph({ ...base, customLabel: 'épico' })).toBe('É');
    expect(fallbackGlyph({ ...base, tvLabel: '4K Plus' })).toBe('4');
    expect(fallbackGlyph({ ...base, customLabel: '📺 Sala' })).toBe('S');
    expect(fallbackGlyph({ ...base, customLabel: '- Cinema' })).toBe('C');
  });

  it('is the position number, never a meaningless letter, when there is no name or no letter in it', () => {
    expect(fallbackGlyph(base)).toBe('3');
    expect(fallbackGlyph({ ...base, customLabel: '  ', tvLabel: '' })).toBe('3');
    expect(fallbackGlyph({ ...base, customLabel: '★★★' })).toBe('3');
    expect(fallbackGlyph({ ...base, position: 12 })).toBe('12');
  });
});

describe('the same values on the TV', () => {
  // O launcher da TV confere estes mesmos números no teste dele (`FallbackIconTest`).
  it('gives each package the same fallback color index on both sides', () => {
    expect(fallbackHue('com.netflix.ninja')).toBe(4);
    expect(fallbackHue('com.exemplo.som')).toBe(3);
    expect(fallbackHue('br.com.globo.globoplay')).toBe(0);
  });

  it('knows which system apps get our own glyph', () => {
    expect(systemAppGlyph('com.android.tv.settings')).toBe('settings');
    expect(systemAppGlyph('com.tcl.settings')).toBe('settings');
    expect(systemAppGlyph('com.vendor.tvsettings')).toBe('settings');
    expect(systemAppGlyph('com.exemplo.settingsapp')).toBeNull();
    expect(systemAppGlyph('com.netflix.ninja')).toBeNull();
  });
});
