import { mockIdentityApi, OWNER } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { sampleColors, shoot } from './pixels';
import { emitSse, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

test.use({ serviceWorkers: 'block' });

/** Rounding and antialiasing of an 8-bit screenshot. */
const NOISE = 0.006;

const luminance = ([r, g, b]: number[]) => {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};
const contrast = (a: number[], b: number[]) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: the circle border is strong only at the top`, async ({
    context,
    page,
  }, info) => {
    const identity = await mockIdentityApi(context);
    const tv = await mockTvApi(context, identity);
    await installFakeEventSource(page);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto('/entrar');
    await page.getByLabel('E-mail').fill(OWNER.email);
    await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto('/tv');
    await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
    await emitSse(page, 'tv.state', tv.state);
    await emitSse(page, 'tv.shortcuts', tv.shortcuts);
    const ring = page.locator('app-directional-ring .ring');
    await expect(ring).toBeVisible();
    await page.waitForTimeout(800);

    const box = (await ring.boundingBox())!;
    const radius = box.width / 2;
    // Degrees from the top; the middle of the 5 px border.
    const at = (deg: number) =>
      [
        box.x + radius + (radius - 2.5) * Math.sin((deg * Math.PI) / 180),
        box.y + radius - (radius - 2.5) * Math.cos((deg * Math.PI) / 180),
      ] as const;
    const steps = Array.from({ length: 13 }, (_, i) => i * 15);
    const shot = await shoot(page, info);
    const colors = await sampleColors(page, shot, [
      ...steps.map((deg) => at(-deg)),
      ...steps.map(at),
      [box.x + 1, box.y + box.height - 1],
    ]);
    const left = colors.slice(0, 13);
    const right = colors.slice(13, 26);
    const pageColor = colors[26];
    const faint = scheme === 'light' ? 1 : -1;
    const top = luminance(left[0]) * faint;
    info.annotations.push({
      type: 'measure',
      description: `top ${String(left[0])} bottom ${String(left[12])} page ${String(pageColor)} contrast top ${contrast(left[0], pageColor).toFixed(2)} bottom ${contrast(left[12], pageColor).toFixed(2)}`,
    });
    console.log(scheme, info.annotations.at(-1)!.description);

    for (const side of [left, right]) {
      for (let i = 1; i < side.length; i++) {
        expect(
          (luminance(side[i]) - luminance(side[i - 1])) * faint,
          `no stronger again at ${String(steps[i])} degrees`,
        ).toBeGreaterThan(-NOISE);
      }
      // 120 and 135 degrees are the lower side, 180 is the bottom.
      for (const i of [8, 9, 12]) {
        expect(contrast(side[i], left[0]), `${String(steps[i])} degrees`).toBeGreaterThan(1.5);
        expect(luminance(side[i]) * faint).toBeGreaterThan(top);
      }
    }
    for (let i = 0; i < steps.length; i++) {
      expect(Math.abs(luminance(left[i]) - luminance(right[i])), 'left equals right').toBeLessThan(
        NOISE * 2,
      );
    }
    expect(contrast(left[12], pageColor), 'the bottom stands out from the page').toBeGreaterThan(
      1.15,
    );
  });
}
