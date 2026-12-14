import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from '../data/tv-access';
import { TvPrefs } from '../data/tv-prefs';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { BottomKeys, TV_KEY_ICONS, TV_VOLUME_DASHES, TvKeyIcons } from './bottom-keys';

describe('BottomKeys', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<BottomKeys>>;
  let root: HTMLElement;

  beforeEach(() => {
    store = createFakeTvStore();
    store.tvs.set([makeTv('a'), makeTv('b')]);
    store.state.set({ ...store.state()!, app: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(false), control: signal(true) },
        },
      ],
    });
    fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  const button = (label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it('disables the settings gear when the remote cannot send', () => {
    expect(button('Configurações da TV').disabled).toBe(false);
    store.canSend.set(false);
    fixture.detectChanges();
    expect(button('Configurações da TV').disabled).toBe(true);
  });

  it('resets mute when the selected TV changes even if both report no app', async () => {
    button('Mudo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Mudo').getAttribute('aria-pressed')).toBe('true');

    store.selectTv('b');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Mudo').getAttribute('aria-pressed')).toBe('false');
  });

  const level = () => root.querySelector<HTMLElement>('.level[role="img"]')!;

  it('enters the new volume number from the side it moved to', () => {
    // The first reading just appears.
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBeNull();
    store.state.set({ ...store.state()!, volume: 10 });
    fixture.detectChanges();

    store.state.set({ ...store.state()!, volume: 11 });
    fixture.detectChanges();
    expect(level().querySelector('strong')?.textContent?.trim()).toBe('11');
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBe('up');

    store.state.set({ ...store.state()!, volume: 9 });
    fixture.detectChanges();
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBe('down');
  });

  it('shows the dashes of the TV kind when this TV never had a reading', () => {
    TestBed.resetTestingModule();
    store = createFakeTvStore();
    store.tvs.set([makeTv('s', { kind: 'samsung' })]);
    store.state.set({ ...store.state()!, volume: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(false), control: signal(true) },
        },
        { provide: TV_VOLUME_DASHES, useValue: { byKind: { samsung: 1 }, fallback: 3 } },
      ],
    });
    fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    root = fixture.nativeElement;
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('–');
    expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');

    store.tvs.set([makeTv('x', { kind: null })]);
    fixture.detectChanges();
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('–––');
  });

  it('keeps the dashes without a reading instead of showing the steps pressed', () => {
    store.state.set({ ...store.state()!, volume: null });
    store.volumeNudge.set(2);
    fixture.detectChanges();
    expect(level().textContent).not.toContain('+2');
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('––');
    expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');
  });

  it('gives the volume plus the same press animation as the minus', () => {
    const plus = button('Aumentar o volume').getAttribute('data-fx');
    expect(plus).toBe(button('Diminuir o volume').getAttribute('data-fx'));
    expect(plus).toBe('minus');
  });

  it('wiggles the back key icon, not the previous key one', () => {
    expect(button('Voltar').querySelector('app-tv-icon')!.classList).toContain('wiggle');
    expect(button('Anterior').querySelector('app-tv-icon')!.classList).not.toContain('wiggle');
  });

  it('fills the inside of the home, gear and mute icons while the key is lit', () => {
    for (const label of ['Início da TV', 'Configurações da TV', 'Mudo']) {
      expect(button(label).querySelector('svg path.inner'), label).not.toBeNull();
    }
    expect(button('Voltar').querySelector('svg path.inner')).toBeNull();

    const home = button('Início da TV');
    home.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
    fixture.detectChanges();
    expect(home.querySelector('app-tv-icon')!.classList).toContain('lit');
  });
});

