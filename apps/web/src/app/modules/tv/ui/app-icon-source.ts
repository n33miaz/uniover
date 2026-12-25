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
export function showsIcon(app: Pick<AppIconSubject, 'package' | 'iconDataUri'>): boolean {
  return (
    systemAppGlyph(app.package) !== null ||
    iconSource(app.iconDataUri) !== null ||
    knownIconSource(app.package) !== null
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
