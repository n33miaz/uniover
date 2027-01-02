import { Page } from '@playwright/test';
import {
  expect,
  openList,
  pick,
  rowButton,
  seedShopping,
  setUpShopping,
  test,
} from './shopping-helpers';

setUpShopping();

/** Quanto a linha ainda ocupa no último instante da saída, com a animação parada ali. */
async function heightAtExit(page: Page, leave: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const win = window as unknown as Record<string, unknown>;
    win['exitHeight'] = null;
    document.addEventListener('animationstart', (event) => {
      if (event.animationName !== 'ui-collapse-out' || win['exitHeight'] !== null) return;
      const row = event.target as HTMLElement;
      const exit = row.getAnimations()[0];
      exit.pause();
      exit.currentTime = Number(exit.effect!.getComputedTiming().endTime) - 0.01;
      win['exitHeight'] = row.getBoundingClientRect().height;
      exit.play();
    });
  });
  await leave();
  const height = () =>
    page.evaluate(() => (window as unknown as Record<string, number | null>)['exitHeight']);
  await expect.poll(height).not.toBeNull();
  return (await height())!;
}

test('Compras: a linha que sai do mercado recolhe até o fim', async ({ page }) => {
  seedShopping(true);
  await page.goto('/compras/mercado');
  await expect(page.locator('li.row')).toHaveCount(6);
  expect(await heightAtExit(page, () => pick(page, 'Banana').click())).toBeLessThan(4);
});

test('Compras: o item que sai da lista recolhe, e com menos movimento some na hora', async ({
  page,
}) => {
  seedShopping(false);
  await openList(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as Record<string, unknown>)['motions'] = seen;
    document.addEventListener('animationstart', (event) => seen.push(event.animationName));
  });
  const motions = () =>
    page.evaluate(() => (window as unknown as Record<string, string[]>)['motions']);
  await rowButton(page, 'Já Tenho', 'Leite').click();
  await expect(page.locator('li.item')).toHaveCount(5);
  expect(await motions()).toContain('ui-collapse-out');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    (window as unknown as Record<string, string[]>)['motions'].length = 0;
  });
  await rowButton(page, 'Já Tenho', 'Banana').click();
  await expect(page.locator('li.item')).toHaveCount(4);
  expect(await motions()).toEqual([]);
});
