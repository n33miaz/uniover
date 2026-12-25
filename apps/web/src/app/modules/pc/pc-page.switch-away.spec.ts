import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { PcStore } from './data/pc-store';
import { PcScreenAccess } from './data/screen-access';
import { PC_SWITCH_AWAY, PcSwitchAway } from './input/switch-away';
import { PcPage } from './pc-page';
import { createFakePcStore } from './pc-test-kit';

@Component({ template: '' })
class Blank {
  readonly fillsScreen = true;
  readonly needsSwitch = signal(false);
  readonly typing = signal(false);
}

type Sheet =
  | 'menuOpen'
  | 'powerOpen'
  | 'pcsOpen'
  | 'shortcutsOpen'
  | 'mediaOpen'
  | 'clipboardOpen'
  | 'padTipsOpen';

async function open(url = '/pc') {
  const store = createFakePcStore('ready');
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'pc',
          children: [
            { path: 'tela', component: Blank },
            { path: '', component: Blank },
          ],
        },
      ]),
      { provide: PcStore, useValue: store },
      {
        provide: PcScreenAccess,
        useValue: { allowed: signal(true), accountCanView: signal(true), touch: signal(true) },
      },
    ],
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl(url);
  const fixture = TestBed.createComponent(PcPage);
  const page = fixture.componentInstance as unknown as Record<
    Sheet,
    { set(open: boolean): void }
  > & { activePage: Blank | null };
  const root = fixture.nativeElement as HTMLElement;
  document.body.append(root);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const place = TestBed.inject(PcSwitchAway);
  const pc = () => root.querySelector('.pc')!.classList;
  /** A finger moves on the touch area and stays there. */
  const move = () => {
    place.touched();
    place.moved();
    fixture.detectChanges();
  };
  return { fixture, page, place, pc, move, root, router, store };
}

