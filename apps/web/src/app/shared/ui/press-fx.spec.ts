import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PressFx, PRESS_LIGHT } from './press-fx';
import { TvIcon } from './tv-icon';

@Component({
  imports: [PressFx, TvIcon],
  template: `<button
      type="button"
      appPressFx="up"
      aria-label="Up"
      i18n-aria-label="@@test.press-fx.up"
    >
      <app-tv-icon name="up" />
    </button>
    <button
      type="button"
      appPressFx="more"
      aria-label="More"
      i18n-aria-label="@@test.press-fx.more"
    >
      <app-tv-icon name="more" />
    </button>
    <button type="button" appPressFx aria-label="Default" i18n-aria-label="@@test.press-fx.default"></button>`,
})
class Host {}

describe('PressFx', () => {
  let button: HTMLButtonElement;
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [{ provide: PRESS_LIGHT, useValue: { holdMs: 1000, fadeMs: 700 } }],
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

  it('does not extend the hold when the pointer leaves after the press already ended', () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
    button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse', button: 0 }));
    button.click();
    vi.advanceTimersByTime(500);
    button.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', button: 0 }));
    vi.advanceTimersByTime(500);
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
  });

  it('still fades after the hold when the pointer leaves during the press', () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
    button.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', button: 0 }));
    vi.advanceTimersByTime(999);
    fixture.detectChanges();
    expect(button.classList).toContain('lit');
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(button.classList).not.toContain('lit');
  });

  it('marks the kind of icon animation', () => {
    expect(button.getAttribute('data-fx')).toBe('up');
  });

  it('uses pop when no animation kind is provided', () => {
    const defaultButton = fixture.nativeElement.querySelector('button[aria-label="Default"]') as HTMLButtonElement;
    expect(defaultButton.getAttribute('data-fx')).toBe('pop');

    defaultButton.click();
    vi.advanceTimersByTime(20);
    fixture.detectChanges();
    expect(defaultButton.classList).toContain('fx');
  });

  it('plays the icon animation on click, also on the icon inside', () => {
    button.click();
    vi.advanceTimersByTime(20);
    fixture.detectChanges();
    expect(button.classList).toContain('fx');
    expect(button.querySelector('app-tv-icon')!.classList).toContain('fx');
  });

  it('keeps the key animation running when a child animation ends', () => {
    button.click();
    vi.advanceTimersByTime(20);
    fixture.detectChanges();

    button.querySelector('app-tv-icon')!.dispatchEvent(new Event('animationend', { bubbles: true }));
    fixture.detectChanges();
    expect(button.classList).toContain('fx');

    button.dispatchEvent(new Event('animationend'));
    fixture.detectChanges();
    expect(button.classList).not.toContain('fx');
  });

  it('clears the pending hold timer when the directive is destroyed', () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
    button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse', button: 0 }));
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    fixture.destroy();
    expect(clearTimeoutSpy.mock.calls.some(([timer]) => timer !== undefined)).toBe(true);
  });

  it('never plays an icon animation on the menu dots, which only sink', () => {
    const more = fixture.nativeElement.querySelector('button[aria-label="More"]') as HTMLElement;
    more.click();
    vi.advanceTimersByTime(20);
    fixture.detectChanges();
    expect(more.classList).not.toContain('fx');
    expect(more.querySelector('app-tv-icon')!.classList).not.toContain('fx');
  });

  it('passes the light to the icon inside so it can fill while the key is lit', () => {
    const icon = button.querySelector('app-tv-icon')!;
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', button: 0 }));
    fixture.detectChanges();
    expect(icon.classList).toContain('lit');

    button.click();
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(icon.classList).not.toContain('lit');
  });
});
