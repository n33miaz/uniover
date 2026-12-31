import { TestBed } from '@angular/core/testing';
import type { PcBottomKey } from './pc-bottom-keys';
import { PC_KEYS_DESIGN, PC_KEYS_OPEN_KEY, PcKeysDesign, PcKeysOpen } from './pc-bottom-keys-state';
import { PcLoading } from './pc-loading';

const KEYS: readonly PcBottomKey[] = ['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard'];

describe('PcLoading', () => {
  beforeEach(() => {
    localStorage.removeItem(PC_KEYS_OPEN_KEY);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.removeItem(PC_KEYS_OPEN_KEY);
  });

  function render(inputs: Record<string, unknown> = {}, design?: PcKeysDesign) {
    if (design) {
      TestBed.configureTestingModule({
        providers: [{ provide: PC_KEYS_DESIGN, useValue: design }],
      });
    }
    const fixture = TestBed.createComponent(PcLoading);
    for (const [name, value] of Object.entries({ keys: KEYS, ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const count = (selector: string) => root.querySelectorAll(selector).length;
    return { fixture, root, count };
  }

  function endAnimation(root: HTMLElement, animationName: string): void {
    const event = Object.assign(new Event('animationend'), { animationName });
    root.querySelector('.ui-sweep')!.dispatchEvent(event);
  }

  const lit = (root: HTMLElement) => root.querySelector('.ui-sweep')!.classList.contains('sweep');

  it('marks itself as busy', () => {
    expect(render().root.getAttribute('aria-busy')).toBe('true');
  });

  it('draws a still list of rows in place of the remote', () => {
    const { root, count } = render({ rows: 3 });
    expect(count('ul.ui-group > li .ui-row > .line.ui-skeleton')).toBe(3);
    expect(root.querySelector('ul')!.getAttribute('aria-hidden')).toBe('true');
    expect(count('.switch, .pad, .keys')).toBe(0);
  });

  it.each([
    ['media', ['modes', 'card', 'volume', 'fold'], 5],
    ['shortcuts', ['head', 'pinned', 'fold', 'fold', 'fold', 'fold'], 10],
  ] as const)('draws the page of the %s in its own shape, not as rows', (page, parts, bones) => {
    const { root, count } = render({ page, rows: 4 });
    const drawn = [...root.querySelector('.page')!.children].map((part) =>
      part.className.replace(/\s*ui-skeleton\s*/, ''),
    );
    expect(drawn).toEqual(parts);
    expect(count('.page .ui-skeleton')).toBe(bones);
    expect(count('ul, .switch, .pad, .keys')).toBe(0);
  });

  it('draws the switch, the pad and the keys when there are no rows', () => {
    const { count } = render({ rows: 0 });
    expect(count('ul')).toBe(0);
    expect(count('.switch.ui-skeleton')).toBe(1);
    expect(count('.pad .surface.ui-skeleton')).toBe(1);
    expect(count('.pad .edge .ui-sweep')).toBe(1);
    expect(count('.keys .key .round.ui-skeleton')).toBe(KEYS.length);
  });

  it('leaves the switch out when asked to', () => {
    const { count } = render({ withSwitch: false });
    expect(count('.switch')).toBe(0);
    expect(count('.pad')).toBe(1);
  });

  it('draws no key row without keys', () => {
    expect(render({ keys: [] }).count('.keys')).toBe(0);
  });

  it('follows the mouse keys being put away and brought back in the corner design', () => {
    const { fixture, count } = render({}, 'corner');
    const keysOpen = TestBed.inject(PcKeysOpen);

    keysOpen.set('mouse', false);
    fixture.detectChanges();
    expect(count('.keys')).toBe(0);

    keysOpen.set('mouse', true);
    fixture.detectChanges();
    expect(count('.key')).toBe(KEYS.length);
  });

  it('draws the keys when the app starts, even with the row stored as closed', () => {
    localStorage.setItem(PC_KEYS_OPEN_KEY, '{"mouse":false,"screen":false}');
    expect(render({}, 'corner').count('.key')).toBe(KEYS.length);
  });

  it('keeps the keys in another design, even when put away', () => {
    const { fixture, count } = render({}, 'bar');
    TestBed.inject(PcKeysOpen).set('mouse', false);
    fixture.detectChanges();
    expect(count('.key')).toBe(KEYS.length);
  });

  it('ignores the end of any other animation', () => {
    const { fixture, root } = render();
    endAnimation(root, 'ring-sweep-in');
    fixture.detectChanges();
    expect(lit(root)).toBe(true);
  });

  it('rests the light for the gap after a lap, then starts again', () => {
    const { fixture, root } = render({ sweepGapMs: 250 });
    // Component styles prefix the keyframe names, so only the ending is stable.
    endAnimation(root, 'scoped_ring-sweep-out');
    fixture.detectChanges();
    expect(lit(root)).toBe(false);

    vi.advanceTimersByTime(249);
    fixture.detectChanges();
    expect(lit(root)).toBe(false);

    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(lit(root)).toBe(true);
  });

  it('counts the gap from the latest end of a lap', () => {
    const { fixture, root } = render();
    endAnimation(root, 'ring-sweep-out');
    vi.advanceTimersByTime(300);
    endAnimation(root, 'ring-sweep-out');
    vi.advanceTimersByTime(399);
    fixture.detectChanges();
    expect(lit(root)).toBe(false);

    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(lit(root)).toBe(true);
  });

  it('drops the pending rest when destroyed', () => {
    const { fixture, root } = render();
    const component = fixture.componentInstance as unknown as { resting: () => boolean };
    endAnimation(root, 'ring-sweep-out');
    fixture.destroy();
    vi.advanceTimersByTime(400);
    expect(component.resting()).toBe(true);
  });
});
