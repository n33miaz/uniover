import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';

// O navegador relê o manifest do app instalado ao abri-lo; se o worker entregasse o do precache, a troca de nome ou ícone
// só chegaria depois de o worker novo assumir. E um ícone velho entregue para a URL nova (`?v=`) ficaria gravado no app.
// Só o Chromium deixa as rotas do Playwright verem os pedidos que o service worker faz à rede.
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'rotas do Playwright no worker: só Chromium',
);

const publicDir = join(__dirname, '..', '..', 'public');
const tvManifest = JSON.parse(
  readFileSync(join(publicDir, 'tv', 'manifest.webmanifest'), 'utf8'),
) as {
  name: string;
  icons: { src: string; sizes: string }[];
};

test.describe('service worker: manifest e ícones vêm da rede', () => {
  test('o manifest novo do servidor passa pelo worker, com a cor do tema; sem rede vale o do precache', async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/tv/');
    await waitForServiceWorkerControl(page);

    await context.route('**/tv/manifest.webmanifest', async (route) => {
      const response = await route.fetch();
      const manifest = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        response,
        json: { ...manifest, name: 'UniOver TV Nova', background_color: '#123456' },
      });
    });
    const read = () =>
      page.evaluate(async () => {
        const response = await fetch('/tv/manifest.webmanifest');
        const body = (await response.json()) as { name: string; background_color: string };
        return { status: response.status, name: body.name, color: body.background_color };
      });

    expect(await read()).toEqual({ status: 200, name: 'UniOver TV Nova', color: '#f2f5f1' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(read).toEqual({ status: 200, name: 'UniOver TV Nova', color: '#101512' });
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(read).toEqual({ status: 200, name: 'UniOver TV Nova', color: '#f2f5f1' });

    await context.unroute('**/tv/manifest.webmanifest');
    await context.setOffline(true);
    expect(await read()).toEqual({ status: 200, name: tvManifest.name, color: '#f2f5f1' });
    await context.setOffline(false);
  });

  test('o ícone de URL versionada vem da rede; sem rede, o mesmo arquivo do precache', async ({
    page,
    context,
  }) => {
    const icon = tvManifest.icons.find((entry) => entry.sizes === '192x192')!;
    expect(icon.src).toMatch(/\?v=[0-9a-f]{10}$/);
    await page.goto('/tv/');
    await waitForServiceWorkerControl(page);

    const size = (url: string) =>
      page.evaluate(async (target) => {
        const response = await fetch(target);
        const view = new DataView(await response.arrayBuffer());
        return {
          status: response.status,
          type: response.headers.get('content-type'),
          size: `${view.getUint32(16)}x${view.getUint32(20)}`,
        };
      }, url);

    // O servidor já tem o desenho novo (aqui, o PNG de 512 no lugar): é ele que chega, não o do precache.
    const newer = readFileSync(join(publicDir, 'tv', 'icons', 'icon-512.png'));
    const versioned = (url: URL) =>
      url.pathname === '/tv/icons/icon-192.png' && url.searchParams.has('v');
    await context.route(versioned, (route) =>
      route.fulfill({ body: newer, contentType: 'image/png' }),
    );
    expect(await size(icon.src)).toEqual({ status: 200, type: 'image/png', size: '512x512' });
    await context.unroute(versioned);

    await context.setOffline(true);
    expect(await size(icon.src)).toEqual({ status: 200, type: 'image/png', size: '192x192' });
    await context.setOffline(false);
  });
});
