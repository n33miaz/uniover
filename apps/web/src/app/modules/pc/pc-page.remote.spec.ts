import { Component, signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { PcAvailability, parsePcStatus } from '../../core/modules/pc-availability';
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
import { PC_CLIPBOARD_CAPABILITY } from './data/pc-types';
import { createFakePcStore, type FakePcStore } from './pc-test-kit';
import { PC_BOTTOM_KEYS, PC_KEY_LOOK, type PcBottomKey } from './ui/pc-bottom-keys';

@Component({ template: '' })
class Blank {}

interface Shell {
  menuOpen: { set(value: boolean): void };
  keys: { press(key: PcBottomKey): void };
}

interface ActivePageHook {
  onActivate(page: object): void;
}

function pcStore(capabilities: readonly string[] = [], phase: 'loading' | 'ready' = 'ready') {
  const store = createFakePcStore(phase);
  store.capabilities.set(capabilities);
  return store;
}

const withStore = (store: FakePcStore) => ({ provide: PcStore, useValue: store });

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
            { path: 'controles', component: Blank },
            { path: 'midia', component: Blank },
            { path: 'atalhos', component: Blank },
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
  describe('a button held on the PC', () => {
    async function holding(url: string) {
      const store = pcStore();
      store.dragging.set(true);
      return { store, ...(await open(url, [withStore(store)], true)) };
    }

    it('stays held between the Mouse and the Screen, both ways', async () => {
      const { store, router, fixture } = await holding('/pc');
      for (const url of ['/pc/tela', '/pc', '/pc/mouse']) {
        await router.navigateByUrl(url);
        await fixture.whenStable();
      }
      expect(store.release).not.toHaveBeenCalled();
    });

    for (const from of ['/pc', '/pc/tela'])
      it(`is let go when another page takes the place of ${from}`, async () => {
        const { store, router, fixture } = await holding(from);
        await router.navigateByUrl('/pc/controles');
        await fixture.whenStable();
        expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
      });

    it('is let go when the PC goes away', async () => {
      const { store, fixture } = await holding('/pc');
      store.phase.set('offline');
      await fixture.whenStable();
      expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it.each(['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard'] as const)(
    'keeps the %s action reachable in the menu when the bar does not carry it',
    async (removed) => {
      const keys = (['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard'] as const).filter(
        (key) => key !== removed,
      );
      const { fixture } = await open('/pc/mouse', [
        { provide: PC_BOTTOM_KEYS, useValue: keys },
        withStore(pcStore([PC_CLIPBOARD_CAPABILITY])),
      ]);
      const labels = menuLabels(fixture);
      const wanted = removed === 'clipboard' ? 'Área de Transferência' : PC_KEY_LOOK[removed].label;
      expect(labels).toContain(wanted);
    },
  );

  it.each(['Teclado', 'Setas', 'Atalhos', 'Mídia', 'Transferência', 'Área de Transferência'])(
    'does not list the bar key %s again in the menu',
    async (label) => {
      const { fixture } = await open('/pc/mouse');
      expect(menuLabels(fixture)).not.toContain(label);
    },
  );

  describe('what only the menu has', () => {
    const pick = (fixture: Awaited<ReturnType<typeof open>>['fixture'], label: string) => {
      const at = menuLabels(fixture).indexOf(label);
      fixture.nativeElement.querySelectorAll('.menu button')[at].click();
    };

    it('"Controles de Apps" goes to its own screen', async () => {
      const { fixture, router } = await open('/pc/mouse');
      pick(fixture, 'Controles de Apps');
      await fixture.whenStable();
      expect(router.url).toBe('/pc/controles');
    });

    it('"Ajustes" opens the whole settings sheet over the page', async () => {
      const { fixture, router, root } = await open('/pc/mouse');
      pick(fixture, 'Ajustes');
      await fixture.whenStable();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-pad-settings-sheet dialog')!.hasAttribute('open')).toBe(
        true,
      );
      expect(router.url).toBe('/pc/mouse');
    });
  });

  describe('the clipboard option', () => {
    const custom = { provide: PC_BOTTOM_KEYS, useValue: ['clipboard', 'keyboard', 'media'] };
    const barKeys = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>('.bottom .key')].map((key) => key.dataset['key']);

    it('is in neither the bar nor the menu on a PC without pc.clipboard.v1', async () => {
      const { fixture, root } = await open('/pc/mouse', [withStore(pcStore())]);
      expect(barKeys(root)).toEqual(['keyboard', 'arrows', 'shortcuts', 'media']);
      expect(menuLabels(fixture)).not.toContain('Área de Transferência');
    });

    it('is in the bar on a PC with pc.clipboard.v1', async () => {
      const { root } = await open('/pc/mouse', [withStore(pcStore([PC_CLIPBOARD_CAPABILITY]))]);
      expect(barKeys(root)).toEqual(['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard']);
    });

    it('comes back to its place in a custom order when the PC declares it', async () => {
      const store = pcStore();
      const { fixture, root } = await open('/pc/mouse', [custom, withStore(store)]);
      expect(barKeys(root)).toEqual(['keyboard', 'media']);
      expect(menuLabels(fixture)).not.toContain('Área de Transferência');

      store.capabilities.set([PC_CLIPBOARD_CAPABILITY]);
      fixture.detectChanges();
      expect(barKeys(root)).toEqual(['clipboard', 'keyboard', 'media']);
    });

    it('keeps its place in the loading shape while the PC is still unknown', async () => {
      const { root } = await open('/pc/mouse', [withStore(pcStore([], 'loading'))]);
      expect(root.querySelectorAll('app-pc-loading .keys .round')).toHaveLength(5);
      expect(root.querySelector('app-pc-loading .keys')?.textContent?.trim()).toBe('');
    });
  });

  it('draws the TV remote header: the TV icons, the TV state dot and the short name PC', async () => {
    const { root } = await open('/pc');
    const head = root.querySelector<HTMLElement>('header.head')!;
    expect(head.style.getPropertyValue('--items')).toBe('2');
    const icons = [...head.querySelectorAll('app-tv-icon')].map((icon) =>
      icon.getAttribute('name'),
    );
    expect(icons).toEqual(['arrow-back', 'more', 'down', 'power']);
    expect(head.querySelector('app-pc-icon')).toBeNull();
    expect(head.querySelector('.status app-status-dot')).not.toBeNull();
    expect(head.querySelector('h1 .title-text')!.textContent!.trim()).toBe('PC');
    expect(head.querySelector('.name')!.getAttribute('data-size')).toBe('short');
  });

  describe('the name of the PC in the header', () => {
    const answer = (body: object) => ({
      provide: PcAvailability,
      useValue: {
        status: signal(
          parsePcStatus({ available: true, online: true, apps: [], capabilities: [], ...body }),
        ),
        capabilities: signal([]),
        inUse: signal(null),
      },
    });
    const title = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('h1 button.title')!;

    it.each([
      ['Sala', 'short'],
      ['Notebook', 'medium'],
      ['Computador do escritório', 'long'],
    ])('shows "%s" with the arrow, sized as the TV does', async (name, size) => {
      const { root } = await open('/pc', [answer({ name })]);
      expect(title(root).textContent!.trim()).toBe(name);
      expect(title(root).querySelector('.chevron')!.getAttribute('name')).toBe('down');
      expect(root.querySelector('.name')!.getAttribute('data-size')).toBe(size);
    });

    it('falls back to "PC" when the API sends no name', async () => {
      const { root } = await open('/pc', [answer({ name: '  ' })]);
      expect(title(root).textContent!.trim()).toBe('PC');
    });

    it('opens the list of PCs, with the one in use marked', async () => {
      const pcs = [
        { name: 'Notebook', online: true, current: true },
        { name: 'Sala', online: false, current: false },
      ];
      const { root, fixture } = await open('/pc', [answer({ name: 'Notebook', pcs })]);
      title(root).click();
      fixture.detectChanges();
      const rows = [...root.querySelectorAll('app-pc-list-sheet li')];
      expect(rows.map((row) => row.querySelector('b')!.textContent)).toEqual(['Notebook', 'Sala']);
      expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
      expect(root.querySelector('app-pc-list-sheet')!.textContent).toContain('Conectar Outro PC');
    });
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

    (
      fixture.componentInstance as unknown as { keys: { choose(key: PcBottomKey): void } }
    ).keys.choose('gestures');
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
    shell.keys.press('shortcuts');
    shell.keys.press('gestures');
    expect(screenHold).not.toHaveBeenCalled();
    shell.keys.press('keyboard');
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
    shell.keys.press('media');
    expect(pageHold).not.toHaveBeenCalled();
    shell.keys.press('keyboard');
    expect(pageHold).toHaveBeenCalledOnce();
    expect(screenHold).not.toHaveBeenCalled();
  });

  describe.each(['/pc/mouse', '/pc/tela'])('the bottom keys on %s', (url) => {
    const tap = (root: HTMLElement, key: PcBottomKey) =>
      root.querySelector<HTMLButtonElement>(`.bottom [data-key="${key}"]`)!.click();

    it.each([
      ['shortcuts', 'app-pc-shortcut-sheet'],
      ['media', 'app-pc-media-page'],
      ['clipboard', 'app-pc-clipboard-page'],
    ] as const)('opens %s over the page and keeps the key lit', async (key, content) => {
      const store = pcStore([PC_CLIPBOARD_CAPABILITY]);
      const { fixture, router, root } = await open(url, [withStore(store)], true);
      const lit = () =>
        [...root.querySelectorAll<HTMLElement>('.bottom .key.open')].map((k) => k.dataset['key']);
      tap(root, key);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(router.url).toBe(url);
      const dialog = root.querySelector<HTMLDialogElement>(
        `dialog:has(${content}), ${content} dialog`,
      )!;
      expect(dialog.open).toBe(true);
      expect(lit()).toEqual([key]);

      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      fixture.detectChanges();
      expect(root.querySelector(content)).toBeNull();
      expect(lit()).toEqual([]);
    });
  });

  it.each(['/pc/mouse', '/pc/tela'])(
    'the row of Media in the shortcuts opens it over %s, in their place',
    async (url) => {
      const { fixture, router, root } = await open(url, [withStore(pcStore([]))], true);
      root.querySelector<HTMLButtonElement>('.bottom [data-key="shortcuts"]')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('app-pc-shortcut-sheet .media')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-shortcut-sheet')).toBeNull();
      expect(root.querySelector('app-pc-media-page')).not.toBeNull();
      expect(router.url).toBe(url);
    },
  );

  it('the page on show can ask for Media too (the shortcuts opened while typing)', async () => {
    const { fixture, root } = await open('/pc/mouse', [withStore(pcStore([]))]);
    let ask!: () => void;
    const mediaAsked = { subscribe: (listener: () => void) => (ask = listener) };
    (fixture.componentInstance as unknown as ActivePageHook).onActivate({ mediaAsked });
    ask();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-media-page')).not.toBeNull();
  });

  describe('a sheet of the bottom keys', () => {
    async function openMedia() {
      const store = pcStore([PC_CLIPBOARD_CAPABILITY]);
      const { fixture, root } = await open('/pc/mouse', [withStore(store)]);
      root.querySelector<HTMLButtonElement>('.bottom [data-key="media"]')!.click();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-media-page')).not.toBeNull();
      return { store, fixture, root };
    }

    it('shows a failed command inside it, where it can be read and touched', async () => {
      const { store, fixture, root } = await openMedia();
      store.notice.set({ kind: 'offline', message: 'O PC está desconectado.' });
      fixture.detectChanges();
      expect(root.querySelectorAll('.notice')).toHaveLength(1);
      expect(root.querySelector('dialog .notice')?.textContent).toContain('desconectado');
    });

    it('carries the bar that lets Alt go', async () => {
      const { root } = await openMedia();
      expect(root.querySelectorAll('app-pc-switcher-bar')).toHaveLength(1);
      expect(root.querySelector('dialog app-pc-switcher-bar')).not.toBeNull();
    });

    it('leaves with the connection to the PC', async () => {
      const { store, fixture, root } = await openMedia();
      store.phase.set('loading');
      TestBed.tick();
      fixture.detectChanges();
      expect(root.querySelector('app-pc-media-page')).toBeNull();
    });
  });

  it.each([
    ['/pc/midia', '.page .card'],
    ['/pc/atalhos', '.page .pinned'],
    ['/pc/controles', 'ul .ui-row'],
  ])('waits for %s in the shape of that page', async (path, part) => {
    const { root } = await open(path, [withStore(pcStore([], 'loading'))]);
    expect(root.querySelector(`app-pc-loading ${part}`)).not.toBeNull();
  });

  it('fills the height from the first frame, with the shape of the mouse (nothing jumps)', async () => {
    const { root } = await open('/pc/mouse', [withStore(pcStore([], 'loading'))]);
    expect(root.querySelector('.pc')?.classList.contains('fill')).toBe(true);
    expect(root.querySelector('.loading .pad .surface.ui-skeleton')).not.toBeNull();
    expect(root.querySelector('.loading .edge .ui-sweep.sweep-still')).not.toBeNull();
  });

  it('keeps the keyboard key lit while the screen has the phone keyboard open', async () => {
    const { fixture, root } = await open('/pc/tela', [], true);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('app-pc-screen-page')).not.toBeNull();
    });
    const key = root.querySelector('.bottom [data-key="keyboard"]')!;
    const layer = (
      fixture.componentInstance as unknown as {
        screenLayer(): { typing: { set(value: boolean): void } };
      }
    ).screenLayer();
    layer.typing.set(true);
    fixture.detectChanges();
    expect(key.classList).toContain('open');
    layer.typing.set(false);
    fixture.detectChanges();
    expect(key.classList).not.toContain('open');
  });

  it('the mouse gestures guide does not offer full screen', () => {
    expect(screenTips('pad', true, false).map((tip) => tip.icon)).not.toContain('full');
    expect(screenTips('pad', true).map((tip) => tip.icon)).toContain('full');
  });
});
