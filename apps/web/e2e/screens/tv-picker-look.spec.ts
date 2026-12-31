import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { installFakeEventSource, mockTvApi, sseUrls } from '../tv/tv-mock';
import { expectNoA11yViolations, settle, smallTargets } from './screen-helpers';
import { TV_LIST_URL } from '../tv-list-url';

// The API sends the link as an object with its version.
const wire = (tv: unknown) => {
  const { link, ...rest } = tv as { link?: string | null };
  return link ? { ...rest, link: { version: 1, state: link } } : rest;
};

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

const LONG = 'Quarto das visitas do fim do corredor';
const item = (index: number, more: Record<string, unknown> = {}) => ({
  id: `11111111-1111-4111-8111-1111111111${10 + index}`,
  name: `Quarto ${index}`,
  isDefault: index === 0,
  agentSlug: `pc-${index}`,
  kind: 'android' as const,
  online: true,
  link: index % 2 ? 'tv_off' : 'ready',
  capabilities: ['tv.remote', 'tv.kind.android'],
  isOwner: true,
  ...more,
});

for (const [width, height] of [
  [320, 664],
  [360, 800],
  [1280, 800],
]) {
  test(`a long list keeps even rows and the main button in view at ${width}x${height}`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const items = [
      item(0, { name: 'Sala' }),
      item(1, { name: LONG }),
      ...Array.from({ length: 10 }, (_, index) => item(index + 2)),
      item(12, { name: 'Garagem', online: false, link: 'pc_offline' }),
    ];
    const identity = await mockIdentityApi(context);
    const tv = await mockTvApi(context, identity);
    tv.tvs = items;
    // The list of the mock has no `link`: the state of each TV comes from here.
    await context.route(TV_LIST_URL, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { items: items.map(wire) } })
        : route.fallback(),
    );
    await installFakeEventSource(page);
    identity.loggedIn = true;
    await page.goto('/tv');
    await expect.poll(() => sseUrls(page).then((urls) => urls.length)).toBeGreaterThan(0);
    await page.locator('.tv > header.head h1 button').click();
    const dialog = page.getByRole('dialog', { name: 'Escolher a TV' });
    const connect = dialog.getByRole('button', { name: 'Conectar', exact: true });
    await expect(connect).toBeInViewport({ ratio: 1 });
    await settle(page);

    const heights = await dialog
      .locator('button.ui-row')
      .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
    expect(new Set(heights).size).toBe(1);
    const name = dialog.locator('.ui-row-title', { hasText: LONG });
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');

    const toggle = dialog.getByRole('button', { name: 'Ocultas (1)' });
    await toggle.click();
    await expect(toggle).toBeFocused();
    await expect(dialog.getByRole('button', { name: /Garagem/ })).toContainText('PC sem conexão');
    await expect(connect).toBeInViewport({ ratio: 1 });

    // At the end of the list the button is below the last row, not over it.
    await dialog.locator('.body').evaluate((body) => body.scrollTo(0, body.scrollHeight));
    const last = (await dialog.getByRole('button', { name: /Garagem/ }).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual((await connect.boundingBox())!.y);

    // The keyboard goes to the field and back to the same row; the button never covers the field.
    const current = dialog.locator('button[aria-current="true"]');
    await current.focus();
    await page.keyboard.press('Enter');
    const field = dialog.getByLabel('Apelido desta TV');
    await expect(field).toBeFocused();
    await settle(page);
    const [box, button] = [(await field.boundingBox())!, (await connect.boundingBox())!];
    expect(box.y + box.height).toBeLessThanOrEqual(button.y);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      await settle(page);
      await expectNoA11yViolations(page);
    }
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(current).toBeFocused();
  });
}
