import { TestBed } from '@angular/core/testing';
import { ClimateDial, valueAt } from './climate-dial';
import { NO_LIMITS, makeUnit } from './climate-test-kit';
import type { ClimateUnit } from './climate-types';

describe('valueAt', () => {
  const can = { ...makeUnit('sala').can, min: 16, max: 30, step: 1 };
  it.each([
    [-1, 1, 16], // the start of the arc, bottom left
    [0, -1, 23], // the top
    [1, 1, 30], // the end, bottom right
    [-0.1, 1, 16], // the gap below goes to the nearer end
    [0.1, 1, 30],
  ])('a finger at %d,%d means %d', (x, y, expected) => expect(valueAt(x, y, can)).toBe(expected));

  it('follows the step of the unit', () => {
    expect(valueAt(0, -1, { ...can, min: 16, max: 31, step: 0.5 })).toBe(23.5);
  });
});

describe('ClimateDial', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ClimateDial>>;
  let el: HTMLElement;
  let changed: number[];
  let previewed: number[];
  let nudged: number[];

  function render(unit: ClimateUnit) {
    fixture = TestBed.createComponent(ClimateDial);
    fixture.componentRef.setInput('unit', unit);
    changed = [];
    previewed = [];
    nudged = [];
    fixture.componentInstance.nudged.subscribe((direction) => nudged.push(direction));
    fixture.componentInstance.changed.subscribe((value) => changed.push(value));
    fixture.componentInstance.previewed.subscribe((value) => previewed.push(value));
    fixture.detectChanges();
    el = fixture.nativeElement;
  }
  const slider = () => el.querySelector<HTMLElement>('[role=slider]')!;
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true });
    slider().dispatchEvent(event);
    return event;
  };

  it('is a slider with the limits of the unit', () => {
    render(makeUnit('sala', { state: { target: 22.5 }, can: { min: 18, max: 28, step: 0.5 } }));
    const names = ['aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'];
    expect(names.map((name) => slider().getAttribute(name))).toEqual([
      'Temperatura',
      '18',
      '28',
      '22.5',
      '0',
    ]);
    expect(slider().getAttribute('aria-valuetext')).toBe('22,5 graus');
    expect(el.querySelector('.number')?.textContent?.trim()).toBe('22,5°');
  });

  it('moves one degree with the arrows and to the limits with Home and End', () => {
    render(makeUnit('sala'));
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'Home', 'End']) press(key);
    expect(nudged).toEqual([1, 1, -1, -1]);
    expect(changed).toEqual([16, 30]);
    expect(press('a').defaultPrevented).toBe(false);
  });

  it('follows the finger and sends only when it lets go', () => {
    render(makeUnit('sala'));
    const svg = el.querySelector('.ring')!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 }) as DOMRect;
    const hit = el.querySelector('.hit')!;
    hit.setPointerCapture = vi.fn();
    const point = (type: string, clientX: number, clientY: number) =>
      hit.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true, button: 0 }));
    point('pointermove', 180, 100);
    expect(previewed).toEqual([]);
    point('pointerdown', 100, 10);
    point('pointermove', 190, 100);
    expect(previewed).toEqual([23, 28]);
    expect(changed).toEqual([]);
    // Crossing the gap at the bottom never jumps from one end to the other.
    point('pointermove', 20, 180);
    expect(previewed.at(-1)).toBe(28);
    point('pointerup', 20, 180);
    expect(changed).toEqual([28]);
  });

  it('puts a fan in place of the number in fan mode, with nothing to turn', () => {
    render(makeUnit('sala', { state: { mode: 'fan' } }));
    expect(el.querySelector('.number')).toBeNull();
    expect(el.querySelector('.fan')).not.toBeNull();
    expect(slider()).toBeNull();
    expect(el.querySelector('.hit')).toBeNull();
  });

  it.each(['dry', 'fan'] as const)(
    'shows a number that nobody can turn without limits, %s',
    (mode) => {
      render(makeUnit('sala', { state: { mode, target: 24 }, can: NO_LIMITS }));
      const number = el.querySelector('.number')!;
      expect(number.textContent?.trim()).toBe('24°');
      expect(number.hasAttribute('tabindex')).toBe(false);
      expect(slider()).toBeNull();
      for (const part of ['.knob', '.hit']) expect(el.querySelector(part)).toBeNull();
      expect(el.querySelector('.fan') !== null).toBe(mode === 'fan');
    },
  );

  it('forgets the finger when the limits go away under it', () => {
    render(makeUnit('sala'));
    const hit = () => el.querySelector('.hit')!;
    hit().setPointerCapture = vi.fn();
    hit().dispatchEvent(new MouseEvent('pointerdown', { clientY: -90, button: 0 }));
    expect(previewed).toHaveLength(1);
    for (const can of [NO_LIMITS, {}]) {
      fixture.componentRef.setInput('unit', makeUnit('sala', { can }));
      fixture.detectChanges();
    }
    hit().dispatchEvent(new MouseEvent('pointermove', { clientX: 90 }));
    hit().dispatchEvent(new MouseEvent('pointerup', { clientX: 90 }));
    expect(previewed).toHaveLength(1);
    expect(changed).toEqual([]);
  });

  it('cannot be turned while the unit is off', () => {
    render(makeUnit('sala', { state: { power: false } }));
    expect(slider().getAttribute('aria-disabled')).toBe('true');
    press('ArrowUp');
    press('End');
    expect([...changed, ...nudged]).toEqual([]);
    expect(el.querySelector('.hit')).toBeNull();
    expect(el.querySelector('.ring.off')).not.toBeNull();
    expect(el.hasAttribute('data-mood')).toBe(false);
  });

  it('takes the finger in a layer of the page, with the middle over it left to the scroll', () => {
    render(makeUnit('sala'));
    const [hit, middle] = [...el.querySelectorAll('.hit, .middle')];
    // A shape inside an `svg` loses the finger to the scroll of the page.
    expect(hit).toBeInstanceOf(HTMLElement);
    expect(hit.nextElementSibling).toBe(middle);
  });

  it.each(['cool', 'heat', 'dry', 'fan', 'auto'] as const)('wears the colour of %s', (mode) => {
    render(makeUnit('sala', { state: { mode } }));
    expect(el.getAttribute('data-mood')).toBe(mode);
  });

  const turn = () => el.style.getPropertyValue('--turn');
  it.each([
    [{ target: 15 }, {}, '0'],
    [{ target: 16 }, {}, '0'],
    [{ target: 17 }, { min: 16, max: 26 }, '0.1'],
    [{ target: 23 }, {}, '0.5'],
    [{ target: 30 }, {}, '1'],
    [{ target: 40 }, {}, '1'],
    [{ target: null }, {}, '0'],
    [{ target: 23, mode: 'fan' as const }, {}, '0'],
    [{ target: 23 }, NO_LIMITS, '0'],
    [{ target: 23 }, { min: 23, max: 23 }, '0'],
  ])('fills the arc up to the degrees, %o %o', (state, can, expected) => {
    render(makeUnit('sala', { state, can }));
    expect(turn()).toBe(expected);
  });

  describe('with a new number', () => {
    const number = () => el.querySelector('.number')!;
    const change = (target: number, id = 'sala') => {
      fixture.componentRef.setInput('unit', makeUnit(id, { state: { target } }));
      fixture.detectChanges();
    };
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('moves the number and the arc together, and both stop at the degrees', () => {
      render(makeUnit('sala'));
      expect(number().classList).not.toContain('gliding');
      change(24);
      // Who reads the page finds the chosen degrees at once.
      expect(number().textContent?.trim()).toBe('24°');
      vi.advanceTimersByTime(60);
      const part = (Number(turn()) - 0.5) * 14;
      expect(part).toBeGreaterThan(0);
      expect(part).toBeLessThan(1);
      const [low, high] = [...el.querySelectorAll<HTMLElement>('.roll')];
      expect([low.dataset['text'], high.dataset['text']]).toEqual(['23°', '24°']);
      expect(Number(low.style.getPropertyValue('--at'))).toBeCloseTo(-part, 3);
      vi.advanceTimersByTime(300);
      expect(Number(turn())).toBeCloseTo(8 / 14, 6);
      expect(number().classList).not.toContain('gliding');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ten quick touches end at the right degree with nothing left running', () => {
      render(makeUnit('sala', { state: { target: 18 } }));
      for (let target = 19; target <= 28; target++) {
        change(target);
        vi.advanceTimersByTime(60);
      }
      vi.advanceTimersByTime(700);
      expect(number().textContent?.trim()).toBe('28°');
      expect(Number(turn())).toBeCloseTo(12 / 14, 6);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('sends the light around the ring on entry, and not again for another unit', () => {
    render(makeUnit('sala'));
    const light = () => el.querySelector('.ui-sweep.sweep');
    const first = light();
    expect(first).not.toBeNull();
    fixture.componentRef.setInput('unit', makeUnit('quarto'));
    fixture.detectChanges();
    expect(light()).toBe(first);
  });
});
