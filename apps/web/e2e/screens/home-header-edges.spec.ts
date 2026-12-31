import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { Page } from '@playwright/test';
import { OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { mockHomeDevices } from '../home/home-devices';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block', deviceScaleFactor: 4 });

/** Distância aprovada (px) da borda da barra do alto até a tinta da engrenagem e do ícone do UniOver. */
const EDGE = 18;

/** Bytes crus de um PNG de 8 bits (RGB ou RGBA), o formato das capturas do navegador. */
function decode(png: Buffer): { width: number; height: number; bpp: number; data: Buffer } {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const bpp = png[25] === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT')
      parts.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * bpp;
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? data[y * stride + x - bpp] : 0;
      const b = y ? data[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? data[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      data[y * stride + x] = value + [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  return { width, height, bpp, data };
}

/** Da borda de cada lado até o primeiro pixel diferente do fundo, em px de CSS. */
async function inkEdges(page: Page, path: string): Promise<{ left: number; right: number }> {
  const box = (await page.locator('.home-topbar').boundingBox())!;
  await screenshot(page, path);
  const { width, bpp, data } = decode(readFileSync(path));
  const scale = width / page.viewportSize()!.width;
  const [start, end] = [box.x * scale, (box.x + box.width) * scale - 1].map(Math.round);
  const [top, bottom] = [box.y * scale, (box.y + box.height) * scale].map(Math.round);
  const middle = (start + end) >> 1;
  const ink = (x: number) => {
    for (let y = top; y < bottom; y++) {
      const at = (y * width + x) * bpp;
      const back = (top * width + middle) * bpp;
      if ([0, 1, 2].some((i) => Math.abs(data[at + i] - data[back + i]) > 48)) return true;
    }
    return false;
  };
  let left = 0;
  while (start + left < middle && !ink(start + left)) left++;
  let right = 0;
  while (end - right > middle && !ink(end - right)) right++;
  return { left: left / scale, right: right / scale };
}

for (const width of [390, 1366]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`a engrenagem e o ícone do UniOver ficam à mesma distância das bordas (${width}, ${scheme})`, async ({
      context,
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const identity = await mockIdentityApi(context);
      await mockHomeDevices(context, identity, await mockTvApi(context, identity));
      await installFakeEventSource(page);
      await page.goto('/entrar');
      await page.getByLabel('E-mail').fill(OWNER.email);
      await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(page.locator('.agent-status')).toHaveAttribute('data-state', 'connected');
      await page.mouse.move(width / 2, 700);
      const { left, right } = await inkEdges(
        page,
        `test-results/home-edges-${info.project.name}-${width}-${scheme}.png`,
      );
      expect(Math.abs(left - right)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(left - EDGE)).toBeLessThanOrEqual(0.5);
    });
  }
}
