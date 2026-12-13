/**
 * A geometria da marca oficial do UniOver, na grade de 512 do favicon: um ponto e uma onda por lado. É o mesmo desenho
 * da tela de entrar, do favicon e dos SVGs de `design/icons` (que `scripts/build-icons.mjs` transforma nos PNGs do app
 * e no ícone do instalador): um só lugar para os números, conferido por `brand-mark.spec.ts` em todos esses arquivos.
 */
export const BRAND_MARK = {
  /** Canto do selo arredondado (favicon e tela de entrar); os ícones de app vão até as bordas, a máscara é do sistema. */
  corner: 112,
  /** Raio do ponto central. */
  dot: 70,
  /** Espessura das ondas. */
  stroke: 48,
  /** Onda da direita, do alto para baixo. */
  rightWave: 'M362.1 149.9A150 150 0 0 1 362.1 362.1',
  /** Onda da esquerda, do alto para baixo. */
  leftWave: 'M149.9 149.9A150 150 0 0 0 149.9 362.1',
} as const;
