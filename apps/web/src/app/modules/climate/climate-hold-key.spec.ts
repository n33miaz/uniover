import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClimateHoldKey } from './climate-hold-key';

@Component({
  standalone: true,
  imports: [ClimateHoldKey],
  template: '<button appHoldKey i18n>Hold</button>',
})
class ClimateHoldKeyHost {}

describe('ClimateHoldKey', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ClimateHoldKeyHost>>;
  let button: HTMLButtonElement;
  let emitted: number;

  function pointer(type: string, buttonNumber = 0): void {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'button', { value: buttonNumber });
    button.dispatchEvent(event);
  }

  function click(detail: number): void {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(ClimateHoldKeyHost);
    button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    emitted = 0;
    fixture.debugElement.children[0].injector.get(ClimateHoldKey).appHoldKey.subscribe(() => {
      emitted += 1;
    });
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('emits once for a normal mouse click', () => {
    click(1);

    expect(emitted).toBe(1);
  });

  it.each(['pointerup', 'pointercancel', 'pointerleave'])('repeats a held primary button and stops on %s', (endEvent) => {
    pointer('pointerdown');
    vi.advanceTimersByTime(399);
    expect(emitted).toBe(0);
    vi.advanceTimersByTime(1);
    expect(emitted).toBe(1);
    vi.advanceTimersByTime(500);
    expect(emitted).toBe(3);

    pointer(endEvent);
    vi.advanceTimersByTime(750);
    expect(emitted).toBe(3);
    click(1);
    expect(emitted).toBe(3);
  });

  it('emits for keyboard clicks after a repeated hold and ignores non-primary buttons', () => {
    pointer('pointerdown', 2);
    vi.advanceTimersByTime(1_000);
    expect(emitted).toBe(0);

    pointer('pointerdown');
    vi.advanceTimersByTime(400);
    expect(emitted).toBe(1);
    click(0);
    expect(emitted).toBe(2);
  });

  it('stops repeating when disabled or destroyed and prevents context menus', () => {
    const contextMenu = new Event('contextmenu', { bubbles: true, cancelable: true });
    button.dispatchEvent(contextMenu);
    expect(contextMenu.defaultPrevented).toBe(true);

    pointer('pointerdown');
    button.disabled = true;
    vi.advanceTimersByTime(1_000);
    expect(emitted).toBe(0);
    button.disabled = false;

    pointer('pointerdown');
    vi.advanceTimersByTime(400);
    expect(emitted).toBe(1);
    fixture.destroy();
    vi.advanceTimersByTime(1_000);
    expect(emitted).toBe(1);
  });
});