describe('BottomKeys key look', () => {
  function setup(icons?: TvKeyIcons) {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(false), control: signal(true) },
        },
        ...(icons ? [{ provide: TV_KEY_ICONS, useValue: icons }] : []),
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const icon = (label: string, extra = '') =>
      root.querySelector(`button[aria-label="${label}"] app-tv-icon${extra}`)!;
    return { fixture, root, icon };
  }

  it("keeps today's home, back and gear drawings by default", () => {
    const { icon } = setup();
    const inner = (label: string) => icon(label).querySelector('path:not(.inner)')!;
    expect(inner('Início da TV').getAttribute('d')).toMatch(/^M4 10\.5L12 4l8 6\.5/);
    expect(inner('Voltar').getAttribute('d')).toMatch(/^M9 14L4\.5 9\.5/);
    expect(inner('Configurações da TV').getAttribute('d')).toMatch(/^M12 2\.75/);
  });

  it('draws the home, back and gear options chosen in the parameter', () => {
    const { icon } = setup({ home: 'home-a1', back: 'back-5', gear: 'gear-2' });
    expect(icon('Início da TV').querySelector('path:not(.inner)')!.getAttribute('d')).toContain(
      'M2.5 11.2L10.9 4.3',
    );
    // The rounded triangle fills while lit, like the media keys.
    expect(icon('Voltar').querySelector('path.inner')).not.toBeNull();
    expect(icon('Voltar').classList).toContain('wiggle');
    expect(icon('Configurações da TV').querySelector('path.inner')).not.toBeNull();
  });

  it('fills the speaker inside the mute key while mute is on', async () => {
    const { fixture, root, icon } = setup();
    const muted = () => icon('Mudo', '.state.on');
    expect(muted().classList).not.toContain('filled');
    root.querySelector<HTMLButtonElement>('button[aria-label="Mudo"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(muted().classList).toContain('filled');
    expect(muted().querySelector('path.inner')).not.toBeNull();
    // The speaker shown while mute is off stays an outline.
    expect(icon('Mudo', '.state.off').classList).not.toContain('filled');
  });

  it('crops the pill end icons to their drawing on the side pills only', () => {
    const { fixture, icon } = setup();
    expect((icon('Aumentar o volume') as HTMLElement).style.marginBlock).toBe(
      '-0.3125em -0.3125em',
    );
    expect((icon('Próximo canal') as HTMLElement).style.marginBlock).toBe('-0.53125em -0.59375em');
    TestBed.inject(TvPrefs).set({ pillLayout: 'row' });
    fixture.detectChanges();
    expect((icon('Aumentar o volume') as HTMLElement).style.marginBlock).toBe('');
  });
});

describe('BottomKeys keyboard key', () => {
  it('stays highlighted while the keyboard panel keeps the remote inert', async () => {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(true), control: signal(true) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    const host: HTMLElement = fixture.nativeElement;
    // Stands in for the TV page: opening the panel makes the remote inert.
    fixture.componentInstance.openKeyboard.subscribe(() => host.setAttribute('inert', ''));
    fixture.detectChanges();
    const keyboard = host.querySelector<HTMLButtonElement>('button[aria-label="Teclado"]')!;
    expect(keyboard.getAttribute('aria-expanded')).toBe('false');

    keyboard.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(keyboard.classList).toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('true');

    host.removeAttribute('inert');
    await Promise.resolve();
    fixture.detectChanges();
    expect(keyboard.classList).not.toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('false');
  });

  function keyboardSetup() {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(true), control: signal(true) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    const host: HTMLElement = fixture.nativeElement;
    const page = host.parentElement!;
    fixture.detectChanges();
    const keyboard = host.querySelector<HTMLButtonElement>('button[aria-label="Teclado"]')!;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, host, page, keyboard, settle };
  }

  it('drops the highlight when the panel closes while the remote itself is also inert', async () => {
    const { fixture, host, page, keyboard, settle } = keyboardSetup();
    // The panel makes the page around the remote inert.
    fixture.componentInstance.openKeyboard.subscribe(() => page.setAttribute('inert', ''));
    keyboard.click();
    await settle();
    expect(keyboard.classList).toContain('open');

    // The PC goes off while the panel is open: the remote itself becomes inert too.
    host.setAttribute('inert', '');
    await Promise.resolve();
    page.removeAttribute('inert');
    await Promise.resolve();
    fixture.detectChanges();
    expect(keyboard.classList).not.toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('false');
    host.removeAttribute('inert');
  });

  it('keeps the highlight when another element changes inert before the panel renders', async () => {
    const { fixture, host, page, keyboard, settle } = keyboardSetup();
    const other = page.ownerDocument.createElement('div');
    page.ownerDocument.body.append(other);
    fixture.componentInstance.openKeyboard.subscribe(() => other.toggleAttribute('inert'));
    keyboard.click();
    // A mutation elsewhere lands first; the panel makes the remote inert on the next render.
    await Promise.resolve();
    host.setAttribute('inert', '');
    await settle();
    expect(keyboard.classList).toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('true');
    host.removeAttribute('inert');
    other.remove();
  });

  it('drops the highlight when the panel does not open', async () => {
    const store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(true), control: signal(true) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    const keyboard = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Teclado"]',
    )!;
    keyboard.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(keyboard.classList).not.toContain('open');
  });
});

describe('BottomKeys settings gear', () => {
  function setup(kind: 'android' | 'samsung' | 'roku' | null) {
    const store = createFakeTvStore();
    store.tvs.set([makeTv('t', { kind, capabilities: ['tv.remote'] })]);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(false), text: signal(false), control: signal(true) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    const gear = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Configurações da TV"]',
    )!;
    return { store, gear };
  }

  it('sends Menu where Menu opens the TV settings', () => {
    const { store, gear } = setup('samsung');
    expect(gear.disabled).toBe(false);
    gear.click();
    expect(store.sendKey).toHaveBeenCalledWith('MENU');
  });

  it('stays off on a Roku, where Menu is the options key and opens something else', () => {
    const { store, gear } = setup('roku');
    expect(gear.disabled).toBe(true);
    expect(gear.classList).toContain('off');
    gear.click();
    expect(store.sendKey).not.toHaveBeenCalled();
  });
});
