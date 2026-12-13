import { InjectionToken } from '@angular/core';
import { BRAND_MARK } from './brand-mark';

/**
 * Como o ícone do UniOver mostra o estado do agente, igual ao ícone da bandeja do PC (`apps/agent/tools/
 * build_tray_icons.mjs`): verde conectado, vermelho sem conexão e, atualizando, um recorte circular no canto inferior
 * esquerdo com duas setas que giram. `unknown` só existe aqui (a Início ainda não sabe): o selo fica cinza.
 */
export type BrandState = 'connected' | 'error' | 'updating' | 'unknown';

/** As cores do selo por estado; as duas primeiras são as mesmas dos `.ico` da bandeja. */
export const BRAND_STATE_COLORS: Readonly<Record<BrandState, string>> = {
  connected: '#1F8A4C',
  error: '#B71C1C',
  updating: '#1F8A4C',
  unknown: '#6B7280',
};

/** O recorte e as setas na grade de 512 (o desenho da bandeja em 64, vezes 8). */
export const BRAND_CUTOUT = {
  x: 136,
  y: 376,
  radius: 100,
  arrowRadius: 52,
  arrowStroke: 24,
  /** Quantos graus cada seta cobre; as duas, defasadas em 180, quase fecham o círculo. */
  arrowSweep: 140,
  arrowHead: 44,
} as const;

/** Tempos do ícone (ms): o recorte abrindo e fechando, uma volta das setas e o giro da engrenagem ao toque. */
export interface BrandStateMotion {
  readonly fadeMs: number;
  readonly spinMs: number;
  readonly turnMs: number;
}

export const BRAND_STATE_MOTION = new InjectionToken<BrandStateMotion>('BRAND_STATE_MOTION', {
  providedIn: 'root',
  factory: () => ({ fadeMs: 320, spinMs: 960, turnMs: 480 }),
});

/** O tamanho do ícone do UniOver e o da engrenagem no topo da Início: o mesmo, para ficarem alinhados ao título. */
export const BRAND_HEADER_ICON_SIZE = '24px';

/** Da cor do ponto antigo da Início ao estado do ícone. */
export function brandStateOfTone(
  tone: 'ok' | 'warn' | 'connecting' | null | undefined,
): BrandState {
  if (tone === 'ok') return 'connected';
  if (tone === 'warn') return 'error';
  return 'unknown';
}

const f = (n: number): string => n.toFixed(1);

/** As duas setas (arco e ponta) ao redor do centro do recorte, no sentido horário. */
export function updateArrowPaths(): readonly string[] {
  const { x, y, arrowRadius: r, arrowSweep, arrowHead } = BRAND_CUTOUT;
  const at = (angle: number, radius: number): [number, number] => {
    const rad = (angle * Math.PI) / 180;
    return [x + radius * Math.cos(rad), y + radius * Math.sin(rad)];
  };
  return [0, 180].flatMap((start) => {
    const [x0, y0] = at(start, r);
    const [x1, y1] = at(start + arrowSweep, r);
    const tip = at(start + arrowSweep + 28, r);
    const [bx0, by0] = at(start + arrowSweep - 2, r - arrowHead * 0.62);
    const [bx1, by1] = at(start + arrowSweep - 2, r + arrowHead * 0.62);
    return [
      `M${f(x0)} ${f(y0)}A${r} ${r} 0 0 1 ${f(x1)} ${f(y1)}`,
      `M${f(tip[0])} ${f(tip[1])}L${f(bx0)} ${f(by0)}L${f(bx1)} ${f(by1)}Z`,
    ];
  });
}

export const BRAND_MARK_PATHS = [BRAND_MARK.leftWave, BRAND_MARK.rightWave] as const;
