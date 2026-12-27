import type { LivreConfig } from './livre-types';

/** As mudanças do fundo no rascunho: cada uma devolve um rascunho novo (ou o mesmo, se não há o que mudar). */

export function withWallpaperType(draft: LivreConfig, type: 'gradient' | 'photo'): LivreConfig {
  return { ...draft, wallpaper: { ...draft.wallpaper, type } };
}

/** Troca uma das duas cores do degradê (com uma cor só guardada, a segunda nasce igual à primeira) e passa a ele. */
export function withWallpaperColor(draft: LivreConfig, index: 0 | 1, color: string): LivreConfig {
  const colors = [
    draft.wallpaper.colors[0],
    draft.wallpaper.colors[1] ?? draft.wallpaper.colors[0],
  ];
  colors[index] = color;
  return { ...draft, wallpaper: { ...draft.wallpaper, type: 'gradient', colors } };
}

export function withWallpaperColors(
  draft: LivreConfig,
  first: string,
  second: string,
): LivreConfig {
  return {
    ...draft,
    wallpaper: { ...draft.wallpaper, type: 'gradient', colors: [first, second] },
  };
}

export function withWallpaperDim(draft: LivreConfig, dim: number): LivreConfig {
  return { ...draft, wallpaper: { ...draft.wallpaper, dim } };
}

/** Sem foto, o fundo volta ao degradê (o launcher faria o mesmo, e a API não aplica foto que não existe). */
export function dropPhotoWallpaper(draft: LivreConfig): LivreConfig {
  return draft.wallpaper.type === 'photo' ? withWallpaperType(draft, 'gradient') : draft;
}
