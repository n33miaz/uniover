import { Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { mockPcApi } from '../pc/pc-mock';
import { injectRtcScreenMonitors, installFakeRtc } from '../pc/rtc-fake';
import { emitSse, installFakeEventSource, mockTvApi, sseUrls } from '../tv/tv-mock';

// A luz que dá a volta na borda (`ui-sweep`, styles.css): a mesma no anel da TV e na moldura da tela do PC.
test.use({ serviceWorkers: 'block' });

/** Onde fica o branco mais forte do degradê, antes do giro. */
const BRIGHT_STOP_DEG = 346;
const LAP_MS = 2500;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
  const tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: [] });
  openTv = async () => {
    await page.goto('/tv');
    await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
    await emitSse(page, 'tv.state', tv.state);
  };
});
let openTv: () => Promise<void>;

async function openPc(page: Page): Promise<void> {
  await page.goto('/pc/tela');
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
}

const SURFACES: [string, (page: Page) => Promise<Locator>][] = [
  [
    'anel da TV',
    async (page) => {
      await openTv();
      return page.locator('app-directional-ring .ui-sweep');
    },
  ],
  [
    'tela do PC',
    async (page) => {
      await openPc(page);
      return page.locator('app-pc-screen-page .loading .ui-sweep');
    },
  ],
];

/** A volta parada em cada instante pedido: o giro do ponto mais forte (graus a partir do topo) e a opacidade. */
const lapAt = (light: Locator, times: number[]) =>
  light.evaluate(
    (el, { times, stop }) => {
      el.classList.add('sweep');
      const laps = el
        .getAnimations({ subtree: true })
        .filter((a) => (a as CSSAnimation).animationName?.includes('ring-sweep'));
      const samples = times.map((time) => {
        for (const lap of laps) {
          lap.pause();
          lap.currentTime = time;
        }
        const style = getComputedStyle(el, '::before');
        const { a, b } = new DOMMatrix(style.transform);
        const turned = (Math.atan2(b, a) * 180) / Math.PI + stop;
        return { bright: ((turned + 540) % 360) - 180, opacity: Number(style.opacity) };
      });
      const ends = laps.map((lap) => ({
        name: (lap as CSSAnimation).animationName.replace(/^.*_/, ''),
        end: Number(lap.effect!.getComputedTiming().endTime),
      }));
      return { samples, ends, blur: getComputedStyle(el, '::before').filter };
    },
    { times, stop: BRIGHT_STOP_DEG },
  );

for (const [name, open] of SURFACES) {
  test(`${name}: a luz nasce e termina no centro do topo, com entrada e saída iguais`, async ({
    page,
  }) => {
    const light = await open(page);
    await expect(light).toBeAttached();
    const { samples, ends, blur } = await lapAt(light, [
      0,
      250,
      500,
      1000,
      1250,
      1500,
      2000,
      2250,
      LAP_MS,
    ]);
    const [start, in250, in500, full, middle, hold, out2000, out2250, end] = samples;
    expect(Math.abs(start.bright)).toBeLessThanOrEqual(1);
    expect(Math.abs(end.bright)).toBeLessThanOrEqual(1);
    // No meio do tempo a luz está embaixo: é uma volta inteira.
    expect(Math.abs(middle.bright)).toBeGreaterThan(175);
    expect(start.opacity).toBe(0);
    expect(end.opacity).toBe(0);
    for (const { opacity } of [full, middle, hold]) expect(opacity).toBeCloseTo(1, 2);
    expect(Math.abs(in250.opacity - out2250.opacity)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(in500.opacity - out2000.opacity)).toBeLessThanOrEqual(0.05);
    expect(blur).toBe('blur(3px)');
    // A página repete (PC) ou limpa (TV) a volta no fim de `ring-sweep-out`: nada pode acabar depois dele.
    expect(Math.max(...ends.map(({ end }) => end))).toBe(LAP_MS);
    expect(ends.find(({ name }) => name === 'ring-sweep-out')?.end).toBe(LAP_MS);
  });
}

test('tela do PC: a volta recomeça enquanto a imagem não chega', async ({ page }) => {
  await openPc(page);
  const light = page.locator('app-pc-screen-page .loading .ui-sweep');
  await expect(light).toHaveClass(/\bsweep\b/);
  const laps = await light.evaluate(
    (el) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        const note = (event: Event) => {
          const name = (event as AnimationEvent).animationName.replace(/^.*_/, '');
          if (event.type === 'animationend' && name === 'ring-sweep-out') seen.push('fim');
          if (event.type === 'animationstart' && name === 'ring-sweep-in' && seen.length) {
            resolve([...seen, 'começo']);
          }
        };
        el.addEventListener('animationend', note);
        el.addEventListener('animationstart', note);
      }),
  );
  expect(laps).toEqual(['fim', 'começo']);
});

test('tela do PC com menos movimento: a luz fica parada no centro do topo', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPc(page);
  const light = page.locator('app-pc-screen-page .loading .ui-sweep');
  await expect(light).toBeAttached();
  const { bright, opacity } = await light.evaluate((el, stop) => {
    const style = getComputedStyle(el, '::before');
    const { a, b } = new DOMMatrix(style.transform);
    const turned = (Math.atan2(b, a) * 180) / Math.PI + stop;
    return { bright: ((turned + 540) % 360) - 180, opacity: Number(style.opacity) };
  }, BRIGHT_STOP_DEG);
  expect(Math.abs(bright)).toBeLessThanOrEqual(1);
  expect(opacity).toBeCloseTo(0.8, 2);
});
