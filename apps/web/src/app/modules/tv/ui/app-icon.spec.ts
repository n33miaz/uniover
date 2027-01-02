/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { makeShortcut, pngIcon, webpIcon } from '../tv-test-kit';
import { APP_SYMBOLS, AppIconSubject } from './app-icon-source';
import { AppIcon, BLANK_RECHECKS, ICON_PIXEL_READER } from './app-icon';
import { IconPixelReader, resetIconFitCache } from './app-icon-fit';

describe('AppIcon', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<AppIcon>>;
  let host: HTMLElement;

  const show = (shortcut: AppIconSubject, lazy = false, showName = false) => {
    fixture = TestBed.createComponent(AppIcon);
    fixture.componentRef.setInput('shortcut', shortcut);
    fixture.componentRef.setInput('lazy', lazy);
    fixture.componentRef.setInput('showName', showName);
    fixture.detectChanges();
    host = fixture.nativeElement;
  };
  const update = (shortcut: AppIconSubject) => {
    fixture.componentRef.setInput('shortcut', shortcut);
    fixture.detectChanges();
  };
  const image = () => host.querySelector<HTMLImageElement>('img');
  const fallback = () => host.querySelector<HTMLElement>('.fallback');
  /** The drawing of the tile: with no picture there is always one, so the tile is never text only. */
  const symbol = () => fallback()?.querySelector('svg.symbol path')?.getAttribute('d') ?? null;

  it('draws a square icon as an image with no text of its own, from fixed dimensions', () => {
    const uri = pngIcon(96, 96);
    show(makeShortcut(1, { iconDataUri: uri }));
    const img = image()!;
    expect(img.getAttribute('src')).toBe(uri);
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(img.getAttribute('draggable')).toBe('false');
    expect(img.getAttribute('loading')).toBe('eager');
    expect([img.getAttribute('width'), img.getAttribute('height')]).toEqual(['96', '96']);
    expect(fallback()).toBeNull();
    expect(host.textContent?.trim()).toBe('');
  });

  it('keeps every tile the same square: a 16:9 banner is not given a wider tile, only the same fixed dimensions', () => {
    show(makeShortcut(1, { iconDataUri: pngIcon(320, 180) }));
    expect(host.classList.contains('wide')).toBe(false);
    expect([image()!.getAttribute('width'), image()!.getAttribute('height')]).toEqual(['96', '96']);
    show(makeShortcut(2, { iconDataUri: pngIcon(90, 160) }));
    expect([image()!.getAttribute('width'), image()!.getAttribute('height')]).toEqual(['96', '96']);
    expect(host.className).not.toContain('wide');
  });

  it('follows `lazy` both ways on the same tile, keeping its image', () => {
    const uri = pngIcon(96, 96);
    show(makeShortcut(1, { iconDataUri: uri }));
    const img = image()!;
    for (const [lazy, loading] of [
      [true, 'lazy'],
      [false, 'eager'],
    ] as const) {
      fixture.componentRef.setInput('lazy', lazy);
      fixture.detectChanges();
      expect(image()).toBe(img);
      expect(img.getAttribute('loading')).toBe(loading);
      expect(img.getAttribute('src')).toBe(uri);
    }
  });

  it('also draws a WebP', () => {
    show(makeShortcut(1, { iconDataUri: webpIcon('lossless', 128, 128) }));
    expect(image()).not.toBeNull();
  });

  it('uses the local Samsung asset when that firmware did not give an icon', () => {
    show(makeShortcut(1, { package: 'samsung.app.id3201907018807', iconDataUri: null }));
    expect(image()!.getAttribute('src')).toBe('/tv/app-icons/netflix.png');
  });

  it('loads the image late only where it is asked to (the long list in the panel)', () => {
    show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }), true);
    expect(image()!.getAttribute('loading')).toBe('lazy');
  });

  it('without an icon draws a symbol with the initial, on a color of its package, hidden from readers', () => {
    show(makeShortcut(1, { tvLabel: 'Som da Sala', package: 'com.exemplo.som' }));
    expect(image()).toBeNull();
    const tile = fallback()!;
    expect(symbol()).toBe(APP_SYMBOLS.music);
    expect(tile.textContent?.trim()).toBe('S');
    expect(tile.getAttribute('aria-hidden')).toBe('true');
    expect(tile.className).toMatch(/\bhue-[0-5]\b/);
  });

  it('with `showName`, an app without an icon has its name under the symbol: never text alone', () => {
    show(makeShortcut(1, { tvLabel: 'Band', package: 'com.exemplo.band' }), false, true);
    expect(image()).toBeNull();
    const tile = fallback()!;
    expect(tile.textContent?.trim()).toBe('Band');
    expect(tile.querySelector('.label')?.textContent?.trim()).toBe('Band');
    expect(symbol()).toBe(APP_SYMBOLS.app);
    expect(tile.firstElementChild?.matches('svg.symbol')).toBe(true);
    // O azulejo segue decorativo (o botão é quem tem o nome) e mantém a cor estável do pacote.
    expect(tile.getAttribute('aria-hidden')).toBe('true');
    expect(tile.className).toMatch(/\bhue-[0-5]\b/);
    expect(tile.classList.contains('named')).toBe(true);
  });

  it('with `showName`, a shortcut with no name of its own writes the name the app shows everywhere', () => {
    show(makeShortcut(4), false, true);
    expect(fallback()!.textContent?.trim()).toBe('Atalho 4');
  });

  it('with `showName`, a well-known brand keeps its color and writes its name, not only the mark', () => {
    show(makeShortcut(1, { tvLabel: 'VLC', package: 'org.videolan.vlc' }), false, true);
    const tile = fallback()!;
    expect(tile.textContent?.trim()).toBe('VLC');
    expect(symbol()).toBe(APP_SYMBOLS.video);
    expect(tile.classList.contains('brand')).toBe(true);
    expect(tile.style.getPropertyValue('--brand-tint')).toBe('#ff8800');
  });

  it('with `showName`, an app that has an icon keeps only the image, with no text of its own', () => {
    show(makeShortcut(1, { tvLabel: 'Band', iconDataUri: pngIcon(96, 96) }), false, true);
    expect(image()).not.toBeNull();
    expect(host.textContent?.trim()).toBe('');
  });

  it('draws the system settings app with our own glyph on the system plate, not the vendor art', () => {
    for (const pkg of ['com.android.tv.settings', 'com.android.settings', 'com.tcl.settings']) {
      show(
        makeShortcut(1, { tvLabel: 'Configurações', package: pkg, iconDataUri: pngIcon(96, 96) }),
      );
      expect(image()).toBeNull();
      expect(fallback()).toBeNull();
      expect(host.classList.contains('system')).toBe(true);
      const glyph = host.querySelector('.system-glyph path');
      expect(glyph?.getAttribute('d')).toContain('M12 8.5a3.5 3.5');
      expect(host.querySelector('.system-glyph')?.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('keeps an ordinary app on its own icon', () => {
    show(makeShortcut(1, { package: 'com.exemplo.settingsapp', iconDataUri: pngIcon(96, 96) }));
    expect(host.classList.contains('system')).toBe(false);
    expect(image()).not.toBeNull();
  });

  it('a well-known brand shows the drawing of the app, and the icon the TV sent wins over it', () => {
    show(makeShortcut(1, { tvLabel: 'Disney+', package: 'com.disney.disneyplus' }));
    expect(image()?.getAttribute('src')).toBe('/tv/app-icons/disney-plus.png');
    const sent = pngIcon(96, 96);
    update(makeShortcut(1, { package: 'com.disney.disneyplus', iconDataUri: sent }));
    expect(image()?.getAttribute('src')).toBe(sent);
  });

  it('a brand under an id nobody knew shows the drawing of the app, by the exact name the TV gives', () => {
    show(makeShortcut(1, { tvLabel: 'NETFLIX', package: 'samsung.app.id9999' }));
    expect(image()?.getAttribute('src')).toBe('/tv/app-icons/netflix.png');
    update(makeShortcut(1, { tvLabel: 'Netflix Guia', package: 'samsung.app.id9999' }));
    expect(image()).toBeNull();
    // The name the person gives is not the one of the app.
    update(makeShortcut(1, { customLabel: 'Netflix', package: 'samsung.app.id9999' }));
    expect(image()).toBeNull();
  });

  it('a well-known brand whose image fails gets a brand-like tint and its mark', () => {
    show(makeShortcut(1, { tvLabel: 'Disney+', package: 'com.disney.disneyplus' }));
    image()!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(image()).toBeNull();
    const tile = fallback()!;
    expect(tile.textContent?.trim()).toBe('D+');
    expect(symbol()).toBe(APP_SYMBOLS.video);
    expect(tile.classList.contains('brand')).toBe(true);
    expect(tile.style.getPropertyValue('--brand-tint')).toBe('#113ccf');
    expect(tile.style.getPropertyValue('--brand-ink')).toBe('#ffffff');
  });

  it('keeps the same color for the same package, whatever the name', () => {
    show(makeShortcut(1, { customLabel: 'Sala', package: 'com.exemplo.video' }));
    const first = fallback()!.className;
    update(makeShortcut(2, { customLabel: 'Cinema', package: 'com.exemplo.video' }));
    expect(fallback()!.className).toBe(first);
  });

  it('shows the position number when the name is the default "Atalho n"', () => {
    show(makeShortcut(4));
    expect(fallback()!.textContent?.trim()).toBe('4');
  });

  it('treats a missing field (a row saved before the icons existed) and null as "no icon"', () => {
    const old: Partial<ReturnType<typeof makeShortcut>> = makeShortcut(2);
    delete old.iconDataUri;
    show(old as AppIconSubject);
    expect(image()).toBeNull();
    expect(fallback()!.textContent?.trim()).toBe('2');
    update(makeShortcut(2, { iconDataUri: null }));
    expect(image()).toBeNull();
  });

  it('refuses what is not a PNG or WebP in a data URI (no network address reaches the image)', () => {
    show(makeShortcut(1, { iconDataUri: 'https://exemplo.test/icone.png' }));
    expect(image()).toBeNull();
    expect(fallback()).not.toBeNull();
  });

  it('falls back to the tile when the image fails to load, and tries again for a new icon', () => {
    const broken = pngIcon(96, 96);
    show(makeShortcut(1, { customLabel: 'Sala', iconDataUri: broken }));
    image()!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(image()).toBeNull();
    expect(symbol()).not.toBeNull();
    expect(fallback()!.textContent?.trim()).toBe('S');

    update(makeShortcut(1, { customLabel: 'Sala', iconDataUri: broken }));
    expect(image()).toBeNull();

    update(makeShortcut(1, { customLabel: 'Sala', iconDataUri: pngIcon(64, 64) }));
    expect(image()).not.toBeNull();
  });

  it('goes from the tile to the image when the icon arrives later, and back when it is taken away', () => {
    show(makeShortcut(1, { customLabel: 'Sala' }));
    expect(image()).toBeNull();
    update(makeShortcut(1, { customLabel: 'Sala', iconDataUri: pngIcon(96, 96) }));
    expect(image()).not.toBeNull();
    update(makeShortcut(1, { customLabel: 'Sala', iconDataUri: null }));
    expect(image()).toBeNull();
    expect(fallback()).not.toBeNull();
  });

  /**
   * A borda é a mesma para todo app, seja ele imagem, inicial ou desenho do sistema. O defeito que este teste guarda: o
   * desenho ganhava um contorno de 1 px (`--icon-contour`, dois `drop-shadow`) que só aparecia nos ícones com
   * transparência — uns apps brilhavam na borda do desenho, outros não, sem isso querer dizer nada —, e a reserva e o app
   * do sistema levavam um fio que as imagens não tinham. Agora o azulejo não desenha borda nenhuma: quem o coloca é que
   * dá a borda (a do botão da fileira, a da miniatura escura do TV Livre).
   */
  describe('one edge for every tile', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/app/modules/tv/ui/app-icon.css'), 'utf8');

    it('never draws a contour around the drawing of the icon', () => {
      expect(css).not.toMatch(/drop-shadow\(/);
      expect(css).not.toMatch(/var\(--icon-contour/);
      expect(css).not.toMatch(/filter:/);
    });

    it('paints no background or inner line behind the image, even with the whole logo', () => {
      const whole = css.match(/:host\(\.whole\)[^{]*\{[^}]*\}/g) ?? [];
      expect(whole.length).toBeGreaterThan(0);
      for (const rule of whole) {
        expect(rule).not.toMatch(/background/);
        expect(rule).not.toMatch(/box-shadow/);
      }
    });

    it('draws no edge of its own, and no rule keys on what the tile shows', () => {
      expect(css).not.toContain('with-image');
      expect(css).toMatch(/:host\s*\{[^}]*outline:\s*1px solid var\(--tile-edge,\s*transparent\)/);
    });
  });

  describe('fitting the icon to the tile', () => {
    /** Uma placa preta com 8 px de margem transparente (em 64): o que o CineVS traz. */
    const plate = () => {
      const data = new Uint8ClampedArray(64 * 64 * 4);
      for (let y = 8; y < 56; y++) {
        for (let x = 8; x < 56; x++) data.set([18, 18, 18, 255], (y * 64 + x) * 4);
      }
      return { data, width: 64, height: 64 };
    };
    const loaded = (el: HTMLImageElement = image()!) => {
      el.dispatchEvent(new Event('load'));
      fixture.detectChanges();
    };
    const withReader = (reader: IconPixelReader) =>
      TestBed.configureTestingModule({
        providers: [{ provide: ICON_PIXEL_READER, useValue: reader }],
      });

    /** Um quadro sem tinta nenhuma: a imagem é toda transparente, ou o navegador ainda não a desenhou. */
    const clear = () => ({ data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 });
    let frames: FrameRequestCallback[] = [];
    /** Passa um quadro de pintura: roda só o que já estava marcado para ele. */
    const nextFrame = () => {
      for (const run of frames.splice(0)) run(0);
      fixture.detectChanges();
    };

    beforeEach(() => {
      resetIconFitCache();
      frames = [];
      vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('shows a plain cover until the image has loaded, and trims the margin once it is measured', () => {
      const reader = vi.fn<IconPixelReader>(() => plate());
      withReader(reader);
      show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }));
      expect(image()!.style.transform).toBe('');
      expect(host.style.backgroundColor).toBe('');
      expect(reader).not.toHaveBeenCalled();

      loaded();
      expect(reader).toHaveBeenCalledTimes(1);
      expect(image()!.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
      expect(host.style.backgroundColor).toBe('');
    });

    it('with `whole`, shows the entire logo with no trim, and goes back to the trimmed one when off', () => {
      withReader(() => plate());
      show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }));
      loaded();
      fixture.componentRef.setInput('whole', true);
      fixture.detectChanges();
      expect(host.classList.contains('whole')).toBe(true);
      expect(image()!.style.transform).toBe('');
      fixture.componentRef.setInput('whole', false);
      fixture.detectChanges();
      expect(host.classList.contains('whole')).toBe(false);
      expect(image()!.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
    });

    it('shows a long image in full when its drawing does not fit the middle square', () => {
      const data = new Uint8ClampedArray(114 * 64 * 4);
      for (let i = 0; i < 114 * 64; i++) data.set([30, 120, 200, 255], i * 4);
      for (let y = 24; y < 40; y++) {
        for (let x = 8; x < 106; x++) data.set([255, 255, 255, 255], (y * 114 + x) * 4);
      }
      withReader(() => ({ data, width: 114, height: 64 }));
      show(makeShortcut(1, { iconDataUri: pngIcon(114, 64) }));
      expect(host.classList.contains('whole')).toBe(false);
      loaded();
      expect(host.classList.contains('whole')).toBe(true);
      expect(host.style.getPropertyValue('--tile-pad')).toBe('0px');
      expect(image()!.style.transform).toBe('');
    });

    it('with `whole`, the letter tile and the system app stay as they are', () => {
      show(makeShortcut(1, { customLabel: 'Sala', iconDataUri: null }));
      fixture.componentRef.setInput('whole', true);
      fixture.detectChanges();
      expect(fallback()).not.toBeNull();
      expect(host.classList.contains('whole')).toBe(false);
    });

    it('never leaves an empty tile: an image with no ink at all gives way to the initial of the app', () => {
      const reader = vi.fn<IconPixelReader>(clear);
      withReader(reader);
      show(makeShortcut(1, { customLabel: 'Sala', iconDataUri: pngIcon(96, 96) }));
      expect(image()).not.toBeNull();
      loaded();
      for (let frame = 0; frame < BLANK_RECHECKS; frame++) {
        expect(image()).not.toBeNull();
        nextFrame();
      }
      nextFrame();
      expect(reader).toHaveBeenCalledTimes(1 + BLANK_RECHECKS);
      expect(image()).toBeNull();
      expect(symbol()).not.toBeNull();
      expect(fallback()!.textContent?.trim()).toBe('S');
      expect(fallback()!.className).toMatch(/\bhue-[0-5]\b/);
    });

    it('keeps an icon whose first reading comes back empty before the browser has drawn it', () => {
      const reader = vi.fn<IconPixelReader>(() => plate()).mockImplementationOnce(clear);
      withReader(reader);
      show(makeShortcut(1, { customLabel: 'Sala', iconDataUri: pngIcon(96, 96) }));
      loaded();
      expect(fallback()).toBeNull();
      expect(image()!.style.transform).toBe('');

      nextFrame();
      expect(fallback()).toBeNull();
      expect(image()!.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
      nextFrame();
      expect(reader).toHaveBeenCalledTimes(2);
    });

    it('measures an icon once: the same icon in another tile comes already trimmed, with no new reading', () => {
      const reader = vi.fn<IconPixelReader>(() => plate());
      withReader(reader);
      const uri = pngIcon(96, 96);
      show(makeShortcut(1, { iconDataUri: uri }));
      loaded();
      const first = fixture;

      show(makeShortcut(2, { iconDataUri: uri }));
      expect(image()!.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
      loaded();
      expect(reader).toHaveBeenCalledTimes(1);
      expect(first).not.toBe(fixture);
    });

    it('trims both tiles that load the same new icon at the same time, with a single reading', () => {
      const reader = vi.fn<IconPixelReader>(() => plate());
      withReader(reader);
      const uri = pngIcon(128, 128);
      show(makeShortcut(1, { iconDataUri: uri }));
      const firstImage = image()!;
      const firstHost = host;
      const firstFixture = fixture;
      show(makeShortcut(2, { iconDataUri: uri }));
      loaded(firstImage);
      firstFixture.detectChanges();
      loaded();
      expect(reader).toHaveBeenCalledTimes(1);
      expect(firstImage.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
      expect(image()!.style.transform).toBe('scale(1.333) translate(-12.5%, -12.5%)');
      expect(firstHost.style.backgroundColor).toBe('');
    });

    it('measures a new icon of the same app again, and goes back to a plain cover while it loads', () => {
      const reader = vi.fn<IconPixelReader>(() => plate());
      withReader(reader);
      show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }));
      loaded();
      update(makeShortcut(1, { iconDataUri: pngIcon(192, 192) }));
      expect(image()!.style.transform).toBe('');
      loaded();
      expect(reader).toHaveBeenCalledTimes(2);
    });

    it('stays a plain cover, without error, when there is no canvas to read the pixels from', () => {
      const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }));
      Object.defineProperty(image()!, 'naturalWidth', { value: 96 });
      Object.defineProperty(image()!, 'naturalHeight', { value: 96 });
      expect(() => loaded()).not.toThrow();
      expect(image()!.style.transform).toBe('');
      expect(host.style.backgroundColor).toBe('');
      expect(fallback()).toBeNull();
      getContext.mockRestore();
    });

    it('stays a plain cover when the reading fails or throws, and does not try again for the same icon', () => {
      const reader = vi.fn<IconPixelReader>(() => {
        throw new Error('negado');
      });
      withReader(reader);
      const uri = pngIcon(96, 96);
      show(makeShortcut(1, { iconDataUri: uri }));
      expect(() => loaded()).not.toThrow();
      expect(image()!.style.transform).toBe('');
      show(makeShortcut(2, { iconDataUri: uri }));
      loaded();
      expect(reader).toHaveBeenCalledTimes(1);
      expect(image()!.style.transform).toBe('');
    });

    it('neither trims nor paints behind an icon with nothing to trim', () => {
      withReader(() => {
        const data = new Uint8ClampedArray(64 * 64 * 4);
        for (let at = 0; at < data.length; at += 4) data.set([200, 60, 40, 255], at);
        return { data, width: 64, height: 64 };
      });
      show(makeShortcut(1, { iconDataUri: pngIcon(96, 96) }));
      loaded();
      expect(image()!.style.transform).toBe('');
      expect(host.style.backgroundColor).toBe('');
    });

    it('keeps the letter tile unchanged, with no background of its own', () => {
      show(makeShortcut(1, { customLabel: 'Sala' }));
      expect(fallback()).not.toBeNull();
      expect(host.style.backgroundColor).toBe('');
    });
  });
});
