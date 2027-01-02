/**
 * Por que as sessões acabaram, como `GET /api/v1/identity/session-ends` conta. Tipo local: a rota ainda não está no contrato
 * gerado. Só há contagens por dia e tipo de aparelho; nenhuma conta, IP ou token.
 */
export interface SessionEnds {
  readonly retentionDays: number;
  readonly windows: readonly SessionEndsPeriod[];
}

export interface SessionEndsPeriod {
  readonly days: number;
  /** A soma do ranking, sem o que fica à parte. */
  readonly total: number;
  readonly reasons: readonly SessionEndRank[];
  /** Pedidos sem sessão: inclui quem nunca entrou. */
  readonly noCookie: number;
  readonly signOuts: number;
  /** Sessões que já tinham sido contadas com o motivo que as encerrou. */
  readonly repeated: number;
}

export interface SessionEndRank {
  readonly reason: string;
  readonly count: number;
  /** O tipo de aparelho em que o motivo mais aconteceu. */
  readonly top: SessionEndDevice;
}

export interface SessionEndDevice {
  readonly browser: string;
  readonly platform: string;
  readonly installed: string;
  readonly count: number;
}

type Raw = Record<string, unknown>;

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
const text = (value: unknown): string => (typeof value === 'string' ? value : 'unknown');

function readRank(value: unknown): SessionEndRank[] {
  const rank = value as Raw | null;
  const top = rank?.['top'] as Raw | null | undefined;
  if (!rank || typeof rank['reason'] !== 'string' || !top) return [];
  return [
    {
      reason: rank['reason'],
      count: count(rank['count']),
      top: {
        browser: text(top['browser']),
        platform: text(top['platform']),
        installed: text(top['installed']),
        count: count(top['count']),
      },
    },
  ];
}

export function readSessionEnds(dto: unknown): SessionEnds {
  const windows = (dto as Raw | null)?.['windows'];
  if (!Array.isArray(windows) || windows.length === 0) {
    throw new Error('Motivos das sessões em formato inesperado.');
  }
  return {
    retentionDays: count((dto as Raw)['retentionDays']),
    windows: windows.map((item: Raw) => ({
      days: count(item['days']),
      total: count(item['total']),
      reasons: Array.isArray(item['reasons']) ? item['reasons'].flatMap(readRank) : [],
      noCookie: count(item['noCookie']),
      signOuts: count(item['signOuts']),
      repeated: count(item['repeated']),
    })),
  };
}

/** O motivo em palavras; a lista inteira, com o que cada um quer dizer, está no README do módulo Identity. */
export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'session-revoked':
      return $localize`:@@settings.system.session-ends.reason.session-revoked:Sessão encerrada em outro aparelho`;
    case 'guest-revoked':
      return $localize`:@@settings.system.session-ends.reason.guest-revoked:Acesso da pessoa removido`;
    case 'guest-paused':
      return $localize`:@@settings.system.session-ends.reason.guest-paused:Acesso da pessoa pausado`;
    case 'password-changed':
      return $localize`:@@settings.system.session-ends.reason.password-changed:Senha trocada`;
    case 'password-reset':
      return $localize`:@@settings.system.session-ends.reason.password-reset:Senha recuperada`;
    case 'account-unavailable':
      return $localize`:@@settings.system.session-ends.reason.account-unavailable:Conta desativada`;
    case 'expired':
      return $localize`:@@settings.system.session-ends.reason.expired:Muito tempo sem uso`;
    case 'absolute-limit':
      return $localize`:@@settings.system.session-ends.reason.absolute-limit:Tempo máximo da sessão`;
    case 'no-proof':
      return $localize`:@@settings.system.session-ends.reason.no-proof:O aparelho não provou que era ele`;
    case 'no-key':
      return $localize`:@@settings.system.session-ends.reason.no-key:Sessão sem a chave do aparelho`;
    case 'window':
      return $localize`:@@settings.system.session-ends.reason.window:Renovação perdida há dias demais`;
    case 'successor-used':
      return $localize`:@@settings.system.session-ends.reason.successor-used:A renovação seguinte já tinha sido usada`;
    case 'chained':
      return $localize`:@@settings.system.session-ends.reason.chained:Renovações perdidas em sequência`;
    case 'bad-signature':
      return $localize`:@@settings.system.session-ends.reason.bad-signature:A prova do aparelho não confere`;
    case 'challenge-invalid':
      return $localize`:@@settings.system.session-ends.reason.challenge-invalid:A prova era de outro pedido`;
    case 'challenge-replayed':
      return $localize`:@@settings.system.session-ends.reason.challenge-replayed:A prova já tinha sido usada`;
    case 'unknown-token':
      return $localize`:@@settings.system.session-ends.reason.unknown-token:Sessão que o servidor não conhece`;
    default:
      return $localize`:@@settings.system.session-ends.reason.other:Outro motivo (${reason}:reason:)`;
  }
}

const PLATFORMS: Readonly<Record<string, string>> = {
  iphone: 'iPhone',
  ipad: 'iPad',
  android: 'Android',
  pc: $localize`:@@settings.system.session-ends.platform.pc:Computador`,
};

const BROWSERS: Readonly<Record<string, string>> = {
  safari: 'Safari',
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
  opera: 'Opera',
  samsung: 'Samsung Internet',
  other: $localize`:@@settings.system.session-ends.browser.other:outro navegador`,
};

/** "iPhone · Safari · app instalado", sem as partes que o app não informou. */
export function deviceLabel(device: SessionEndDevice): string {
  const installed =
    device.installed === 'yes'
      ? $localize`:@@settings.system.session-ends.installed:app instalado`
      : device.installed === 'no'
        ? $localize`:@@settings.system.session-ends.in-browser:no navegador`
        : undefined;
  const parts = [PLATFORMS[device.platform], BROWSERS[device.browser], installed].filter(Boolean);
  return parts.length > 0
    ? parts.join(' · ')
    : $localize`:@@settings.system.session-ends.device-unknown:Aparelho não identificado`;
}
