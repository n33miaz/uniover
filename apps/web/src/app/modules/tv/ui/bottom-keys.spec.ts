import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from '../data/tv-access';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { BottomKeys, TV_VOLUME_DASHES } from './bottom-keys';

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
