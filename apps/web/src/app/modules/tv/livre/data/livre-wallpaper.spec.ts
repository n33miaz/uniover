import { DEFAULT_LIVRE_CONFIG, LivreConfig } from './livre-types';
import {
  dropPhotoWallpaper,
  withWallpaperColor,
  withWallpaperColors,
  withWallpaperDim,
  withWallpaperType,
} from './livre-wallpaper';

function draft(wallpaper: Partial<LivreConfig['wallpaper']> = {}): LivreConfig {
  return {
    ...DEFAULT_LIVRE_CONFIG,
    wallpaper: { ...DEFAULT_LIVRE_CONFIG.wallpaper, ...wallpaper },
  };
}

describe('livre wallpaper edits', () => {
  it('changes the kind without touching the colors or the given draft', () => {
    const before = draft({ type: 'gradient', colors: ['#111111', '#222222'] });

    const after = withWallpaperType(before, 'photo');

    expect(after.wallpaper).toEqual({ ...before.wallpaper, type: 'photo' });
    expect(before.wallpaper.type).toBe('gradient');
  });

  it('replaces one color, going to the gradient', () => {
    const after = withWallpaperColor(
      draft({ type: 'photo', colors: ['#111111', '#222222'] }),
      0,
      '#aabbcc',
    );

    expect(after.wallpaper.type).toBe('gradient');
    expect(after.wallpaper.colors).toEqual(['#aabbcc', '#222222']);
  });

  it('repeats the only color as the second one', () => {
    const after = withWallpaperColor(draft({ colors: ['#111111'] }), 1, '#aabbcc');

    expect(after.wallpaper.colors).toEqual(['#111111', '#aabbcc']);
  });

  it('replaces both colors, going to the gradient', () => {
    const after = withWallpaperColors(draft({ type: 'photo' }), '#111111', '#222222');

    expect(after.wallpaper.type).toBe('gradient');
    expect(after.wallpaper.colors).toEqual(['#111111', '#222222']);
  });

  it('changes the dim only', () => {
    const before = draft();

    expect(withWallpaperDim(before, 0.4).wallpaper).toEqual({ ...before.wallpaper, dim: 0.4 });
  });

  it('leaves the photo for the gradient, and keeps the draft that has no photo', () => {
    const gradient = draft({ type: 'gradient' });

    expect(dropPhotoWallpaper(draft({ type: 'photo' })).wallpaper.type).toBe('gradient');
    expect(dropPhotoWallpaper(gradient)).toBe(gradient);
  });
});
