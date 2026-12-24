import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from '../data/tv-access';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { BottomKeys, TV_KEY_ICONS, TV_VOLUME_DASHES, TvKeyIcons } from './bottom-keys';
import { TV_QUICK_LIGHT, TvQuickLight } from './quick-light';
import { TvIcon } from '../../../shared/ui/tv-icon';

describe('BottomKeys', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<BottomKeys>>;
  let root: HTMLElement;

  const text = signal(false);

  beforeEach(() => {
    text.set(false);
    store = createFakeTvStore();
    store.tvs.set([makeTv('a'), makeTv('b')]);
    store.state.set({ ...store.state()!, app: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text, inputs: signal(true), control: signal(true) },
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

  it('keeps the inputs between mute and the keyboard, and with no keyboard too', () => {
    const row = () =>
      [...root.querySelectorAll('.aux-row button')].map((el) => el.getAttribute('aria-label'));
    expect(row()).toEqual(['Mudo', 'Entradas: abrir o menu da TV']);
    text.set(true);
    fixture.detectChanges();
    expect(row()).toEqual(['Mudo', 'Entradas: abrir o menu da TV', 'Teclado']);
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
          useValue: { settings: signal(true), text, inputs: signal(true), control: signal(true) },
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

  it('keeps the dashes without a reading', () => {
    store.state.set({ ...store.state()!, volume: null });
    fixture.detectChanges();
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('––');
    expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');
  });

  it('says in one sentence why there is no number, and only then', () => {
    expect(level().getAttribute('title')).toBeNull();
    store.state.set({ ...store.state()!, volume: null });
    fixture.detectChanges();
    expect(level().getAttribute('title')).toBe('A TV não informou o volume.');
  });

  describe('a number the keys do not move', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const shown = () => level().textContent!.trim();
    const told = (volume: number) => {
      store.state.set({ ...store.state()!, volume });
      fixture.detectChanges();
    };
    /** One round: the taps, and the time the TV takes to tell what they did. */
    const tap = async (...labels: string[]) => {
      for (const label of labels) {
        button(label).click();
        await vi.advanceTimersByTimeAsync(10);
      }
      await vi.advanceTimersByTimeAsync(4_000);
      fixture.detectChanges();
    };
    const UP = 'Aumentar o volume';
    const DOWN = 'Diminuir o volume';

    it('gives its place to the dashes, and comes back when the TV tells another one', async () => {
      told(30);
      await tap(UP);
      await tap(UP);
      expect(shown()).toBe('30');
      await tap(UP);
      expect(shown()).toBe('––');
      told(31);
      expect(shown()).toBe('31');
    });

    it('stays while it moves, at the ends of the scale and when the taps cancel each other', async () => {
      told(30);
      await tap(UP, DOWN);
      await tap(UP, DOWN);
      await tap(UP, DOWN);
      expect(shown()).toBe('30');
      told(100);
      for (let i = 0; i < 4; i++) await tap(UP);
      expect(shown()).toBe('100');
      told(0);
      for (let i = 0; i < 4; i++) await tap(DOWN);
      expect(shown()).toBe('0');
    });

    it('is of one TV only', async () => {
      told(30);
      for (let i = 0; i < 3; i++) await tap(UP);
      expect(shown()).toBe('––');
      store.selectTv('b');
      told(30);
      expect(shown()).toBe('30');
    });
  });

  it('gives the volume plus the same press animation as the minus', () => {
    const plus = button('Aumentar o volume').getAttribute('data-fx');
    expect(plus).toBe(button('Diminuir o volume').getAttribute('data-fx'));
    expect(plus).toBe('minus');
  });

  it('writes only the number on the volume pill and CH on the channel pill', () => {
    store.state.set({ ...store.state()!, volume: 23 });
    fixture.detectChanges();
    const labels = [...root.querySelectorAll('.pill .level')].map((el) => el.textContent?.trim());
    expect(labels).toEqual(['23', 'CH']);
    expect(level().getAttribute('aria-label')).toBe('Volume 23');
  });

  it('draws the sound waves with mute off and the cross with mute on', async () => {
    const shown = (state: string) =>
      button('Mudo').querySelector(`.state.${state} path:not(.inner)`)!.getAttribute('d');
    expect(button('Mudo').classList).not.toContain('active');
    expect(shown('off')).toContain('a4 4 0 0 1 0 5.4');
    button('Mudo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Mudo').classList).toContain('active');
    expect(button('Mudo').getAttribute('aria-pressed')).toBe('true');
    expect(shown('on')).toContain('M16 9.5l4.5 5 M20.5 9.5l-4.5 5');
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

describe('BottomKeys pill light', () => {
  const PILL_KEYS = ['Aumentar o volume', 'Diminuir o volume', 'Próximo canal', 'Canal anterior'];

  function setup(light?: TvQuickLight): HTMLElement {
    const store = createFakeTvStore();
    store.tvs.set([makeTv('a')]);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: {
            settings: signal(true),
            text: signal(true),
            inputs: signal(true),
            control: signal(true),
          },
        },
        ...(light ? [{ provide: TV_QUICK_LIGHT, useValue: light }] : []),
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    flush = () => fixture.detectChanges();
    return fixture.nativeElement;
  }
  let flush: () => void;
  const key = (root: HTMLElement, label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(PILL_KEYS)('holds %s 60 ms after release and fades it over 180 ms', (label) => {
    const button = key(setup(), label);
    button.click();
    flush();
    expect(button.style.getPropertyValue('--press-fade-ms')).toBe('180ms');
    vi.advanceTimersByTime(59);
    flush();
    expect(button.classList).toContain('lit');
    vi.advanceTimersByTime(1);
    flush();
    expect(button.classList).not.toContain('lit');
  });

  it('takes every time of both pills from the shared quick light', () => {
    const root = setup({ showMs: 11, growMs: 22, holdMs: 33, fadeMs: 44 });
    const pills = [...root.querySelectorAll<HTMLElement>('.pill')];
    expect(pills).toHaveLength(2);
    for (const pill of pills) {
      expect(pill.style.getPropertyValue('--press-show-ms')).toBe('11ms');
      expect(pill.style.getPropertyValue('--press-grow-ms')).toBe('22ms');
      expect(pill.style.getPropertyValue('--press-fade-ms')).toBe('44ms');
    }
    expect(key(root, 'Próximo canal').style.getPropertyValue('--press-fade-ms')).toBe('44ms');
  });

  it('keeps the default light on the round, mute and keyboard keys', () => {
    const root = setup();
    for (const label of ['Voltar', 'Início da TV', 'Mudo', 'Teclado']) {
      expect(key(root, label).style.getPropertyValue('--press-fade-ms')).toBe('900ms');
    }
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
          useValue: {
            settings: signal(true),
            text: signal(false),
            inputs: signal(true),
            control: signal(true),
          },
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
    // The gear drawn is gear-2 itself, not the default gear (both have an inner path).
    const drawn = (name: 'gear' | 'gear-2') => {
      const own = TestBed.createComponent(TvIcon);
      own.componentRef.setInput('name', name);
      own.detectChanges();
      return (own.nativeElement as HTMLElement)
        .querySelector('path:not(.inner)')!
        .getAttribute('d');
    };
    const gear = icon('Configurações da TV').querySelector('path:not(.inner)')!.getAttribute('d');
    expect(gear).toBe(drawn('gear-2'));
    expect(gear).not.toBe(drawn('gear'));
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
});

describe('BottomKeys keyboard key', () => {
  function setup() {
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: createFakeTvStore() },
        {
          provide: TvAccess,
          useValue: {
            settings: signal(true),
            text: signal(true),
            inputs: signal(true),
            control: signal(true),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    const keyboard = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Teclado"]',
    )!;
    return { fixture, keyboard };
  }

  it('stays highlighted while the page says the keyboard panel is open', () => {
    const { fixture, keyboard } = setup();
    expect(keyboard.getAttribute('aria-expanded')).toBe('false');

    fixture.componentRef.setInput('keyboardOpen', true);
    fixture.detectChanges();
    expect(keyboard.classList).toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('true');

    fixture.componentRef.setInput('keyboardOpen', false);
    fixture.detectChanges();
    expect(keyboard.classList).not.toContain('open');
    expect(keyboard.getAttribute('aria-expanded')).toBe('false');
  });

  it('a tap asks for the panel with the tapped key and does not light it by itself', () => {
    const { fixture, keyboard } = setup();
    const asked: HTMLElement[] = [];
    fixture.componentInstance.openKeyboard.subscribe((button) => asked.push(button));
    keyboard.click();
    fixture.detectChanges();
    expect(asked).toEqual([keyboard]);
    // The panel did not open (no input from the page): no highlight left behind.
    expect(keyboard.classList).not.toContain('open');
  });

  it('puts out the press light as soon as the panel closes, even inside the light hold', () => {
    const { fixture, keyboard } = setup();
    keyboard.click();
    fixture.componentRef.setInput('keyboardOpen', true);
    fixture.detectChanges();
    expect(keyboard.classList).toContain('lit');

    // Closed right away: the hold after the tap (1.6 s) has not run out yet.
    fixture.componentRef.setInput('keyboardOpen', false);
    fixture.detectChanges();
    expect(keyboard.classList).not.toContain('lit');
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
          useValue: {
            settings: signal(false),
            text: signal(false),
            inputs: signal(true),
            control: signal(true),
          },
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
