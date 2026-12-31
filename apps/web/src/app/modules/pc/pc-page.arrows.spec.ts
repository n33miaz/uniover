import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { PcArmed } from './data/pc-armed';
import { PcStore } from './data/pc-store';
import { PC_CLIPBOARD_CAPABILITY } from './data/pc-types';
import { PcScreenAccess } from './data/screen-access';
import { MousePage } from './pages/mouse.page';
import { PcPage } from './pc-page';
import { createFakePcStore } from './pc-test-kit';

const LAYER = { '/pc': 'app-pc-mouse-page', '/pc/tela': 'app-pc-screen-page' } as const;
type Url = keyof typeof LAYER;

const flush = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

async function open(url: Url) {
  const store = createFakePcStore('ready');
  store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'pc',
          children: [
            { path: 'tela', children: [] },
            { path: '', component: MousePage },
          ],
        },
      ]),
      { provide: PcStore, useValue: store },
      {
        provide: PcScreenAccess,
        useValue: { allowed: signal(true), accountCanView: signal(true), touch: signal(false) },
      },
    ],
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);
  const fixture = TestBed.createComponent(PcPage);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.querySelector('app-pc-screen-page')).not.toBeNull();
  });
  const bottom = (key: string) =>
    root.querySelector<HTMLButtonElement>(`.bottom [data-key="${key}"]`)!;
  return {
    fixture,
    root,
    router,
    store,
    settle,
    bottom,
    pads: () => root.querySelectorAll('[data-arrow-pad]'),
    padKey: (key: string) =>
      root.querySelector<HTMLButtonElement>(`${LAYER[url]} [data-arrow-pad] [data-key="${key}"]`)!,
    tapArrows: async () => {
      bottom('arrows').click();
      await settle();
    },
  };
}

describe.each(['/pc', '/pc/tela'] as const)('the arrows of the PC on %s', (url) => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  it('have a key right after the keyboard', async () => {
    const { root } = await open(url);
    const keys = [...root.querySelectorAll<HTMLElement>('.bottom .key')];
    expect(keys.map((key) => key.dataset['key'])).toEqual([
      'keyboard',
      'arrows',
      'shortcuts',
      'media',
      'clipboard',
    ]);
    expect(keys[1].textContent?.trim()).toBe('Setas');
  });

  it('open with one tap, without the phone keyboard, keep the key lit, and close with another', async () => {
    const { root, bottom, pads, tapArrows } = await open(url);
    expect(pads()).toHaveLength(0);
    expect(bottom('arrows').classList).not.toContain('open');

    await tapArrows();
    expect(root.querySelectorAll(`${LAYER[url]} [data-arrow-pad]`)).toHaveLength(1);
    expect(pads()).toHaveLength(1);
    expect(root.querySelector('[data-typing]')).toBeNull();
    expect(root.querySelector('app-pc-action-bar')).toBeNull();
    expect(bottom('arrows').classList).toContain('open');

    await tapArrows();
    expect(pads()).toHaveLength(0);
    expect(bottom('arrows').classList).not.toContain('open');
  });

  it('send the key to the PC, with the armed keys only once', async () => {
    const { store, padKey, tapArrows } = await open(url);
    await tapArrows();
    TestBed.inject(PcArmed).toggle('SHIFT');
    padKey('ENTER').click();
    await flush();
    padKey('ENTER').click();
    await flush();
    expect(store.sendKey.mock.calls).toEqual([
      ['ENTER', ['SHIFT']],
      ['ENTER', []],
    ]);
  });

  it('stay open while the area around them is touched', async () => {
    const { root, pads, tapArrows, settle } = await open(url);
    await tapArrows();
    const area = root.querySelector(`${LAYER[url]} .pc-frame`)!;
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      area.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    }
    await settle();
    expect(pads()).toHaveLength(1);
  });

  it('close with Esc of a physical keyboard, even with the focus on their key, and the row stays', async () => {
    const { root, bottom, pads, tapArrows, settle } = await open(url);
    await tapArrows();
    const folded = root.querySelector('.bottom')!.classList.contains('collapsed');
    bottom('arrows').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settle();
    expect(pads()).toHaveLength(0);
    expect(root.querySelector('.bottom')!.classList.contains('collapsed')).toBe(folded);
  });

  it('leave when the phone keyboard opens, and do not come back with it closed', async () => {
    const { root, bottom, pads, tapArrows, settle } = await open(url);
    await tapArrows();
    bottom('keyboard').click();
    await settle();
    expect(root.querySelector(`${LAYER[url]}[data-typing]`)).not.toBeNull();
    expect(pads()).toHaveLength(0);
    bottom('keyboard').click();
    await settle();
    expect(root.querySelector('[data-typing]')).toBeNull();
    expect(pads()).toHaveLength(0);
  });

  it('are kept open for this tab only', async () => {
    const { bottom, pads, router, tapArrows, settle } = await open(url);
    await tapArrows();
    await router.navigateByUrl(url === '/pc' ? '/pc/tela' : '/pc');
    await settle();
    expect(pads()).toHaveLength(0);
    expect(bottom('arrows').classList).not.toContain('open');
    await router.navigateByUrl(url);
    await settle();
    expect(pads()).toHaveLength(1);
    expect(bottom('arrows').classList).toContain('open');
  });
});
