import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PressFx, TV_PRESS_LIGHT } from './press-fx';

@Component({
  imports: [PressFx],
  template: `<button
    type="button"
    appPressFx="up"
    aria-label="Up"
    i18n-aria-label="@@test.press-fx.up"
  ></button>`,
})
class Host {}

describe('PressFx', () => {
  let button: HTMLButtonElement;
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [{ provide: TV_PRESS_LIGHT, useValue: { holdMs: 1000, fadeMs: 700 } }],
    });
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    button = fixture.nativeElement.querySelector('button');
  });
  afterEach(() => vi.useRealTimers());

  it('lights the key from the touch until the hold time after the click, then lets it fade', () => {
    button.dispatchEvent(new Event('pointerdown'));
    fixture.detectChanges();
    expect(button.classList).toContain('lit');

    button.click();
    vi.advanceTimersByTime(999);
    fixture.detectChanges();
    expect(button.classList).toContain('lit');

    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
    expect(button.style.getPropertyValue('--press-fade-ms')).toBe('700ms');
  });

  it('a new touch keeps the key lit and restarts the hold', () => {
    button.click();
    vi.advanceTimersByTime(800);
    button.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(800);
    fixture.detectChanges();
    expect(button.classList).toContain('lit');

    button.click();
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
  });

  it('a touch that turns into a page swipe still fades after the hold time', () => {
    button.dispatchEvent(new Event('pointerdown'));
    button.dispatchEvent(new Event('pointercancel'));
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
  });

  it('ignores a secondary mouse button press', () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 2 }));
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
  });

  it.each(['pointerup', 'lostpointercapture', 'pointerleave'])(
    'fades after the hold time when the press ends with %s and no click',
    (type) => {
      button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
      fixture.detectChanges();
      expect(button.classList).toContain('lit');

      button.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', button: 0 }));
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(button.classList).not.toContain('lit');
    },
  );

  it('marks the kind of icon animation', () => {
    expect(button.getAttribute('data-fx')).toBe('up');
  });
});
