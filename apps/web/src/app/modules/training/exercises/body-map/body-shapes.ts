/**
 * Retângulos do desenho do corpo (as áreas de toque) e o texto de caminho SVG (`d`) deles. O desenho inteiro vem de
 * dados: o modelo só repete `<path [attr.d]>`, sem atributo solto, sem `style` e sem imagem.
 */

/** Um retângulo `[esquerda, topo, direita, base]` no espaço do desenho. */
export type Rect = readonly [left: number, top: number, right: number, bottom: number];

const num = (value: number): string => String(Math.round(value * 10) / 10);

/** O retângulo como caminho (a área de toque de uma zona). */
export function rectPath([left, top, right, bottom]: Rect): string {
  return `M${num(left)} ${num(top)}H${num(right)}V${num(bottom)}H${num(left)}Z`;
}

/** O mesmo retângulo do outro lado do corpo (espelho em torno do eixo vertical do desenho). */
export function mirrorRect([left, top, right, bottom]: Rect, width: number): Rect {
  return [width - right, top, width - left, bottom];
}

/** Dois retângulos se invadem (encostar na borda não conta). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}
