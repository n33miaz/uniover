import { readNativeShell } from '../native/native-shell';

/**
 * Detecção do aparelho e do navegador para a dica de "adicionar à tela de início". Funções puras: recebem o que o
 * navegador informa (`userAgent`, `maxTouchPoints`, `navigator.standalone`, `matchMedia`) e devolvem uma resposta;
 * quem lê o `window` de verdade é `readInstallEnv`. Assim a tabela de agentes de usuário se testa sem navegador.
 *
 * O que é fato e o que é convenção (nada aqui foi conferido num iPhone real):
 * - iOS e iPadOS 16.4 ou mais novos instalam pelo menu Compartilhar do Safari e também do Chrome, do Edge, do
 *   Firefox e do Orion; o iOS não dispara `beforeinstallprompt`. Fontes: MDN, "Making PWAs installable"
 *   (developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) e WebKit,
 *   "WebKit Features in Safari 16.4" (webkit.org/blog/13966).
 * - `navigator.standalone` é um booleano só de leitura do iOS que diz se a página abriu a partir da tela de início.
 *   Fonte: Apple, "Configuring Web Applications" (developer.apple.com/library/archive/documentation/
 *   AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications). A media query
 *   `(display-mode: standalone)` é o equivalente do padrão (MDN, mesma página acima). O WebKit tem um bug aberto em
 *   que um PWA de tela inicial informa `fullscreen` em vez de `standalone` (bugs.webkit.org/show_bug.cgi?id=264218),
 *   então no iOS também aceitamos `fullscreen` como sinal de instalação.
 * - Fichas dos navegadores de terceiros no iPhone: `CriOS/` (Chromium, docs/ios/user_agent.md), `FxiOS/` (MDN,
 *   "Firefox user agent string") e `EdgiOS/` (Microsoft Learn, "Detecting Microsoft Edge from your website").
 * - Navegador embutido em outro app (Instagram, Facebook...): o `WKWebView` com o agente padrão não manda o
 *   token `Safari/`, e é por essa falta que a maioria é reconhecida. Os tokens de cada app abaixo vêm do projeto
 *   de código aberto `inapp-spy` (MIT, github.com/shalanah/inapp-spy), não de documentação dos fabricantes, e
 *   também não foram conferidos num aparelho. Ficaram de fora os que não tinham certeza: TikTok, Threads e o
 *   WhatsApp (o visualizador do WhatsApp usa o Safari embutido e o agente é idêntico ao do Safari: não há como
 *   detectar, por isso a folha de instrução cobre o caso com um texto).
 * - iPadOS 13 em diante se apresenta como Mac ("sites para computador"); o que o separa de um Mac de verdade é
 *   a tela de toque (`maxTouchPoints > 1`). É convenção amplamente usada, sem documento da Apple que a descreva.
 */

/** O que o navegador informa; todos os campos podem faltar (teste, servidor, navegador antigo). */
export interface InstallEnvInput {
  readonly userAgent: string;
  readonly platform?: string;
  /** `navigator.userAgentData.platform`: only Chromium has it. */
  readonly uaPlatform?: string;
  readonly maxTouchPoints?: number;
  /** `navigator.standalone`: só o iOS o tem. */
  readonly standalone?: boolean;
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
}

/** What `confirmedDevice` answers: `unknown` is every device that its own browser does not tell for certain. */
export type ConfirmedDevice = 'android' | 'apple' | 'computer' | 'unknown';

export type IosBrowser = 'safari' | 'chrome-ios' | 'firefox-ios' | 'edge-ios' | 'in-app' | 'other';

/** Apps com navegador embutido que mandam o token `Safari/` (o do Google, por exemplo) ou que valem conferir à parte. */
const IN_APP_TOKENS =
  /\b(FBAN|FBAV|FB_IAB)\b|\bInstagram\b|\bLine\/|\bTwitter\b|\bSnapchat\b|\bLinkedInApp\b|\bGSA\/|\bMicroMessenger\b|\bReddit\//i;

/** The web view of another Android app says so (`; wv)`), whatever the app is. */
export const ANDROID_WEB_VIEW = /;\s*wv\)/;

/** Televisions, the devices plugged into them and game consoles: many also say Android, Linux or Windows. */
const NOT_A_PHONE_NOR_A_COMPUTER =
  /\b(Android ?TV|Google ?TV|Smart-?TV|BRAVIA|Chromecast|CrKey|MiTV|MIBOX\w*|AFT\w+|Tizen|Web0S|WebOS|NetCast|HbbTV|PlayStation|Xbox|Nintendo|OculusBrowser)\b/i;

export function isIos(env: InstallEnvInput): boolean {
  if (/\b(iPhone|iPod|iPad)\b/.test(env.userAgent)) return true;
  // iPadOS com "site para computador": o agente diz Mac, mas só o iPad tem tela de toque.
  const claimsMac = /\bMacintosh\b/.test(env.userAgent) || env.platform === 'MacIntel';
  return claimsMac && (env.maxTouchPoints ?? 0) > 1;
}

export function isAndroid(env: InstallEnvInput): boolean {
  return /\bAndroid\b/i.test(env.userAgent);
}

/** Celular ou tablet: onde faz sentido oferecer o atalho sem o dono ter pedido. */
export function isMobileDevice(env: InstallEnvInput): boolean {
  return isIos(env) || isAndroid(env);
}

export function isWindows(env: InstallEnvInput): boolean {
  return /\bWindows NT\b/.test(env.userAgent);
}

