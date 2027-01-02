import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { markPage, said, samePage, uncovered, useRestartServer } from './restart-kit';

/**
 * The server is replaced under an open page, as in a deploy: the live connection ends and another instance answers. The page
 * comes back alone, and a command sent in between reaches the device once or says that it did not. Against a real server and
 * the real `EventSource`; how long the PC screen takes is in `e2e/pc/server-restart.spec.ts`.
 */
const server = useRestartServer();
test.describe.configure({ timeout: 60_000 });

/** How long nothing answers in `/replace?down=1` (`DOWN_MS` of `restart-server.mjs`). */
const DOWN_MS = 2_500;
const NOT_SENT = 'Sem conexão com o servidor.';
const SERVER_STARTING = 'O UniOver está iniciando. Tente de novo em instantes.';

const REMOTES = [
  {
    name: 'the PC',
    path: '/pc/',
    route: '/pc/click',
    answerLost: NOT_SENT,
    press: (page: Page) => page.locator('.pad').click(),
  },
  {
    name: 'the TV',
    path: '/tv/',
    route: '/tv/keys',
    answerLost: SERVER_STARTING,
    press: (page: Page) =>
      page.getByRole('button', { name: 'Aumentar o volume', exact: true }).click(),
  },
] as const;

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${server.origin}${path}`);
  await uncovered(page);
  await expect(page.getByRole('button', { name: 'Mais opções', exact: true })).toBeVisible();
  // What the first readings bring is not something said about the replacement.
  if (path === '/tv/') {
    await expect(page.getByText('22', { exact: true })).toBeVisible();
    await expect(page.getByText('A TV ainda não informou os apps.')).toBeVisible();
  } else await expect(page.locator('.pad')).toBeVisible();
  await markPage(page);
}

/** The commands of one route that reached the device. */
const arrived = async (route: string) =>
  (await server.ask()).delivered.filter(({ path }) => path === route);

for (const downMs of [0, DOWN_MS]) {
  test(`the live connection comes back alone after ${downMs} ms without a server`, async ({
    page,
  }) => {
    await open(page, '/tv/');
    await expect.poll(async () => (await server.ask()).streams).toBe(1);
    const { streamsOpened } = await server.ask();

    await server.ask(`/replace?down=${downMs > 0 ? 1 : 0}`);
    const started = Date.now();
    await expect
      .poll(async () => (await server.ask()).streamsOpened, { timeout: 15_000, intervals: [50] })
      .toBe(streamsOpened + 1);
    const gap = Date.now() - started;
    test.info().annotations.push({ type: 'measure', description: `stream back in ${gap} ms` });
    expect(await samePage(page)).toBe(true);
    expect(await said(page), 'nothing is said about a short replacement').toEqual([]);

    await REMOTES[1].press(page);
    await expect.poll(() => arrived('/tv/keys')).toMatchObject([{ instance: 2 }]);
  });
}

for (const remote of REMOTES) {
  test.describe(`a command to ${remote.name} while the server is replaced`, () => {
    test('sent after the replacement, it arrives once', async ({ page }) => {
      await open(page, remote.path);
      await server.ask('/replace?down=0');
      await remote.press(page);
      await expect.poll(() => arrived(remote.route)).toMatchObject([{ instance: 2 }]);
      expect(await said(page)).not.toContain(NOT_SENT);
      expect(await samePage(page)).toBe(true);
    });

    test('sent with nobody answering, it does not arrive later and the person is told', async ({
      page,
    }) => {
      await open(page, remote.path);
      await server.ask('/replace?down=1');
      await remote.press(page);
      await expect.poll(() => said(page)).toContain(NOT_SENT);
      await page.waitForTimeout(DOWN_MS + 1_000);
      expect(await arrived(remote.route)).toEqual([]);
      expect(await samePage(page)).toBe(true);
    });

    test('done by the old server, whose answer the proxy lost, it is not sent again and the person is told', async ({
      page,
    }) => {
      await open(page, remote.path);
      await server.ask('/set?next=bad-gateway');
      await remote.press(page);
      await expect.poll(() => said(page)).toContain(remote.answerLost);
      await page.waitForTimeout(1_000);
      expect((await said(page)).filter((line) => /internet/i.test(line))).toEqual([]);
      expect(await arrived(remote.route)).toHaveLength(1);
    });

    test('done by the old server, whose connection ended before the answer, it is not done twice', async ({
      page,
      browserName,
    }) => {
      await open(page, remote.path);
      await server.ask('/set?next=delivered');
      await remote.press(page);
      await expect.poll(async () => (await arrived(remote.route)).length).toBeGreaterThan(0);
      await page.waitForTimeout(1_000);
      expect(await arrived(remote.route)).toHaveLength(1);
      // Chromium sends the request again by itself, with the same id: the device answers without doing it again, and the
      // person hears of no failure. Where nothing is sent again, the person is told that the answer did not come.
      if (browserName === 'chromium') {
        expect((await server.ask()).repeated).toBe(1);
        expect(await said(page)).not.toContain(NOT_SENT);
      } else await expect.poll(() => said(page)).toContain(NOT_SENT);
    });
  });
}
