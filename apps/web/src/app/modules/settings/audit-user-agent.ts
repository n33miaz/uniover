/** O nome do navegador e do aparelho a partir do `User-Agent`; `null` quando não há nada registrado. */
export function summarizeUserAgent(userAgent: string | null): string | null {
  const ua = userAgent?.trim();
  if (!ua) return null;

  const browser = browserOf(ua);
  const device = deviceOf(ua);
  if (browser && device) {
    return $localize`:@@settings.audit.device.browser-on:${browser}:browser: no ${device}:device:`;
  }
  if (browser ?? device) return browser ?? device;

  // Programas que não são navegador (o agente do computador, por exemplo) anunciam só "Nome/versão".
  const product = /^([A-Za-z][A-Za-z0-9._-]{1,29})\//.exec(ua)?.[1];
  return product && product !== 'Mozilla'
    ? product
    : $localize`:@@settings.audit.device.unknown:Aparelho não identificado`;
}

function browserOf(ua: string): string | null {
  if (/\b(Edg|EdgA|EdgiOS)\//.test(ua)) return 'Edge';
  if (/\b(OPR|OPiOS)\//.test(ua) || /\bOpera\b/.test(ua)) return 'Opera';
  if (/\b(Firefox|FxiOS)\//.test(ua)) return 'Firefox';
  if (/\bSamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/\b(CriOS|Chrome|Chromium)\//.test(ua)) return 'Chrome';
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return 'Safari';
  return null;
}

function deviceOf(ua: string): string | null {
  if (/\biPhone\b/.test(ua)) return 'iPhone';
  if (/\biPad\b/.test(ua)) return 'iPad';
  if (/\bAndroid\b/.test(ua)) return 'Android';
  if (/\bCrOS\b/.test(ua)) return 'Chromebook';
  if (/\bWindows\b/.test(ua)) return 'Windows';
  if (/\bMacintosh\b/.test(ua)) return 'Mac';
  if (/\b(Linux|X11)\b/.test(ua)) return 'Linux';
  return null;
}
