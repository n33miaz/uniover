import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { KEYS_AFTER_KEYBOARD_MS, PcLiveKeyboard } from './live-keyboard';
import { PcKeysRecall } from './pc-bottom-keys';

const FULL_PX = 800;
const WITH_KEYBOARD_PX = 450;

describe('PcLiveKeyboard: the arrow of the keys while typing', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  let fixture: ComponentFixture<PcLiveKeyboard>;
  let store: FakePcStore;
  let viewport: EventTarget & { height: number; offsetTop: number };

  const arrow = () => fixture.nativeElement.querySelector('.toggle') as HTMLButtonElement | null;
  const asked = () => TestBed.inject(PcKeysRecall).pending();
  const field = () => fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;

  function resize(height: number): void {
    viewport.height = height;
    viewport.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
  }

  function open(keysArrow = true, floating = true): void {
    fixture = TestBed.createComponent(PcLiveKeyboard);
    fixture.componentRef.setInput('floating', floating);
    fixture.componentRef.setInput('keysArrow', keysArrow);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    fixture.componentInstance.open();
    fixture.detectChanges();
  }

  function tap(): void {
    const button = arrow()!;
    button.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    button.click();
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    viewport = Object.assign(new EventTarget(), { height: FULL_PX, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    store = createFakePcStore();
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
  });

  afterEach(() => {
    fixture.nativeElement.remove();
    fixture.destroy();
    vi.useRealTimers();
    if (original) Object.defineProperty(window, 'visualViewport', original);
    else Reflect.deleteProperty(window, 'visualViewport');
  });

  it('is there while typing on the screen, and only there', () => {
    open();
    expect(arrow()!.getAttribute('aria-label')).toBe('Mostrar as teclas');
    expect(fixture.nativeElement.querySelector('.key')).toBeNull();
    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(arrow()).toBeNull();
    fixture.nativeElement.remove();
    fixture.destroy();
    open(true, false);
    expect(arrow()).toBeNull();
    fixture.nativeElement.remove();
    fixture.destroy();
    open(false);
    expect(arrow()).toBeNull();
  });

  it('closes the phone keyboard and asks for the keys only once it has left', () => {
    open();
    resize(WITH_KEYBOARD_PX);
    tap();
    expect(fixture.componentInstance.active).toBe(false);
    expect(document.activeElement).not.toBe(field());
    expect(asked()).toBe(false);
    resize(WITH_KEYBOARD_PX + 100);
    expect(asked()).toBe(false);
    resize(FULL_PX);
    expect(asked()).toBe(true);
  });

  it('does not take the focus from the field as the finger lands', () => {
    open();
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    arrow()!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('asks at once when no keyboard covers anything', () => {
    open();
    tap();
    expect(asked()).toBe(true);
  });

  it('asks after a while when the phone never says that the keyboard left', () => {
    open();
    resize(WITH_KEYBOARD_PX);
    tap();
    vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS);
    expect(asked()).toBe(true);
  });

  it('forgets the request when the person opens the keyboard again first', () => {
    open();
    resize(WITH_KEYBOARD_PX);
    tap();
    fixture.componentInstance.open();
    vi.advanceTimersByTime(KEYS_AFTER_KEYBOARD_MS);
    expect(asked()).toBe(false);
  });

  it('sends what was being composed exactly once', async () => {
    open();
    field().dispatchEvent(new Event('compositionstart'));
    field().value += 'oi';
    field().dispatchEvent(new Event('input'));
    tap();
    field().dispatchEvent(new Event('compositionend'));
    for (let round = 0; round < 8; round++) await Promise.resolve();
    expect(store.sendText.mock.calls).toEqual([['oi']]);
  });
});
