import { Component, type Provider, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AppShell } from '../../../core/layout/app-shell';
import { SessionState } from '../../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_CAPABILITY, PC_POWER_V2_CAPABILITY } from '../data/pc-types';
import { PcScreenAccess } from '../data/screen-access';
import { MousePage } from '../pages/mouse.page';
import { PcPage } from '../pc-page';
import { type FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PC_BOTTOM_KEYS } from '../ui/pc-bottom-keys';
import { PC_TOUR } from './pc-tour';

@Component({ template: '' })
class Blank {}

const EVERYTHING = [PC_CLIPBOARD_CAPABILITY, PC_POWER_V2_CAPABILITY];

describe('PC tour', () => {
  let store: FakePcStore;

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    store.capabilities.set(EVERYTHING);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  /** The control as the person sees it: the header, the switch and the keys of the module around the real mouse page. */
  async function open(
    url = '/pc',
    screen: { allowed?: boolean; touch?: boolean } = {},
    providers: Provider[] = [],
  ) {
    const { allowed = true, touch = allowed } = screen;
    const access = {
      allowed: signal(allowed),
      accountCanView: signal(allowed),
      touch: signal(touch),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'pc',
            component: PcPage,
            children: [
              { path: '', pathMatch: 'full', component: MousePage },
              { path: 'tela', component: Blank },
              { path: 'energia', component: Blank },
            ],
          },
        ]),
        { provide: PcStore, useValue: store },
        { provide: PcScreenAccess, useValue: access },
        ...providers,
      ],
    });
    TestBed.inject(SessionState).setUser({ id: 'u', email: 'u@example.com', displayName: 'U' });
    const harness = await RouterTestingHarness.create(url);
    const root = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      harness.detectChanges();
      await harness.fixture.whenStable();
      harness.detectChanges();
    };
    await settle();
    return { root, settle };
  }

  const ready = (root: HTMLElement) => root.querySelector(PC_TOUR.ready) !== null;
  /** The steps whose control the screen really drew. */
  const shown = (root: HTMLElement) =>
    PC_TOUR.steps.filter((step) => root.querySelector(step.anchor!)).map((step) => step.id);

  it('has four steps, each one with a control to point at', () => {
    expect(PC_TOUR.steps.map((step) => [step.title, step.text])).toEqual([
      ['A tela é o mouse', 'Arraste para mover. Um toque clica, dois dedos rolam.'],
      ['Mouse ou Tela', 'Em Tela você vê o PC e toca direto nele.'],
      ['Teclado, setas, atalhos, mídia e transferência', 'Abrem por cima, sem sair daqui.'],
      ['Energia do PC', 'Desligue ou reinicie o PC daqui.'],
    ]);
    expect(PC_TOUR.steps.every((step) => step.anchor && step.art)).toBe(true);
  });

  it('points at everything on a PC that offers it all', async () => {
    const { root } = await open();
    expect(ready(root)).toBe(true);
    expect(shown(root)).toEqual(['pad', 'switch', 'keys', 'power']);
  });

  it.each([
    ['the account sees no screen', { allowed: false }, EVERYTHING, ['pad', 'keys', 'power']],
    ['the PC takes no touch on it', { touch: false }, EVERYTHING, ['pad', 'keys', 'power']],
    ['the PC has no clipboard', {}, [PC_POWER_V2_CAPABILITY], ['pad', 'switch', 'power']],
    ['the PC cannot restart', {}, [PC_CLIPBOARD_CAPABILITY], ['pad', 'switch', 'keys']],
  ])('leaves out the step that is false when %s', async (_, screen, capabilities, steps) => {
    store.capabilities.set(capabilities);
    const { root } = await open('/pc', screen);
    expect(shown(root)).toEqual(steps);
  });

  it.each(['/pc/tela', '/pc/energia'])('is not ready on %s: it explains the mouse', async (url) => {
    const { root } = await open(url);
    expect(ready(root)).toBe(false);
  });

  it('waits while the PC is out of reach, a button is held on it or the person types', async () => {
    const { root, settle } = await open();
    store.dragging.set(true);
    await settle();
    expect(ready(root)).toBe(false);
    store.dragging.set(false);
    await settle();
    expect(ready(root)).toBe(true);

    root.querySelector<HTMLButtonElement>('.bottom [data-key="keyboard"]')!.click();
    await settle();
    expect(root.querySelector('app-pc-mouse-page[data-typing]')).not.toBeNull();
    expect(ready(root)).toBe(false);

    store.phase.set('offline');
    await settle();
    expect(ready(root)).toBe(false);
    expect(shown(root)).toEqual([]);
  });

  it('is brought by the shell only on arriving at the PC', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: '',
            component: AppShell,
            children: [
              { path: '', pathMatch: 'full', component: Blank },
              { path: 'pc', component: Blank },
            ],
          },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create('/');
    const visit = vi.spyOn(TestBed.inject(TourService), 'visit');
    await harness.navigateByUrl('/pc');
    await vi.waitFor(() => expect(visit).toHaveBeenLastCalledWith(PC_TOUR));
    await harness.navigateByUrl('/');
    await vi.waitFor(() => expect(visit).toHaveBeenLastCalledWith(null));
  });

  describe('menu entry', () => {
    type Screen = Awaited<ReturnType<typeof open>>;
    const openMenu = async ({ root, settle }: Screen) => {
      root.querySelector<HTMLElement>('button[aria-label="Mais opções"]')!.click();
      await settle();
    };
    const lines = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLButtonElement>('.menu button')].map((line) => ({
        line,
        name: line.textContent!.trim(),
      }));
    const entry = (root: HTMLElement) =>
      lines(root).find(({ name }) => name === 'Ver o Tour')?.line ?? null;
    const request = () =>
      vi.spyOn(TestBed.inject(TourService), 'request').mockReturnValue(undefined);

    it('comes right after the gestures, and closes the menu to open the tour again', async () => {
      const screen = await open();
      const asked = request();
      await openMenu(screen);
      const names = lines(screen.root).map(({ name }) => name);
      expect(names.slice(0, 2)).toEqual(['Gestos', 'Ver o Tour']);
      entry(screen.root)!.click();
      await screen.settle();
      expect(screen.root.querySelector('.menu')).toBeNull();
      expect(asked).toHaveBeenCalledExactlyOnceWith(PC_TOUR);
      expect(TestBed.inject(Router).url).toBe('/pc');
    });

    it('keeps its place when the bar carries the gestures', async () => {
      const screen = await open('/pc', {}, [
        { provide: PC_BOTTOM_KEYS, useValue: ['keyboard', 'shortcuts', 'media', 'gestures'] },
      ]);
      await openMenu(screen);
      const names = lines(screen.root).map(({ name }) => name);
      expect(names.slice(0, 2)).toEqual(['Área de Transferência', 'Ver o Tour']);
    });

    it('goes to the mouse first when asked from the screen', async () => {
      const screen = await open('/pc/tela');
      const asked = request();
      await openMenu(screen);
      entry(screen.root)!.click();
      await screen.settle();
      expect(asked).toHaveBeenCalledExactlyOnceWith(PC_TOUR);
      expect(TestBed.inject(Router).url).toBe('/pc');
      expect(ready(screen.root)).toBe(true);
    });

    it('has a dot until the tour is seen to the end', async () => {
      const screen = await open();
      const unfinished = vi
        .spyOn(TestBed.inject(TourService), 'unfinished')
        .mockImplementation((tour) => tour === PC_TOUR);
      await openMenu(screen);
      expect(entry(screen.root)!.classList).toContain('fresh');
      unfinished.mockReturnValue(false);
      entry(screen.root)!.click();
      await screen.settle();
      await openMenu(screen);
      expect(entry(screen.root)!.classList).not.toContain('fresh');
    });

    it('is not there without a PC to explain, nor with the tours switched off', async () => {
      const screen = await open();
      store.phase.set('offline');
      await screen.settle();
      await openMenu(screen);
      expect(lines(screen.root).length).toBeGreaterThan(0);
      expect(entry(screen.root)).toBeNull();

      TestBed.resetTestingModule();
      store.phase.set('ready');
      const off = await open('/pc', {}, [
        { provide: TOUR_CONFIG, useValue: { ...DEFAULT_TOUR_CONFIG, enabled: false } },
      ]);
      await openMenu(off);
      expect(lines(off.root).length).toBeGreaterThan(0);
      expect(entry(off.root)).toBeNull();
    });
  });
});
