import { knownApp, plainName } from '../data/tv-suggestions';
import type { TvShortcut } from '../data/tv-types';
import type { TvIconName } from '../../../shared/ui/tv-icon';

/** O que o azulejo precisa saber de um atalho; `iconDataUri` pode faltar em linhas guardadas antes dos ícones. */
export type AppIconSubject = Pick<TvShortcut, 'package' | 'position' | 'customLabel' | 'tvLabel'> &
  Partial<Pick<TvShortcut, 'iconDataUri'>>;

/** Quantas cores de reserva existem (as classes `hue-0` a `hue-5` do CSS do azulejo). */
export const FALLBACK_HUES = 6;

/** Só PNG e WebP em `data:` (o que a API entrega); qualquer outra coisa, inclusive endereço de rede, fica de fora. */
const PREFIXES = ['data:image/png;base64,', 'data:image/webp;base64,'] as const;

/**
 * O desenho dos apps mais comuns e todos os ids de cada um: o pacote da Android TV, o id da Samsung e o canal da Roku (o
 * mesmo número em toda TV Roku). Vale quando a TV não manda o ícone: alguns firmwares Samsung não devolvem o EDEN de ícones,
 * o Roku só os dá pela rede da TV e o celular que controla a Android TV sem computador não os recebe.
 */
const KNOWN_ICONS: Readonly<Record<string, readonly string[]>> = {
  '/tv/app-icons/youtube.png': [
    'com.google.android.youtube.tv',
    'samsung.app.id111299001912',
    'roku.app.id837',
  ],
  '/tv/app-icons/netflix.png': [
    'com.netflix.ninja',
    'samsung.app.id3201907018807',
    'roku.app.id12',
  ],
  '/tv/app-icons/prime-video.png': [
    'com.amazon.amazonvideo.livingroom',
    'samsung.app.id3201910019365',
    'roku.app.id13',
  ],
  '/tv/app-icons/disney-plus.png': [
    'com.disney.disneyplus',
    'samsung.app.id3201901017640',
    'roku.app.id291097',
  ],
  '/tv/app-icons/globoplay.png': ['com.globo.globotv', 'samsung.app.id3201908019022'],
  '/tv/app-icons/max.png': [
    'com.wbd.stream',
    'samsung.app.id3202301029760',
    'samsung.app.id3201601007230',
    'roku.app.id61322',
  ],
  '/tv/app-icons/spotify.png': [
    'com.spotify.tv.android',
    'samsung.app.id3201606009684',
    'roku.app.id22297',
  ],
  '/tv/app-icons/apple-tv.png': [
    'com.apple.atve.androidtv.appletv',
    'samsung.app.id3201807016597',
    'roku.app.id551012',
  ],
  '/tv/app-icons/pluto-tv.png': [
    'tv.pluto.android',
    'samsung.app.id3201808016802',
    'roku.app.id74519',
  ],
  '/tv/app-icons/paramount-plus.png': [
    'com.cbs.ott',
    'samsung.app.id3201710014981',
    'roku.app.id31440',
  ],
  '/tv/app-icons/twitch.png': [
    'tv.twitch.android.app',
    'samsung.app.id3202203026841',
    'roku.app.id50539',
  ],
  '/tv/app-icons/deezer.png': ['deezer.android.tv', 'samsung.app.id3201608010191'],
  '/tv/app-icons/youtube-kids.svg': [
    'com.google.android.youtube.tvkids',
    'samsung.app.id3201611010983',
  ],
  '/tv/app-icons/apple-music.svg': ['samsung.app.id3201908019041'],
  '/tv/app-icons/internet.svg': ['samsung.app.id3202010022079'],
  '/tv/app-icons/samsung-tv-plus.svg': ['com.samsung.tv.tvPlusDeeplinker'],
  // O lançador do próprio UniOver na TV: o ícone dele é só vetor (adaptativo, sem PNG de reserva), e a marca é nossa.
  '/icons/icon-192.png': ['br.uniover.launcher'],
};

const ICON_BY_PACKAGE: ReadonlyMap<string, string> = new Map(
  Object.entries(KNOWN_ICONS).flatMap(([icon, ids]) => ids.map((id) => [id, icon] as const)),
);

/** O ícone como texto pronto para o `<img>`, ou `null` quando não há (ou não é um PNG/WebP em `data:`). */
export function iconSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return PREFIXES.some((prefix) => value.length > prefix.length && value.startsWith(prefix))
    ? value
    : null;
}

/** Imagem local de um app conhecido (Tizen, Roku ou Android TV) quando a própria TV não mandou o ícone. */
export function knownIconSource(packageName: string): string | null {
  return ICON_BY_PACKAGE.get(packageName) ?? null;
}

/** Imagem local do app, pelo pacote ou pelo nome exato que a TV lhe dá (ver `knownApp`). */
export function knownAppIcon(
  app: Pick<AppIconSubject, 'package'> & Partial<Pick<AppIconSubject, 'tvLabel'>>,
): string | null {
  const brand = () => knownApp(app.package, app.tvLabel)?.packages[0];
  return knownIconSource(app.package) ?? knownIconSource(brand() ?? '');
}

