import { InjectionToken } from '@angular/core';
import { BRAND_MARK } from './brand-mark';

/**
 * Como o ícone do UniOver mostra o estado do agente, no mesmo estilo do ícone da bandeja do PC (`apps/agent/tools/
 * build_tray_icons.mjs`), com geometria própria e separada de propósito (o recorte da bandeja é maior): verde
 * conectado, vermelho sem conexão e, atualizando, um recorte circular no canto inferior direito, aberto até a borda,
 * com duas setas que giram; reconectando, o mesmo desenho em vermelho. `unknown` só existe aqui (a Início ainda não sabe): o selo fica cinza.
 */
export type BrandState = 'connected' | 'error' | 'updating' | 'reconnecting' | 'unknown';

/** As cores do selo por estado; as duas primeiras são as mesmas dos `.ico` da bandeja. */
export const BRAND_STATE_COLORS: Readonly<Record<BrandState, string>> = {
  connected: '#1F8A4C',
  error: '#B71C1C',
  updating: '#1F8A4C',
  reconnecting: '#B71C1C',
  unknown: '#6B7280',
};

/**
 * O recorte e as setas na grade de 512, um desenho separado do da bandeja (`build_tray_icons.mjs`, que tem recorte
 * maior): o centro do
 * recorte fica perto do canto inferior direito e o raio passa da borda, então ele corta o canto e vai até o fim do
 * ícone. As duas setas são iguais, uma girada 180 graus da outra.
 */
export const BRAND_CUTOUT = {
  x: 400,
  y: 400,
  radius: 136,
  arrowRadius: 72,
  arrowStroke: 25.6,
  /** Quantos graus cada seta cobre. */
  arrowSweep: 130,
  /** A ponta é um triângulo: comprimento na tangente e meia-largura na base. */
  arrowHeadLength: 36.8,
  arrowHeadHalf: 27.2,
  arrowHeadStroke: 7.2,
} as const;

/** Tempos do ícone (ms): o recorte abrindo e fechando, uma volta inteira das setas e o giro da engrenagem ao toque. */
export interface BrandStateMotion {
  readonly fadeMs: number;
  readonly spinMs: number;
  readonly turnMs: number;
  /** O fundo redondo e suave atrás da engrenagem ao toque: quanto leva para aparecer e para sumir. */
  readonly glowInMs: number;
  readonly glowOutMs: number;
}

export const BRAND_STATE_MOTION = new InjectionToken<BrandStateMotion>('BRAND_STATE_MOTION', {
  providedIn: 'root',
  factory: () => ({ fadeMs: 320, spinMs: 2200, turnMs: 480, glowInMs: 140, glowOutMs: 900 }),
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

const f = (n: number): string => n.toFixed(2);

/** Uma seta: o arco (só traço) e a ponta (cheia, com traço fino que arredonda os cantos). */
export interface BrandArrow {
  readonly arc: string;
  readonly head: string;
}

/** As duas setas ao redor do centro do recorte, no sentido horário. */
export function updateArrowPaths(): readonly BrandArrow[] {
  const { x, y, arrowRadius: r, arrowSweep, arrowHeadLength, arrowHeadHalf } = BRAND_CUTOUT;
  const at = (angle: number): [number, number] => {
    const rad = (angle * Math.PI) / 180;
    return [x + r * Math.cos(rad), y + r * Math.sin(rad)];
  };
  return [0, 180].map((start) => {
    const end = start + arrowSweep;
    const rad = (end * Math.PI) / 180;
    const [x0, y0] = at(start);
    const [x1, y1] = at(end);
    const tip = [x1 - Math.sin(rad) * arrowHeadLength, y1 + Math.cos(rad) * arrowHeadLength];
    const side = (k: number): [number, number] => [
      x1 + Math.cos(rad) * k * arrowHeadHalf,
      y1 + Math.sin(rad) * k * arrowHeadHalf,
    ];
    const [bx0, by0] = side(-1);
    const [bx1, by1] = side(1);
    return {
      arc: `M${f(x0)} ${f(y0)}A${r} ${r} 0 0 1 ${f(x1)} ${f(y1)}`,
      head: `M${f(tip[0])} ${f(tip[1])}L${f(bx0)} ${f(by0)}L${f(bx1)} ${f(by1)}Z`,
    };
  });
}

/**
 * Quanto a engrenagem gira (graus): ao passar o ponteiro e ao toque. Sempre um múltiplo de um dente (a engrenagem do
 * controle tem 8), então o fim de cada giro é o mesmo desenho do repouso e a volta ao repouso não se vê.
 */
export const BRAND_GEAR_TURN = { hoverDeg: 45, tapDeg: 90 } as const;

export const BRAND_MARK_PATHS = [BRAND_MARK.leftWave, BRAND_MARK.rightWave] as const;
