import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AppHandoverTap } from './app-handover-tap';
import { AppHandover } from './app-handover.service';

@Component({
  imports: [AppHandoverTap],
  template: `
    <div class="around">
      <div [appHandoverTap]="'button, .around'">
        <button i18n type="button" id="key" (pointerdown)="log('down')" (click)="log('click')">
          k
        </button>
        <p id="text"></p>
      </div>
    </div>
  `,
})
class Host {
  readonly events: string[] = [];
  log(name: string) {
    this.events.push(name);
  }
}

describe('AppHandoverTap', () => {
  let fixture: ComponentFixture<Host>;
  let ready: boolean;
  let open: ReturnType<typeof vi.fn<() => void>>;

  const at = (selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(selector)!;
  const fire = (selector: string, type: string, pointerId = 1) => {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId });
    at(selector).dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    ready = true;
    open = vi.fn<() => void>();
    TestBed.configureTestingModule({
      providers: [
        { provide: AppHandover, useValue: { supported: true, ready: () => ready, open } },
      ],
    });
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    document.body.append(fixture.nativeElement);
  });
  afterEach(() => {
    fixture.nativeElement.remove();
    fixture.destroy();
  });

  it('does not open when the finger lifts outside the controls', () => {
    fire('#key', 'pointerdown');
    fire('#text', 'pointerup');
    fire('#key', 'pointerup');
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the tap when another finger is cancelled or lifted', () => {
    fire('#key', 'pointerdown', 1);
    fire('#key', 'pointercancel', 2);
    fire('#key', 'pointerup', 2);
    expect(open).not.toHaveBeenCalled();
    fire('#key', 'pointerup', 1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('drops the tap when another finger touches the page', () => {
    fire('#key', 'pointerdown', 1);
    fire('#text', 'pointerdown', 2);
    fire('#key', 'pointerup', 1);
    expect(open).not.toHaveBeenCalled();
  });

  it('leaves a tap that began before the app was ready to the control', () => {
    ready = false;
    fire('#key', 'pointerdown');
    ready = true;
    fire('#key', 'pointerup');
    expect(open).not.toHaveBeenCalled();
    expect(fixture.componentInstance.events).toEqual(['down']);
  });

  it('cancels only the click that follows the tap', () => {
    fire('#key', 'pointerdown');
    fire('#key', 'pointerup');
    ready = false;
    expect(fire('#key', 'click').defaultPrevented).toBe(true);
    expect(fire('#key', 'click').defaultPrevented).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.events).toEqual(['click']);
  });

  it('ignores a match that is around the element, not inside it', () => {
    fire('#text', 'pointerdown');
    fire('#text', 'pointerup');
    expect(fire('#text', 'click').defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