describe('PcPage: the switch steps aside while the mouse is in use', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('puts the switch away on a movement, out of reach of a touch and of Tab but not of a screen reader', async () => {
    const { pc, move, root } = await open();
    const links = () => [...root.querySelectorAll<HTMLElement>('.seg a')];
    expect(pc()).not.toContain('switch-away');
    expect(links().map((link) => link.getAttribute('tabindex'))).toEqual([null, null]);
    move();
    expect(pc()).toContain('switch-away');
    expect(links().map((link) => link.getAttribute('tabindex'))).toEqual(['-1', '-1']);
    const nav = root.querySelector('nav.seg')!;
    expect(nav.closest('[aria-hidden], [inert], [hidden]')).toBeNull();
  });

  it('comes back softly when the wait is over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { fixture, pc, move, place } = await open();
      move();
      place.released();
      vi.advanceTimersByTime(TestBed.inject(PC_SWITCH_AWAY).backMs);
      fixture.detectChanges();
      expect(pc()).not.toContain('switch-away');
      expect(pc()).not.toContain('switch-at-once');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    'menuOpen',
    'powerOpen',
    'pcsOpen',
    'shortcutsOpen',
    'mediaOpen',
    'clipboardOpen',
    'padTipsOpen',
  ] as const)('is back at once, and stays, with %s', async (sheet) => {
    const { fixture, page, pc, move } = await open();
    move();
    page[sheet].set(true);
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    expect(pc()).toContain('switch-at-once');
    move();
    expect(pc()).not.toContain('switch-away');
  });

  it('is back at once when the open page needs it (a sheet of its own)', async () => {
    const { fixture, page, pc, move } = await open();
    move();
    page.activePage!.needsSwitch.set(true);
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    expect(pc()).toContain('switch-at-once');
  });

  it('is back at once when the tab changes', async () => {
    const { fixture, router, pc, move } = await open();
    move();
    await router.navigateByUrl('/pc/tela');
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    expect(pc()).toContain('switch-at-once');
  });

  it('is there when the connection comes back after it was lost', async () => {
    const { fixture, store, pc, move } = await open();
    move();
    store.phase.set('offline');
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    store.phase.set('ready');
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
  });

  it('is back at once when the page is hidden', async () => {
    const { fixture, pc, move } = await open();
    move();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    vi.restoreAllMocks();
    move();
    window.dispatchEvent(new Event('pagehide'));
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
  });

  it('is back at once when the focus enters it', async () => {
    const { fixture, pc, move, root } = await open();
    move();
    root.querySelector<HTMLElement>('.seg a')!.focus();
    fixture.detectChanges();
    expect(pc()).not.toContain('switch-away');
    expect(pc()).toContain('switch-at-once');
  });

  it('on the screen it waits for the touchpad of the image: until then nothing hides it', async () => {
    const { pc, move } = await open('/pc/tela');
    move();
    expect(pc()).not.toContain('switch-away');
  });

  describe.each(['/pc', '/pc/tela'])('while the phone types on %s', (url) => {
    async function type() {
      const kit = await open(url);
      const layer = () =>
        (
          kit.fixture.componentInstance as unknown as { screenLayer(): Blank | undefined }
        ).screenLayer();
      if (url === '/pc/tela')
        await vi.waitFor(() => {
          kit.fixture.detectChanges();
          expect(layer()).toBeDefined();
        });
      const typing = (on: boolean) => {
        (url === '/pc' ? kit.page.activePage! : layer()!).typing.set(on);
        kit.fixture.detectChanges();
      };
      typing(true);
      return { ...kit, typing };
    }

    it('is away, and comes back with the slide when the keyboard closes', async () => {
      const { pc, typing } = await type();
      expect(pc()).toContain('switch-away');
      expect(pc()).not.toContain('switch-at-once');
      typing(false);
      expect(pc()).not.toContain('switch-away');
      expect(pc()).not.toContain('switch-at-once');
    });

    it.each(['menuOpen', 'powerOpen', 'pcsOpen', 'shortcutsOpen', 'mediaOpen'] as const)(
      'is back at once with %s',
      async (sheet) => {
        const { fixture, page, pc } = await type();
        page[sheet].set(true);
        fixture.detectChanges();
        expect(pc()).not.toContain('switch-away');
        expect(pc()).toContain('switch-at-once');
      },
    );

    it('is back when the connection is lost', async () => {
      const { fixture, store, pc } = await type();
      store.phase.set('offline');
      fixture.detectChanges();
      expect(pc()).not.toContain('switch-away');
      expect(pc()).toContain('switch-at-once');
    });

    it('is back at once when the focus of a keyboard enters it', async () => {
      const { fixture, pc, root } = await type();
      const link = root.querySelector<HTMLElement>('.seg a')!;
      // jsdom does not tell a focus that came from a keyboard.
      vi.spyOn(link, 'matches').mockReturnValue(true);
      link.focus();
      fixture.detectChanges();
      expect(pc()).not.toContain('switch-away');
      expect(pc()).toContain('switch-at-once');
    });

    it('leaves the bottom keys as the arrow had them', async () => {
      const { fixture, root, typing } = await type();
      const arrow = () => root.querySelector<HTMLButtonElement>('.bottom .toggle')!;
      const expanded = () => arrow().getAttribute('aria-expanded');
      for (let turn = 0; turn < 2; turn++) {
        typing(false);
        arrow().click();
        fixture.detectChanges();
        const left = expanded();
        typing(true);
        typing(false);
        expect(expanded()).toBe(left);
      }
    });

    it('leaving the module puts it back', async () => {
      const { fixture, place } = await type();
      expect(place.away()).toBe(true);
      fixture.destroy();
      expect(place.away()).toBe(false);
    });
  });

  it('leaving the module puts it back', async () => {
    const { fixture, move, place } = await open();
    move();
    expect(place.away()).toBe(true);
    fixture.destroy();
    expect(place.away()).toBe(false);
  });
});
