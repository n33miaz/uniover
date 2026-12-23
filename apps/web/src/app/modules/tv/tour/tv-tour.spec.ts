import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../../core/session/session-state';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { TvApi } from '../data/tv-api';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { TvPage } from '../tv-page';
import { TvHelp } from '../ui/tv-help';
import { FakeTvStore, createFakeTvStore, makeShortcut, makeTv } from '../tv-test-kit';
import { TV_TOUR } from './tv-tour';

describe('TV tour', () => {
  let store: FakeTvStore;

  const configure = () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: () => Promise.resolve(true) } },
      ],
    });
  };

  beforeEach(() => {
    localStorage.clear();
    configure();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  const user = (permissions?: readonly string[]) =>
    TestBed.inject(SessionState).setUser({
      id: 'u',
      email: 'u@example.com',
      displayName: 'U',
      ...(permissions && { role: 'guest' as const, permissions: [...permissions] }),
    });
  /** The steps whose control the screen really drew for this account. */
  const shown = async () => {
    const fixture = TestBed.createComponent(TvPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector(TV_TOUR.ready)).not.toBeNull();
    return TV_TOUR.steps.filter((s) => root.querySelector(s.anchor!)).map((s) => s.id);
  };

  it('has the four steps, each one with a control to point at', () => {
    expect(TV_TOUR.steps.map((s) => [s.title, s.text])).toEqual([
      ['Sua TV', 'Toque no nome para trocar de TV.'],
      ['Três jeitos de controlar', 'Deslize para o lado: setas, números ou toque.'],
      ['Sempre à mão', 'Volume, canal e teclado ficam aqui embaixo.'],
      ['Seus atalhos', 'Abra um app da TV com um toque.'],
    ]);
    expect(TV_TOUR.steps.every((s) => s.anchor && s.art)).toBe(true);
  });

  it('points at everything with two TVs, the three pages and shortcuts', async () => {
    user();
    const tvs = [makeTv('a', { isDefault: true }), makeTv('b')];
    store.tvs.set(tvs);
    TestBed.inject(TvSelection).setTvs(tvs);
    store.shortcuts.set([makeShortcut(1)]);
    TestBed.inject(TvPrefs).set({ showNumbers: true, showTouchpad: true });
    expect(await shown()).toEqual(['name', 'pages', 'keys', 'shortcuts']);
  });

  it('leaves out what is not true here: one TV, one page, no shortcut', async () => {
    user();
    store.shortcuts.set([]);
    expect(await shown()).toEqual(['keys']);
  });

  it('leaves out the keys and the shortcuts whose sentence is false here', async () => {
    user();
    store.shortcuts.set([makeShortcut(1)]);
    TestBed.inject(TvPrefs).set({ showChannel: false, showNumbers: true });
    expect(await shown()).toEqual(['shortcuts']);
    store.pcOff.set(true);
    expect(await shown()).toEqual([]);
  });

  it.each([
    ['only sees the TV', ['module:tv'], ['name']],
    ['only opens apps', ['module:tv', 'tv:launch'], ['name', 'shortcuts']],
    ['controls and opens no app', ['module:tv', 'tv:control'], ['name', 'keys']],
  ])('points only at what an account that %s can use', async (_, permissions, steps) => {
    user(permissions);
    const tvs = [makeTv('a', { isDefault: true }), makeTv('b')];
    store.tvs.set(tvs);
    TestBed.inject(TvSelection).setTvs(tvs);
    store.shortcuts.set([makeShortcut(1)]);
    expect(await shown()).toEqual(steps);
  });

  it.each([
    ['two guides', undefined, ['Se a internet cair', 'Ajuda para Configurar', 'Ver o Tour']],
    ['one guide', ['module:tv', 'tv:control'], ['Se a internet cair', 'Ver o Tour']],
    ['no guide', ['module:tv', 'tv:launch'], ['Ver o Tour']],
  ])('opens again from the help of an account with %s', async (_, permissions, lines) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
    const request = vi.spyOn(TestBed.inject(TourService), 'request');
    user(permissions);
    store.shortcuts.set([makeShortcut(1)]);
    const fixture = TestBed.createComponent(TvPage);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const row = (name: string) =>
      [...root.querySelectorAll<HTMLElement>('app-tv-panel .ui-row')].find(
        (el) => el.textContent?.trim() === name,
      )!;
    await settle();
    root.querySelector<HTMLElement>('button[aria-label="Mais opções"]')!.click();
    await settle();
    row('Ajuda').click();
    await settle();
    await settle();
    expect(
      [...root.querySelectorAll('app-tv-help .ui-row-title')].map((el) => el.textContent?.trim()),
    ).toEqual(lines);
    row('Ver o Tour').click();
    await settle();
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(request).toHaveBeenCalledWith(TV_TOUR);
  });

  describe('help entry', () => {
    const mount = (available: boolean, unfinished: boolean) => {
      const tours = {
        available: () => available,
        unfinished: () => unfinished,
        request: vi.fn(),
      };
      TestBed.overrideProvider(TourService, { useValue: tours });
      user();
      const fixture = TestBed.createComponent(TvHelp);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      return { tours, entry: root.querySelector<HTMLButtonElement>('button.ui-row') };
    };

    it('opens the tour again, with a dot until it is seen to the end', () => {
      const { tours, entry } = mount(true, true);
      expect(entry?.textContent?.trim()).toBe('Ver o Tour');
      expect(entry?.querySelector('.ui-dot')).not.toBeNull();
      entry!.click();
      expect(tours.request).toHaveBeenCalledWith(TV_TOUR);
    });

    it('has no dot after the tour was seen to the end', () => {
      const { entry } = mount(true, false);
      expect(entry).not.toBeNull();
      expect(entry?.querySelector('.ui-dot')).toBeNull();
    });

    it('has no entry without a tour to show', () => {
      expect(mount(false, false).entry).toBeNull();
    });
  });
});
