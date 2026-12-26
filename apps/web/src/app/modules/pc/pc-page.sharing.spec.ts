import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { PcScope } from './data/pc-scopes';
import { PcSharing } from './data/pc-sharing';
import { PcStore } from './data/pc-store';
import { createFakePcStore } from './pc-test-kit';
import { PC_ROUTES } from './pc.routes';

/** The whole control on somebody else's computer, with the scopes its owner gave. */
async function open(url: string, ...given: PcScope[]) {
  const scopes = signal<readonly PcScope[]>(['control', ...given]);
  const pc = { id: 'pc-desk', name: 'Mesa', shared: true, ownerName: 'Alice', scopes: [] };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'pc', children: PC_ROUTES }]),
      { provide: PcStore, useValue: createFakePcStore('ready') },
      {
        provide: PcSharing,
        useValue: {
          inUse: () => pc,
          can: (scope: PcScope) => scopes().includes(scope),
          ended: () => null,
          shared: () => [pc],
          find: () => pc,
        },
      },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  await settle();
  const root = harness.fixture.nativeElement as HTMLElement;
  return {
    root,
    scopes,
    settle,
    address: () => TestBed.inject(Router).url,
    window: () => root.querySelector('app-pc-power-window'),
    headerPower: () => root.querySelector<HTMLButtonElement>('header button.power'),
    row: () =>
      [...root.querySelectorAll<HTMLButtonElement>('app-pc-more-page button.ui-row')].find(
        (button) => button.textContent?.trim() === 'Energia',
      ),
  };
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('the power window of a shared PC', () => {
  it('the address of the window goes to "Mais opções" without the power', async () => {
    const page = await open('/pc/energia');
    expect(page.window()).toBeNull();
    expect(page.address()).toBe('/pc/mais');
    expect(page.root.querySelector('app-pc-more-page')).not.toBeNull();
    expect(page.row()).toBeUndefined();
  });

  it('the address of the window opens it with the power, and loses both when the power goes away', async () => {
    const page = await open('/pc/energia', 'power');
    expect(page.window()).not.toBeNull();
    expect(page.address()).toBe('/pc/energia');
    page.scopes.set(['control']);
    await page.settle();
    expect(page.window()).toBeNull();
    expect(page.address()).toBe('/pc/mais');
  });

  it('the row of "Mais opções" opens it only with the power, and it does not come back by itself', async () => {
    const page = await open('/pc/mais', 'power');
    page.row()!.click();
    await page.settle();
    expect(page.window()).not.toBeNull();
    page.scopes.set(['control']);
    await page.settle();
    expect(page.window()).toBeNull();
    expect(page.row()).toBeUndefined();
    page.scopes.set(['control', 'power']);
    await page.settle();
    expect(page.row()).toBeDefined();
    expect(page.window()).toBeNull();
  });

  it('the button of the header is there only with the power', async () => {
    const page = await open('/pc');
    expect(page.headerPower()).toBeNull();
    page.scopes.set(['control', 'power']);
    await page.settle();
    expect(page.headerPower()).not.toBeNull();
  });

  it('the window of the header closes when the power goes away, and does not come back by itself', async () => {
    const page = await open('/pc', 'power');
    page.headerPower()!.click();
    await page.settle();
    expect(page.window()).not.toBeNull();
    page.scopes.set(['control']);
    await page.settle();
    expect(page.window()).toBeNull();
    expect(page.headerPower()).toBeNull();
    page.scopes.set(['control', 'power']);
    await page.settle();
    expect(page.window()).toBeNull();
  });
});
