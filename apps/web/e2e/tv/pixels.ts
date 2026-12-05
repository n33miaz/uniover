import { readFileSync, rmSync } from 'node:fs';
import { Page, TestInfo } from '@playwright/test';
import { screenshot } from '../fixtures';

/**
 * Um print da janela inteira, lido de volta como imagem. O print do elemento sozinho dispararia, no WebKit, o aviso de CSP
 * da folha que a ferramenta injeta; o `screenshot` do projeto sabe silenciá-lo, e as medidas saem do print da janela.
 */
export interface Shot {
  readonly png: Buffer;
  readonly ratio: number;
}

export async function shoot(page: Page, info: TestInfo): Promise<Shot> {
  const path = info.outputPath(`pixels-${String(Date.now())}.png`);
  await screenshot(page, path);
  const png = readFileSync(path);
  rmSync(path, { force: true });
  return { png, ratio: await page.evaluate(() => window.devicePixelRatio) };
}

/** As cores (RGBA) de pontos do print, dados em px de CSS da janela. */
export async function sampleColors(
  page: Page,
  shot: Shot,
  points: readonly (readonly [number, number])[],
): Promise<number[][]> {
  return page.evaluate(
    async ({ base64, ratio, spots }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return spots.map(([x, y]) =>
        Array.from(context.getImageData(Math.floor(x * ratio), Math.floor(y * ratio), 1, 1).data),
      );
    },
    { base64: shot.png.toString('base64'), ratio: shot.ratio, spots: points },
  );
}
