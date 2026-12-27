import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SlideSwitch } from './slide-switch';

@Component({
  imports: [SlideSwitch],
  template: `
    <div [appSlideSwitch]="index()" [slideCount]="count()" (slidePicked)="picked.push($event)">
      <button type="button" (click)="clicks = clicks + 1">{{ index() }}</button>
    </div>
  `,
})
class Host {
  readonly index = signal(0);
  readonly count = signal(3);
  readonly picked: number[] = [];
  clicks = 0;
}

describe('SlideSwitch', () => {
  afterEach(() => vi.useRealTimers());

  // A 308px track starting at x=100 has three 100px sides: the middle of side n is at x = 154 + 100n.
  async function render({ index = 0, count = 3 } = {}) {
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.index.set(index);
    host.count.set(count);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const track = el.querySelector<HTMLElement>('.slide-switch')!;
    const button = el.querySelector('button')!;
    const capture = vi.fn();
    track.getBoundingClientRect = () => ({ left: 100, width: 308 }) as DOMRect;
    track.setPointerCapture = capture;
    const point = (type: string, clientX: number, init: PointerEventInit = {}) =>
      button.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, ...init }),
      );
    const drag = (from: number, to: number) => {
      point('pointerdown', from);
      point('pointermove', to);
      point('pointerup', to);
    };
    const pill = () => track.style.getPropertyValue('--slide-drag');
    const dragging = () => track.classList.contains('dragging');
    return { fixture, host, track, button, capture, point, drag, pill, dragging };
  }

  it('publishes the side count and the chosen side as CSS properties', async () => {
    const { fixture, host, track } = await render({ index: 2 });
    expect(track.style.getPropertyValue('--slide-count')).toBe('3');
    expect(track.style.getPropertyValue('--slide-index')).toBe('2');

    host.index.set(1);
    await fixture.whenStable();
    expect(track.style.getPropertyValue('--slide-index')).toBe('1');
  });

  it.each([1, -1])('leaves a move of 5px (direction %i) as a tap', async (direction) => {
    const { host, button, capture, point, pill, dragging } = await render({ index: 2 });
    point('pointerdown', 154);
    point('pointermove', 154 + 5 * direction);
    expect(dragging()).toBe(false);
    expect(pill()).toBe('');
    point('pointerup', 154 + 5 * direction);
    button.click();

    expect(capture).not.toHaveBeenCalled();
    expect(host.picked).toEqual([]);
    expect(host.clicks).toBe(1);
  });

  it.each([1, -1])('starts dragging at 6px (direction %i)', async (direction) => {
    const { capture, point, dragging } = await render();
    point('pointerdown', 254);
    point('pointermove', 254 + 6 * direction);
    expect(dragging()).toBe(true);
    expect(capture).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('follows the finger between sides, even back within the threshold', async () => {
    const { point, pill, dragging } = await render();
    point('pointerdown', 154);
    point('pointermove', 204);
    expect(pill()).toBe('0.5');
    point('pointermove', 156);
    expect(dragging()).toBe(true);
    expect(Number(pill())).toBeCloseTo(0.02);
  });

  it.each([
    { x: -500, side: 0 },
    { x: 900, side: 2 },
  ])('keeps the pill inside the track when the finger is at x=$x', async ({ x, side }) => {
    const { host, point, pill } = await render({ index: 1 });
    point('pointerdown', 254);
    point('pointermove', x);
    expect(pill()).toBe(String(side));
    point('pointerup', x);
    expect(host.picked).toEqual([side]);
  });

  it.each([
    { x: 203, side: 0 },
    { x: 204, side: 1 },
    { x: 303, side: 1 },
    { x: 304, side: 2 },
  ])('picks side $side when released at x=$x', async ({ x, side }) => {
    // The chosen side is outside the range under test, so every release reports its side.
    const { host, drag } = await render({ index: -1 });
    drag(154, x);
    expect(host.picked).toEqual([side]);
  });

  it('clears the drag state on release', async () => {
    const { host, drag, pill, dragging } = await render();
    drag(154, 354);
    expect(host.picked).toEqual([2]);
    expect(pill()).toBe('');
    expect(dragging()).toBe(false);
  });

  it('never picks a side when there is only one', async () => {
    const { host, drag } = await render({ count: 1 });
    drag(154, 900);
    drag(154, -500);
    expect(host.picked).toEqual([]);
  });

  it.each([1, 2])('ignores a gesture with mouse button %i', async (button) => {
    const { host, point, dragging } = await render();
    point('pointerdown', 154, { button });
    point('pointermove', 354, { button });
    expect(dragging()).toBe(false);
    point('pointerup', 354, { button });
    expect(host.picked).toEqual([]);
  });

  it('ignores a move or release without a press', async () => {
    const { host, point, dragging } = await render();
    point('pointermove', 354);
    point('pointerup', 354);
    expect(dragging()).toBe(false);
    expect(host.picked).toEqual([]);
  });

  it('keeps following the first pointer while a second one touches the track', async () => {
    const { host, point, pill } = await render();
    point('pointerdown', 154);
    point('pointerdown', 354, { pointerId: 2 });
    point('pointermove', 254);
    point('pointermove', 354, { pointerId: 2 });
    point('pointerup', 354, { pointerId: 2 });
    expect(pill()).toBe('1');
    expect(host.picked).toEqual([]);

    point('pointerup', 254);
    expect(host.picked).toEqual([1]);
  });

  it('drops a cancelled drag and accepts the next gesture', async () => {
    const { host, button, point, drag, pill, dragging } = await render();
    point('pointerdown', 154);
    point('pointermove', 354);
    point('pointercancel', 354);
    expect(pill()).toBe('');
    expect(dragging()).toBe(false);
    point('pointerup', 354);
    button.click();
    expect(host.picked).toEqual([]);
    expect(host.clicks).toBe(1);

    drag(154, 254);
    expect(host.picked).toEqual([1]);
  });

  it('ends a press that leaves the track without a drag and accepts the next click', async () => {
    const { host, track, button, point, dragging } = await render();
    const leave = (pointerId: number) =>
      track.dispatchEvent(new PointerEvent('pointerleave', { pointerId }));
    point('pointerdown', 154);
    leave(2);
    point('pointermove', 254);
    expect(dragging()).toBe(true);
    point('pointercancel', 254);

    // The mouse jumps out still pressed: its release never reaches the track.
    point('pointerdown', 154);
    leave(1);
    point('pointermove', 354);
    expect(dragging()).toBe(false);
    point('pointerdown', 354);
    point('pointerup', 354);
    button.click();
    expect(host.picked).toEqual([]);
    expect(host.clicks).toBe(1);
  });

  it('swallows only the click that comes with the drag', async () => {
    const { host, button, drag } = await render();
    vi.useFakeTimers();
    drag(154, 354);
    button.click();
    expect(host.clicks).toBe(0);

    vi.advanceTimersByTime(0);
    button.click();
    expect(host.clicks).toBe(1);
  });

  it('stops swallowing clicks once destroyed', async () => {
    const { fixture, button, drag } = await render();
    const listener = vi.fn();
    button.addEventListener('click', listener);
    vi.useFakeTimers();
    drag(154, 354);
    button.click();
    expect(listener).not.toHaveBeenCalled();

    fixture.destroy();
    button.click();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
