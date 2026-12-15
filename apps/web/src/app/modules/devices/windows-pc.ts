/**
 * Se o navegador roda num computador com Windows (o único sistema para o qual o conector existe). Função pura: recebe
 * o que o navegador informa, para a tabela de agentes de usuário se testar sem navegador. O Windows Phone (extinto)
 * também diz "Windows NT" e fica de fora; tela de toque não exclui, porque há notebooks com ela.
 */
export function isWindowsPc(env: { readonly userAgent: string }): boolean {
  return /\bWindows NT\b/.test(env.userAgent) && !/\bWindows Phone\b/.test(env.userAgent);
}

/**
 * Se o navegador é de uma TV ou de um aparelho ligado nela (Android TV, Google TV, Fire TV, Samsung, LG). Muitos também
 * dizem "Android" ou "Linux", mas não são nem o celular que aprova nem um computador que instala.
 */
export function isTvBrowser(env: { readonly userAgent: string }): boolean {
  return /\b(Android ?TV|Google ?TV|Smart[- ]?TV|BRAVIA|Chromecast|CrKey|MiTV|MIBOX\w*|AFT\w+)\b/i.test(
    env.userAgent,
  );
}

/**
 * Se o navegador é de um celular ou tablet (Android, iPhone, iPad): a página explica que o programa vai no computador e
 * que o celular aprova depois. O iPad recente se diz Mac; o que o separa do Mac é a tela de toque.
 */
export function isPhone(env: {
  readonly userAgent: string;
  readonly maxTouchPoints?: number;
}): boolean {
  const ipadAsMac = /\bMacintosh\b/.test(env.userAgent) && (env.maxTouchPoints ?? 0) > 1;
  return (
    (ipadAsMac || /\b(Android|iPhone|iPad|iPod)\b|\bMobile\b/.test(env.userAgent)) &&
    !isWindowsPc(env) &&
    !isTvBrowser(env)
  );
}

/** Os sistemas de computador que a página `/conectar` trata, cada um com o seu título e os seus detalhes. */
export type DesktopSystem = 'windows' | 'mac' | 'linux';

/**
 * O sistema do computador em que a página abriu, ou `null` no celular e na TV. Um agente de usuário desconhecido fica no Windows,
 * o único sistema com programa hoje (a pessoa ainda troca em "Outros sistemas").
 */
export function desktopSystem(env: {
  readonly userAgent: string;
  readonly maxTouchPoints?: number;
}): DesktopSystem | null {
  if (isPhone(env) || isTvBrowser(env)) return null;
  if (isWindowsPc(env)) return 'windows';
  if (/\bMacintosh\b|\bMac OS X\b/.test(env.userAgent)) return 'mac';
  if (/\bLinux\b|\bX11\b|\bCrOS\b/.test(env.userAgent)) return 'linux';
  return 'windows';
}

/** Os navegadores cujos avisos de download a página mostra passo a passo; o resto recebe só o texto. */
export type BrowserName = 'edge' | 'chrome' | 'firefox' | 'other';

/** O navegador pelo agente de usuário. Opera e outros derivados do Chrome têm avisos próprios: ficam em `other`. */
export function browserName(env: { readonly userAgent: string }): BrowserName {
  const ua = env.userAgent;
  if (/\bEdg\//.test(ua)) return 'edge';
  if (/\bFirefox\//.test(ua)) return 'firefox';
  if (/\b(OPR|Opera|Vivaldi|YaBrowser|SamsungBrowser)\//.test(ua)) return 'other';
  return /\bChrome\//.test(ua) ? 'chrome' : 'other';
}

/** Caminho do conector que o site serve (ver `public/conectar`). */
export const CONNECTOR_URL = '/conectar/conectar-uniover.cmd';