/** One system: how the user agent names it, and what the other two sources say when they agree with it. */
interface SystemSigns {
  readonly device: Exclude<ConfirmedDevice, 'unknown'>;
  readonly named: RegExp;
  readonly platform: RegExp;
  readonly uaPlatform: RegExp;
  readonly touch: (points: number | undefined) => boolean;
}

const SYSTEMS: readonly SystemSigns[] = [
  {
    device: 'android',
    named: /\bAndroid\b/i,
    platform: /^(Linux|Android)/,
    uaPlatform: /^Android$/,
    touch: (points = 0) => points > 0,
  },
  {
    device: 'apple',
    named: /\b(iPhone|iPad|iPod)\b/,
    platform: /^(iP|Mac)/,
    uaPlatform: /^iOS$/,
    touch: (points) => points !== 0,
  },
  {
    device: 'computer',
    named: /\bWindows\b/,
    platform: /^Win/,
    uaPlatform: /^Windows$/,
    touch: () => true,
  },
  {
    // With a touch screen it is an iPad, which has no `userAgentData`: see `confirmedDevice`.
    device: 'computer',
    named: /\bMacintosh\b/,
    platform: /^Mac/,
    uaPlatform: /^macOS$/,
    touch: (points = 0) => points <= 1,
  },
  {
    device: 'computer',
    named: /\bCrOS\b/,
    platform: /^Linux/,
    uaPlatform: /^(Chrome|Chromium) ?OS$/,
    touch: () => true,
  },
  {
    // "Site para computador" on an Android phone says exactly this: only the touch screen gives it away.
    device: 'computer',
    named: /\bX11\b(?!.*\bCrOS\b)/,
    platform: /^Linux/,
    uaPlatform: /^Linux$/,
    touch: (points = 0) => points === 0,
  },
];

/**
 * The device, only when everything the browser tells agrees: the user agent names one system, and `userAgentData`,
 * `navigator.platform` and the touch screen do not deny it. Anything else is `unknown`, for whoever must not guess: a
 * television, a browser that pretends to be another system, "site para computador" on a phone.
 */
export function confirmedDevice(env: InstallEnvInput): ConfirmedDevice {
  if (NOT_A_PHONE_NOR_A_COMPUTER.test(env.userAgent)) return 'unknown';
  const named = SYSTEMS.filter((system) => system.named.test(env.userAgent));
  if (named.length !== 1) return 'unknown';
  const [system] = named;
  if (env.platform && !system.platform.test(env.platform)) return 'unknown';
  if (env.uaPlatform !== undefined && !system.uaPlatform.test(env.uaPlatform)) return 'unknown';
  if (system.touch(env.maxTouchPoints)) return system.device;
  return isIos(env) && env.uaPlatform === undefined ? 'apple' : 'unknown';
}

/** O app já abriu a partir da tela de início (ou como app instalado): não há o que oferecer. */
export function isStandalone(env: InstallEnvInput): boolean {
  if (env.standalone === true || readNativeShell(env.userAgent) !== null) return true;
  try {
    if (env.matchMedia?.('(display-mode: standalone)').matches === true) return true;
    // O WebKit reporta `fullscreen` em alguns PWAs adicionados à tela inicial (bug 264218). A exceção fica limitada ao
    // iOS para não confundir o modo de tela cheia solicitado por um site noutras plataformas com um PWA instalado.
    return isIos(env) && env.matchMedia?.('(display-mode: fullscreen)').matches === true;
  } catch {
    return false;
  }
}

/**
 * Qual navegador roda no iPhone/iPad. Só tem sentido quando `isIos` é verdadeiro; fora do iOS devolve `other`.
 * A ordem importa: os apps conhecidos primeiro (alguns mandam `Safari/` e ainda assim são embutidos), depois os
 * navegadores de terceiros, depois a falta do `Safari/` (o embutido genérico) e só então o Safari.
 */
export function iosBrowser(env: InstallEnvInput): IosBrowser {
  if (!isIos(env)) return 'other';
  const ua = env.userAgent;
  if (IN_APP_TOKENS.test(ua)) return 'in-app';
  if (/\bCriOS\//.test(ua)) return 'chrome-ios';
  if (/\bFxiOS\//.test(ua)) return 'firefox-ios';
  if (/\bEdgiOS\//.test(ua)) return 'edge-ios';
  if (!/\bSafari\//.test(ua)) return 'in-app';
  return /\bVersion\/\d/.test(ua) ? 'safari' : 'other';
}

/** The page is open inside another app (a message or social one), which often blocks downloads. */
export function isInAppBrowser(env: InstallEnvInput): boolean {
  if (readNativeShell(env.userAgent) !== null) return false;
  if (isIos(env)) return iosBrowser(env) === 'in-app';
  return IN_APP_TOKENS.test(env.userAgent) || ANDROID_WEB_VIEW.test(env.userAgent);
}

/** Lê o ambiente real. Sem `window` (servidor, teste sem DOM) devolve um ambiente vazio: nada a oferecer. */
export function readInstallEnv(win: Window | null | undefined): InstallEnvInput {
  if (!win) return { userAgent: '' };
  const nav = win.navigator as Navigator & {
    standalone?: boolean;
    userAgentData?: { readonly platform?: string };
  };
  return {
    userAgent: nav.userAgent ?? '',
    platform: nav.platform,
    uaPlatform: nav.userAgentData?.platform,
    maxTouchPoints: nav.maxTouchPoints,
    standalone: nav.standalone,
    matchMedia: typeof win.matchMedia === 'function' ? (query) => win.matchMedia(query) : undefined,
  };
}