/**
 * Os desenhos do azulejo de reserva, um por tipo de app: traços nossos numa grade de 24, sem arte de fabricante nenhum.
 */
export const APP_SYMBOLS = {
  video: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM10 9v6l5-3Z',
  music: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0a3 3 0 0 1 6 0ZM20 16a3 3 0 1 1-6 0a3 3 0 0 1 6 0Z',
  game: 'M7 7h10a5 5 0 0 1 5 5v2a3 3 0 0 1-5.6 1.5L16 15H8l-.4.5A3 3 0 0 1 2 14v-2a5 5 0 0 1 5-5ZM7.5 9.5v3M6 11h3M15.5 11h.01M18 11h.01',
  browser:
    'M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0ZM3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z',
  input: 'M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5M3 12h11M10.5 8l4 4-4 4',
  app: 'M5 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM15 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM5 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM15 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z',
} as const;
export type AppSymbol = keyof typeof APP_SYMBOLS;

/** As palavras que dizem o tipo, inteiras e na ordem em que valem ("tv" não diz nada: está no pacote de quase todos). */
const SYMBOL_WORDS: readonly (readonly [AppSymbol, RegExp])[] = [
  ['input', /^(hdmi\d?|inputs?|entradas?|antena|tuner|passthrough)$/],
  ['browser', /^(browser|navegador|internet|web|chrome|firefox|opera)$/],
  ['game', /^(games?|gaming|jogos?|arcade|steamlink|geforcenow)$/],
  [
    'music',
    /^(music|musicas?|tvmusic|radios?|audio|som|sound|songs?|podcasts?|karaoke|spotify|deezer|tidal)$/,
  ],
  ['video', /^(videos?|movies?|filmes?|cinema|series|streaming|player|media)$/],
];

/** O desenho de um app sem ícone, pelas palavras do pacote e dos nomes dele. Uma marca conhecida sem outra pista é de vídeo. */
export function fallbackSymbol(
  app: Pick<AppIconSubject, 'package' | 'tvLabel' | 'customLabel'>,
): AppSymbol {
  const words = [app.package, app.tvLabel, app.customLabel].flatMap((text) =>
    (text ?? '').split(/[\s._-]+/).map(plainName),
  );
  const found = SYMBOL_WORDS.find(([, pattern]) => words.some((word) => pattern.test(word)));
  return found?.[0] ?? (knownApp(app.package, app.tvLabel) ? 'video' : 'app');
}

/**
 * Apps do sistema da TV que aparecem com o desenho do UniOver (o mesmo círculo do TV Livre na TV), nunca com a arte do
 * fabricante. O launcher da TV lê esta mesma tabela no teste dele: os dois lados nunca divergem.
 */
export const SYSTEM_APP_GLYPHS: Readonly<Record<string, TvIconName>> = {
  'com.android.tv.settings': 'settings',
  'com.android.settings': 'settings',
};

/** Fim de nome de pacote que é a tela de configurações de algum fabricante (`com.tcl.settings`, `...tvsettings`). */
const SETTINGS_SUFFIXES = ['.settings', '.tvsettings'] as const;

/** O desenho do UniOver para um app do sistema da TV, ou `null` para um app comum. */
export function systemAppGlyph(packageName: string): TvIconName | null {
  const known = SYSTEM_APP_GLYPHS[packageName];
  if (known) return known;
  return SETTINGS_SUFFIXES.some((suffix) => packageName.endsWith(suffix)) ? 'settings' : null;
}

/** O azulejo deste app mostra um ícone (o da TV, o desenho do app conhecido ou o do sistema), e não a reserva. */
export function showsIcon(
  app: Pick<AppIconSubject, 'package' | 'iconDataUri'> & Partial<Pick<AppIconSubject, 'tvLabel'>>,
): boolean {
  return (
    systemAppGlyph(app.package) !== null ||
    iconSource(app.iconDataUri) !== null ||
    knownAppIcon(app) !== null
  );
}

/** Índice estável (0 a 5) da cor de reserva de um pacote: o mesmo app tem sempre a mesma cor. */
export function fallbackHue(packageName: string): number {
  let hash = 2166136261;
  for (let index = 0; index < packageName.length; index++) {
    hash = Math.imul(hash ^ packageName.charCodeAt(index), 16777619) >>> 0;
  }
  return hash % FALLBACK_HUES;
}

/**
 * O que o azulejo de reserva escreve: a inicial do nome que o dono ou a TV deram ao app. Sem nome (o "Atalho n"
 * padrão), ou se o nome não tem letra nem número, vale o número da posição: nunca uma letra sem sentido.
 */
export function fallbackGlyph(
  shortcut: Pick<TvShortcut, 'customLabel' | 'tvLabel' | 'position'>,
): string {
  const name = shortcut.customLabel?.trim() || shortcut.tvLabel?.trim();
  const first = name ? /[\p{L}\p{N}]/u.exec(name)?.[0] : undefined;
  return first ? first.toLocaleUpperCase('pt-BR') : String(shortcut.position);
}
