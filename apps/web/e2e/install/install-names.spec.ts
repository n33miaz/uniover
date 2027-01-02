import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { mockDevicesApi } from '../devices/devices-mock';
import { clickInstallerLink, mockMissingInstaller } from '../devices/installer-mock';
import { expect, test } from '../fixtures';
import { ANDROID, DESKTOP_SITE, Device, IPHONE, MAC, WINDOWS, useDevice } from './device';

/**
 * Who installs the app sees one name, one icon and only our own site, on every device and in every step of `/instalar` and
 * `/conectar`. The credits of third-party works are on other pages.
 */
test.use({ serviceWorkers: 'block' });

/** The product in a text, the files it hands over and its own address. */
const OWN_NAMES = /^(?:UniOver|uniover|uniover\.(?:exe|cmd|apk)|uniover\.onrender\.com(?:\/\w*)*)$/;
const MODULES = ['', 'pc/', 'tv/', 'treino/'];

/** Every other way to write the name: another spelling, another file, or a second word that makes it another product. */
function otherNames(text: string): string[] {
  const found = text.match(/[\w./-]*uni[ -]?over[\w./-]*(?: (?:Agente?|App|Web|PWA|Setup)\b)?/gi);
  return (found ?? []).filter((name) => !OWN_NAMES.test(name.replace(/[./]+$/, '')));
}

/** What a person reads, hears or saves in the page as it is now, with every closed part open. */
async function seen(page: Page): Promise<string[]> {
  await page.evaluate(() => {
    for (const details of document.querySelectorAll('details')) details.open = true;
  });
  // The text of a part that has just opened is only there once it is drawn.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('details')].every(
      (item) => item.innerText.trim().length > item.querySelector('summary')!.innerText.length,
    ),
  );
  return page.evaluate(() => {
    const told = ['alt', 'aria-label', 'title', 'download'].flatMap((name) =>
      [...document.querySelectorAll(`body [${name}]`)].map((item) => item.getAttribute(name) ?? ''),
    );
    return [document.title, document.body.innerText, ...told];
  });
}

async function expectOneProduct(page: Page): Promise<void> {
  const texts = await seen(page);
  expect(texts.join('\n')).toMatch(/uniover/i);
  expect(texts.flatMap(otherNames)).toEqual([]);
  expect(texts.filter((text) => /github/i.test(text))).toEqual([]);
  const links = await page
    .locator('body a[href], body img[src]')
    .evaluateAll((items) =>
      items.map((item) => (item as HTMLAnchorElement).href || (item as HTMLImageElement).src),
    );
  const site = new URL(page.url()).origin;
  expect(links.filter((link) => new URL(link).origin !== site)).toEqual([]);

  const icons = await page
    .locator('head link[rel~="icon"], head link[rel="apple-touch-icon"], head link[rel="manifest"]')
    .evaluateAll((items) => items.map((item) => new URL((item as HTMLLinkElement).href).pathname));
  expect(icons.sort()).toEqual([
    '/apple-touch-icon.png',
    '/favicon-32.png',
    '/favicon.svg',
    '/manifest.webmanifest',
  ]);
}

const DEVICES: readonly (readonly [string, Device])[] = [
  ['Android', ANDROID],
  ['iPhone', IPHONE],
  ['Windows', WINDOWS],
  ['Mac', MAC],
  ['Linux', { ...DESKTOP_SITE, maxTouchPoints: 0 }],
];

test('the check of the names tells ours from the others', () => {
  const own = 'O UniOver. Abra uniover.exe em uniover.onrender.com/instalar, e depois o uniover.';
  expect(otherNames(own)).toEqual([]);
  for (const name of ['UniOver Agent', 'conectar-uniover.cmd', 'Uniover', 'Uni Over', 'UNIOVER'])
    expect(otherNames(`Abra ${name} agora`), name).toEqual([name]);
});

for (const [name, device] of DEVICES) {
  test.describe(name, () => {
    for (const loggedIn of [false, true]) {
      test(`has one name and one icon, ${loggedIn ? 'with' : 'without'} a session`, async ({
        page,
        context,
      }) => {
        const identity = await mockIdentityApi(context);
        await mockDevicesApi(context, identity);
        identity.loggedIn = loggedIn;
        await useDevice(page, device);
        for (const path of ['/instalar', '/conectar']) {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          if (path === '/conectar' && name === 'Windows') {
            const action = loggedIn ? 'Baixar para Windows' : 'Entrar para Baixar';
            await expect(page.getByRole('link', { name: action })).toBeVisible();
          }
          await expectOneProduct(page);
        }
      });
    }
  });
}

for (const kind of ['exe', 'cmd']) {
  test(`every step of the Windows install names uniover.${kind}`, async ({ page, context }) => {
    const identity = await mockIdentityApi(context);
    await mockDevicesApi(context, identity);
    if (kind === 'cmd') await mockMissingInstaller(context);
    identity.loggedIn = true;
    await useDevice(page, WINDOWS);
    await page.goto('/conectar');
    const link = page.getByRole('link', { name: 'Baixar para Windows' });
    await expect(link).toHaveAttribute('download', `uniover.${kind}`);
    await expectOneProduct(page);
    await clickInstallerLink(link);
    for (const [title, next] of [
      ['Espere o Download', 'Já Baixou'],
      ['Abra o Arquivo', 'Já Abri'],
      ['Instale o UniOver', 'Ele Pediu o QR'],
      ['Aprove Este Computador', ''],
    ]) {
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expectOneProduct(page);
      if (next) await page.getByRole('button', { name: next }).click();
    }
  });
}

test('the served manifests install the same name and the same pictures', async ({ request }) => {
  const served = await Promise.all(
    MODULES.map(async (folder) => {
      const text = await (await request.get(`/${folder}manifest.webmanifest`)).text();
      expect(text, folder).not.toMatch(/github/i);
      const app = JSON.parse(text);
      expect([app.name, app.short_name], folder).toEqual(['UniOver', 'UniOver']);
      expect(otherNames(app.description), folder).toEqual([]);
      const pictures = (app.icons as { src: string }[]).map(async ({ src }) =>
        (await (await request.get(src)).body()).toString('base64'),
      );
      return Promise.all(pictures);
    }),
  );
  expect(served[0].length).toBeGreaterThan(0);
  for (const pictures of served) expect(pictures).toEqual(served[0]);
});

for (const [name, device, groups] of [
  ['phone', ANDROID, ['No Celular', 'No Computador']],
  ['computer', WINDOWS, ['No Computador', 'No Celular']],
] as const) {
  test(`on a ${name} the other devices come in two groups, its own kind first`, async ({
    page,
    context,
  }) => {
    await mockIdentityApi(context);
    await useDevice(page, device);
    await page.goto('/instalar');
    await page.getByText('Outros Aparelhos').click();
    await expect(page.locator('.more').getByRole('heading', { level: 2 })).toHaveText([...groups]);
    const phones = page.getByRole('region', { name: 'No Celular' });
    const computers = page.getByRole('region', { name: 'No Computador' });
    await expect(phones.getByRole('heading', { level: 3, name: /Windows|Mac/ })).toHaveCount(0);
    await expect(computers.getByRole('heading', { level: 3, name: /Android|iPhone/ })).toHaveCount(
      0,
    );
  });
}
