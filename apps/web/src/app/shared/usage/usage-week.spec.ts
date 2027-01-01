import { TestBed } from '@angular/core/testing';
import type { FamilyTime } from './usage-days';
import { UsageWeek } from './usage-week';
import { familyModule, familyTime } from './usage-week-test-kit';

const words = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

describe('UsageWeek', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-09T15:00:00Z'), toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const usage = () =>
    familyTime(
      familyModule('tv', {
        minutesUsedToday: 75,
        days: [
          { day: '2026-12-08', minutes: 40 },
          { day: '2026-12-09', minutes: 75 },
        ],
      }),
      familyModule('pc', { minutesUsedToday: 15, days: [{ day: '2026-12-09', minutes: 15 }] }),
    );

  async function render(time: FamilyTime = usage(), key = 'a') {
    const fixture = TestBed.createComponent(UsageWeek);
    fixture.componentRef.setInput('usage', time);
    fixture.componentRef.setInput('key', key);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const days = [...el.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const rows = () => [...el.querySelectorAll('.modules li')].map(words);
    const shown = () => words(el.querySelector('.shown'));
    return { fixture, el, days, rows, shown };
  }

  it('shows today in large, one bar for each day and one row for each module', async () => {
    const { el, days, rows, shown } = await render();
    expect(shown()).toBe('Hoje 1 h 30 min');
    expect(days).toHaveLength(7);
    expect(days.at(-1)?.checked).toBe(true);
    expect(rows()).toEqual(['TV 1 h 15 min', 'PC 15 min']);
    expect(el.querySelectorAll('.modules app-module-icon svg')).toHaveLength(2);
  });

  it('a day shows its value by touch and by keyboard', async () => {
    const { fixture, days, rows, shown } = await render();
    expect(days.at(-2)?.getAttribute('aria-label')).toBe('Terça, 08/12: 40 min');
    // The browser sends the same `change` for a touch and for an arrow of the keyboard.
    days.at(-2)!.click();
    await fixture.whenStable();
    expect(shown()).toBe('Terça, 08/12 40 min');
    expect(rows()).toEqual(['TV 40 min', 'PC 0 min']);
  });

  it('a day without use is an empty bar', async () => {
    const { el, days } = await render();
    expect(el.querySelectorAll('.bar')).toHaveLength(7);
    expect(el.querySelectorAll('.bar > .fill')).toHaveLength(2);
    expect(days[0].getAttribute('aria-label')).toMatch(/: 0 min$/);
  });

  it('a module that is not measured is not shown', async () => {
    const { rows } = await render(
      familyTime(familyModule('tv'), familyModule('pc', { measured: false })),
    );
    expect(rows()).toEqual(['TV 0 min']);
  });

  it('with nothing measured there is nothing', async () => {
    const { el } = await render(familyTime(familyModule('tv', { measured: false })));
    expect(el.children).toHaveLength(0);
  });

  it('keeps the days of two families apart', async () => {
    const [one, other] = [await render(usage(), 'a'), await render(usage(), 'b')];
    expect(one.days[0].name).not.toBe(other.days[0].name);
  });
});
