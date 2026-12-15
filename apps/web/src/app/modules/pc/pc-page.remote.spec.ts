import { Component, signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { PcStore } from './data/pc-store';
import { PcScreenAccess } from './data/screen-access';
import { AccountScope } from '../../core/session/account-scope';
import {
  DEFAULT_SCREEN_TIPS,
  SCREEN_TIPS_CONFIG,
  screenTips,
  screenTipsSeenKey,
} from './data/screen-tips';
import { PcPage } from './pc-page';
import { createFakePcStore } from './pc-test-kit';
import { PC_BOTTOM_KEYS, PC_KEY_LOOK, type PcBottomKey } from './ui/pc-bottom-keys';

@Component({ template: '' })
class Blank {}

interface Shell {
  menuOpen: { set(value: boolean): void };
  press(key: PcBottomKey): void;
}

interface ActivePageHook {
  onActivate(page: object): void;
}

async function open(url: string, providers: Provider[] = [], allowed = false) {
  const access = {
    allowed: signal(allowed),
    accountCanView: signal(allowed),
    touch: signal(false),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'pc',
          children: [
            { path: 'mouse', component: Blank },
            { path: 'tela', component: Blank },
            { path: '', component: Blank },
          ],
        },
      ]),
      { provide: PcStore, useValue: createFakePcStore('ready') },
      { provide: PcScreenAccess, useValue: access },
      ...providers,
    ],
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);
  const fixture = TestBed.createComponent(PcPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, router, root: fixture.nativeElement as HTMLElement, access };
}

function menuLabels(fixture: Awaited<ReturnType<typeof open>>['fixture']): string[] {
  (fixture.componentInstance as unknown as Shell).menuOpen.set(true);
  fixture.detectChanges();
  return [...fixture.nativeElement.querySelectorAll('.menu li')].map(
    (item) => (item as HTMLElement).textContent?.trim() ?? '',
  );
}

describe('PcPage remote', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each(['keyboard', 'shortcuts', 'media', 'clipboard'] as const)(
    'keeps the %s action reachable in the menu when the bar does not carry it',
    async (removed) => {
      const keys = (['keyboard', 'shortcuts', 'media', 'clipboard'] as const).filter(
        (key) => key !== removed,
      );
      const { fixture } = await open('/pc/mouse', [{ provide: PC_BOTTOM_KEYS, useValue: keys }]);
      const labels = menuLabels(fixture);
      const wanted = removed === 'clipboard' ? 'Área de transferência' : PC_KEY_LOOK[removed].label;
      expect(labels).toContain(wanted);
    },
  );

  it.each(['Teclado', 'Atalhos', 'Mídia', 'Transferência', 'Área de transferência'])(
    'does not list the bar key %s again in the menu',
    async (label) => {
      const { fixture } = await open('/pc/mouse');
      expect(menuLabels(fixture)).not.toContain(label);
    },
  );

  it('draws the TV remote header: the TV icons, the TV state dot and the short name PC', async () => {
    const { root } = await open('/pc');
    const head = root.querySelector<HTMLElement>('header.head')!;
    expect(head.style.getPropertyValue('--items')).toBe('2');
    const icons = [...head.querySelectorAll('app-tv-icon')].map((icon) =>
      icon.getAttribute('name'),
    );
    expect(icons).toEqual(['arrow-back', 'more', 'power']);
    expect(head.querySelector('app-pc-icon')).toBeNull();
    expect(head.querySelector('.status app-status-dot')).not.toBeNull();
    expect(head.querySelector('h1 .title-text')!.textContent!.trim()).toBe('PC');
    expect(head.querySelector('.name')!.getAttribute('data-size')).toBe('short');
  });

  it('leaves the gestures entry out of the bar and the menu when the guide is switched off', async () => {
    const { fixture, root } = await open('/pc/mouse', [
      { provide: PC_BOTTOM_KEYS, useValue: ['keyboard', 'shortcuts', 'media', 'gestures'] },
      { provide: SCREEN_TIPS_CONFIG, useValue: { ...DEFAULT_SCREEN_TIPS, enabled: false } },
    ]);
    expect(root.querySelector('[data-key="gestures"]')).toBeNull();
    expect(menuLabels(fixture)).not.toContain('Gestos');
  });

  it('keeps the gestures entry when the guide is on', async () => {
    const { fixture } = await open('/pc/mouse');
    expect(menuLabels(fixture)).toContain('Gestos');
  });

  it('goes back to the mouse when the screen route has no access', async () => {
    const { router } = await open('/pc/tela');
    expect(router.url).toBe('/pc');
  });

  it('reads the screen route the router matched, segment parameters included', async () => {
    const { router, root } = await open('/pc/tela;origem=mouse');
    // Without access the screen route goes back to the mouse, so the route must be recognised as the screen.
    expect(router.url).toBe('/pc');
    expect(root.querySelector('.bottom')).not.toBeNull();
  });

  it('remembers the gestures guide opened from the mouse with no screen layer', async () => {
    localStorage.removeItem(screenTipsSeenKey('account-1'));
    const { fixture, root } = await open('/pc/mouse', [
      { provide: AccountScope, useValue: { id: signal('account-1') } },
      { provide: PC_BOTTOM_KEYS, useValue: ['keyboard', 'shortcuts', 'media', 'gestures'] },
    ]);
    const key = () => root.querySelector('[data-key="gestures"]');
    expect(key()?.classList).toContain('fresh');

    (fixture.componentInstance as unknown as { choose(key: PcBottomKey): void }).choose('gestures');
    fixture.detectChanges();
    expect(localStorage.getItem(screenTipsSeenKey('account-1'))).not.toBeNull();
    expect(key()?.classList).not.toContain('fresh');
    localStorage.removeItem(screenTipsSeenKey('account-1'));
  });

  it('on the screen, holds its typing field only for the keyboard key, not for keys that open a sheet', async () => {
    const { fixture } = await open('/pc/tela', [], true);
    const screenHold = vi.fn();
    const pageHold = vi.fn();
    Object.defineProperty(fixture.componentInstance, 'screenLayer', {
      value: () => ({ holdKeyboard: screenHold }),
    });
    const shell = fixture.componentInstance as unknown as Shell & ActivePageHook;
    shell.onActivate({ holdKeyboard: pageHold });
    shell.press('shortcuts');
    shell.press('gestures');
    expect(screenHold).not.toHaveBeenCalled();
    shell.press('keyboard');
    expect(screenHold).toHaveBeenCalledOnce();
    expect(pageHold).not.toHaveBeenCalled();
  });

  it('on the mouse, holds the mouse page typing field, not the hidden screen one', async () => {
    const { fixture } = await open('/pc/mouse');
    const screenHold = vi.fn();
    const pageHold = vi.fn();
    Object.defineProperty(fixture.componentInstance, 'screenLayer', {
      value: () => ({ holdKeyboard: screenHold }),
    });
    const shell = fixture.componentInstance as unknown as Shell & ActivePageHook;
    shell.onActivate({ holdKeyboard: pageHold });
    shell.press('media');
    expect(pageHold).not.toHaveBeenCalled();
    shell.press('keyboard');
    expect(pageHold).toHaveBeenCalledOnce();
    expect(screenHold).not.toHaveBeenCalled();
  });

  it('the mouse gestures guide does not offer full screen', () => {
    expect(screenTips('pad', true, false).map((tip) => tip.icon)).not.toContain('full');
    expect(screenTips('pad', true).map((tip) => tip.icon)).toContain('full');
  });
});
