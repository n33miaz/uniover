import type { BrowserContext, Page } from '@playwright/test';
import { GUEST, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { type FamilyMock, mockFamilyApi } from './family-mock';

/** A phone of 360 px with the account of a guest, who has the family of the test. */
export async function startFamily(
  context: BrowserContext,
  page: Page,
  permissions = ['module:tv'],
): Promise<FamilyMock> {
  await page.setViewportSize({ width: 360, height: 740 });
  const identity = await mockIdentityApi(context);
  const family = await mockFamilyApi(context, identity);
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  return family;
}

/**
 * Phones and runners do not share a system font, and the widest ones take about a quarter more room. Letters set apart stand
 * for them, so a line that only fits with a narrow font fails on every machine. The page refuses injected styles.
 */
export async function widenRowWords(page: Page) {
  await page.locator('.ui-row-sub').evaluateAll((lines: HTMLElement[]) => {
    for (const line of lines) line.style.letterSpacing = '1.6px';
  });
}

/** The texts that do not fit: cut at the side, or in more than one line. The names of the tests are short on purpose. */
const badTexts = (page: Page) =>
  page.evaluate(() => {
    const short =
      '.ui-row-title, .ui-row-sub, .ui-section-label, .ui-btn, .ui-chip, .end span, .kinds span, h1';
    return [...document.querySelectorAll<HTMLElement>(short)]
      .filter((el) => el.checkVisibility() && !el.closest('dialog, app-install-hint'))
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = [...range.getClientRects()].map((rect) => Math.round(rect.bottom));
        return el.scrollWidth > el.clientWidth + 1 || Math.max(...tops) - Math.min(...tops) > 6;
      })
      .map((el) => el.textContent?.trim());
  });

/** The screen fits in 360 px, in the light and in the dark theme. */
export async function expectSound(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await settle(page);
    expect(await badTexts(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  }
}
