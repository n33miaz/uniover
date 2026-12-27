import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TvLivreStore } from '../data/livre-store';
import { DEFAULT_LIVRE_CONFIG, LivreConfig } from '../data/livre-types';
import { LivreBackgroundTab } from './livre-background-tab';

const withWallpaper = (wallpaper: Partial<LivreConfig['wallpaper']>): LivreConfig => ({
  ...DEFAULT_LIVRE_CONFIG,
  wallpaper: { ...DEFAULT_LIVRE_CONFIG.wallpaper, ...wallpaper },
});

describe('LivreBackgroundTab', () => {
  const createStore = () => ({
    draft: signal<LivreConfig | null>(DEFAULT_LIVRE_CONFIG),
    view: signal({ hasPhoto: false }),
    preview: signal([]),
    photoUrl: signal<string | null>(null),
    launcherExtras: signal(false),
    canUse: signal(true),
    busy: signal<string | null>(null),
    setWallpaperType: vi.fn(),
    setColor: vi.fn(),
    setColors: vi.fn(),
    setDim: vi.fn(),
    choosePhoto: vi.fn().mockResolvedValue(true),
    removePhoto: vi.fn(),
  });
  let store: ReturnType<typeof createStore>;
  let fixture: ComponentFixture<LivreBackgroundTab>;
  let el: HTMLElement;

  beforeEach(() => {
    store = createStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvLivreStore, useValue: store }] });
  });

  async function render(draft: LivreConfig | null = DEFAULT_LIVRE_CONFIG): Promise<void> {
    store.draft.set(draft);
    fixture = TestBed.createComponent(LivreBackgroundTab);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  const qa = <T extends Element = HTMLInputElement>(selector: string) => [
    ...el.querySelectorAll<T>(selector),
  ];
  const kind = (label: string) =>
    qa<HTMLElement>('.kind')
      .find((item) => item.textContent?.trim() === label)!
      .querySelector('input')!;
  const removeButton = () => el.querySelector<HTMLButtonElement>('button.ui-btn');
  const fileInput = () => el.querySelector<HTMLInputElement>('input[type="file"]')!;

  /** Like the browser: the list of files goes empty when the value is cleared. */
  function pick(files: File[]): void {
    const input = fileInput();
    let chosen = files;
    Object.defineProperty(input, 'files', { configurable: true, get: () => chosen });
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => (chosen.length > 0 ? 'C:\\fakepath\\photo' : ''),
      set: () => (chosen = []),
    });
    input.dispatchEvent(new Event('change'));
  }

  it('draws nothing while there is no draft', async () => {
    await render(null);
    expect(el.children).toHaveLength(0);
  });

  it('asks for the other kind of background, in both directions', async () => {
    await render();
    expect(kind('Degradê').checked).toBe(true);
    kind('Foto').click();
    expect(store.setWallpaperType).toHaveBeenLastCalledWith('photo');

    store.draft.set(withWallpaper({ type: 'photo' }));
    await fixture.whenStable();
    expect(kind('Foto').checked).toBe(true);
    kind('Degradê').click();
    expect(store.setWallpaperType).toHaveBeenLastCalledWith('gradient');
  });

  it('changes the end color without touching the start one', async () => {
    await render();
    const end = qa('input[type="color"]')[1];
    end.value = '#00ff00';
    end.dispatchEvent(new Event('input'));
    expect(store.setColor.mock.calls).toEqual([[1, '#00ff00']]);
  });

  it('shows a single color at both ends', async () => {
    await render(withWallpaper({ type: 'solid', colors: ['#123456'] }));
    expect(qa('input[type="color"]').map((input) => input.value)).toEqual(['#123456', '#123456']);
  });

  it('marks no combination as chosen when the colors are of the person', async () => {
    await render(withWallpaper({ colors: ['#123456', '#654321'] }));
    expect(qa('.preset').length).toBeGreaterThan(0);
    expect(el.querySelector('.preset[aria-pressed="true"]')).toBeNull();
  });

  it('gives every combination a name of its own for the screen reader', async () => {
    await render();
    const names = qa('.preset').map((preset) => preset.getAttribute('aria-label'));
    expect(names).toContain('Cores Oceano');
    expect(new Set(names).size).toBe(names.length);
  });

  it('removes the photo, and hides the dimming when there is none', async () => {
    store.view.set({ hasPhoto: true });
    await render(withWallpaper({ type: 'photo', dim: 0.35 }));
    expect(el.querySelector('output')!.textContent).toBe('35%');
    removeButton()!.click();
    expect(store.removePhoto).toHaveBeenCalledTimes(1);

    store.view.set({ hasPhoto: false });
    await fixture.whenStable();
    expect(removeButton()).toBeNull();
    expect(el.querySelector('#livre-dim')).toBeNull();
  });

  it('dims the photo by the fraction of the percentage chosen', async () => {
    store.view.set({ hasPhoto: true });
    await render(withWallpaper({ type: 'photo', dim: 0 }));
    const dim = el.querySelector<HTMLInputElement>('#livre-dim')!;
    dim.value = '35';
    dim.dispatchEvent(new Event('input'));
    expect(store.setDim).toHaveBeenCalledWith(0.35);
  });

  it('lets the same photo be chosen again after a refusal', async () => {
    store.choosePhoto.mockResolvedValue(false);
    await render(withWallpaper({ type: 'photo' }));
    const photo = new File(['x'], 'photo.png');
    pick([photo]);
    expect(store.choosePhoto).toHaveBeenCalledWith(photo);
    expect(fileInput().value).toBe('');
  });

  it('sends nothing when the person leaves the picker without a photo', async () => {
    await render(withWallpaper({ type: 'photo' }));
    pick([]);
    expect(store.choosePhoto).not.toHaveBeenCalled();
  });

  describe.each([
    ['the TV cannot be used', () => store.canUse.set(false)],
    ['another action is running', () => store.busy.set('apply')],
  ])('while %s', (_reason, block) => {
    it.each(['gradient', 'photo'] as const)('locks every control of the %s', async (type) => {
      store.view.set({ hasPhoto: true });
      await render(withWallpaper({ type }));
      const controls = () => qa<HTMLInputElement | HTMLButtonElement>('input, button');
      expect(controls().some((control) => control.disabled)).toBe(false);

      block();
      await fixture.whenStable();
      expect(controls().every((control) => control.disabled)).toBe(true);
    });
  });
});
