import type { Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test as baseTest } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { AGENT_PYTHON, Child, STEP_TIMEOUT_MS, agentPythonExists } from './agent-process';
import { mockPcApi } from './pc-mock';
import { realRtcSkipReason } from './real-screen-gate';
import { leavePcModule, routeReadyScreenOffer, routeScreenToNativeRtc } from './real-screen-rtc';
import { type Rehearsal, nearColor, paintedPixel } from './real-screen-worker';

/**
 * Ensaio real da negociação da tela do PC, sem janela e sem capturar o desktop: o WebRTC do Chromium de verdade negocia
 * com a sessão de tela do worker de verdade (`ScreenSession` com o par `aiortc`), com SCTP, autenticação por token,
 * protocolo de quadros e encerramento reais. De mentira ficam a API (rotas do Playwright), o canal de controle do PC (o
 * dublê de `rtc-fake.ts`), a captura (uma imagem lisa passada pelo codificador JPEG real do worker) e a bandeja (a
 * visualização não pede confirmação). A captura do monitor e a bandeja reais ficam em `pc-screen-real.spec.ts`.
 *
 * O agente só coleta 127.0.0.1 e o Chromium oferece o próprio endereço privado da rede local: o tráfego não sai desta
 * máquina. Opt-in com `UNIOVER_E2E_REAL_RTC=1` (o mesmo gate de `pc-direct-real.spec.ts`), precisa do ambiente do agente.
 */

const test = baseTest.extend({
  launchOptions: async ({ browserName }, use) => {
    await use({
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

function skipReason(browserName: string): string | null {
  return realRtcSkipReason({
    env: process.env,
    browserName,
    agentPythonExists: agentPythonExists(),
    agentPython: AGENT_PYTHON,
  });
}

let rehearsalInUse: Rehearsal | null = null;

/** The screen opens by itself on `/pc/tela` (see `routeScreenToNativeRtc` for which connection is real). */
async function openScreen(page: Page): Promise<void> {
  await page.goto('/pc/tela');
}

/** A sessão do worker terminou sozinha: `bye`, código 0 e nenhum erro respondido. */
async function expectCleanEnd(child: Child | null): Promise<void> {
  expect(child).not.toBeNull();
  expect(await child?.exitCode()).toBe(0);
  expect(child?.lines.at(-1)).toBe('bye');
  expect(child?.lines.filter((line) => line.includes('"error"'))).toEqual([]);
}

test.describe('tela do PC com WebRTC real do navegador e do worker (/pc/tela)', () => {
  test.skip(({ browserName }) => skipReason(browserName) !== null, 'ensaio real indisponível');

  test.beforeEach(async ({ context, page }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    const pc = await mockPcApi(context, identity);
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    // O dublê assume o controle do PC; só a sessão da tela recebe o RTCPeerConnection de verdade.
    await routeScreenToNativeRtc(page);
  });

  test.afterEach(async () => {
    await Promise.all(rehearsalInUse?.children.map((child) => child.kill()) ?? []);
    rehearsalInUse = null;
  });

  test('negocia de verdade, pinta o quadro do worker e o worker encerra quando se sai do módulo', async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000);
    const rehearsal = await routeReadyScreenOffer(context);
    rehearsalInUse = rehearsal;
    await openScreen(page);

    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible({
      timeout: STEP_TIMEOUT_MS,
    });
    await expect
      .poll(async () => nearColor(await paintedPixel(page, 0.5, 0.5)), {
        timeout: STEP_TIMEOUT_MS,
        message: 'o quadro do worker não chegou ao canvas com a cor sintética',
      })
      .toBe(true);
    expect(nearColor(await paintedPixel(page, 0.88, 0.88))).toBe(true);
    expect(rehearsal.worker.child?.lines).toContain('auth ok');
    expect(rehearsal.worker.child?.lines).toContain('frame');

    await leavePcModule(page);
    await expectCleanEnd(rehearsal.worker.child);
  });

  test('a slow worker start stays outside the opening deadline', async ({ context, page }) => {
    // Room for the worker's 60 s startup bound plus the 30 s canvas assertion.
    test.setTimeout(120_000);
    // Longer than the app's 20 s opening deadline.
    rehearsalInUse = await routeReadyScreenOffer(context, 21);
    await openScreen(page);

    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible({
      timeout: STEP_TIMEOUT_MS,
    });
    expect(rehearsalInUse.offers).toBe(1);
  });

  test('com o token errado o worker fecha o canal sem enviar quadro', async ({ context, page }) => {
    test.setTimeout(90_000);
    const rehearsal = await routeReadyScreenOffer(context);
    rehearsalInUse = rehearsal;
    rehearsal.appToken = randomBytes(24).toString('hex');
    await openScreen(page);

    await expect.poll(() => rehearsal.worker.child !== null).toBe(true);
    // O canal abriu e o token chegou ao worker: quem fecha é a recusa, não uma negociação que não conectou.
    await rehearsal.worker.child?.line(/^auth (ok|refused)$/);
    await expectCleanEnd(rehearsal.worker.child);
    expect(rehearsal.worker.child?.lines).toContain('auth refused');
    expect(rehearsal.worker.child?.lines).not.toContain('frame');
  });
});
