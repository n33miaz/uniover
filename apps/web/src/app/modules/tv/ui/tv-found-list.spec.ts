import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AddFoundTv } from '../data/tv-add-api';
import { TvAddFlowState } from '../data/tv-add-flow';
import { ownName } from '../data/tv-add-steps';
import { type FoundTvPick, TvFoundList } from './tv-found-list';

/** The size that brings the filter, the numbered names, the kind and the search by name are in tv-add-flow.spec.ts. */
describe('TvFoundList', () => {
  const tv = (id: string, name: string | null = `Aparelho ${id}`): AddFoundTv => ({
    id,
    kind: 'roku',
    name,
    controlled: false,
  });
  const many = (count: number) => Array.from({ length: count }, (_, at) => tv(`${at + 1}`));

  async function render(tvs: readonly AddFoundTv[]) {
    TestBed.configureTestingModule({
      providers: [{ provide: TvAddFlowState, useValue: { tvName: ownName, labels: signal(null) } }],
    });
    const fixture = TestBed.createComponent(TvFoundList);
    fixture.componentRef.setInput('tvs', tvs);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      el,
      rows: () => [...el.querySelectorAll<HTMLButtonElement>('li button')],
      list: () => el.querySelector<HTMLElement>('ul')!,
      type: async (value: string) => {
        const field = el.querySelector<HTMLInputElement>('input')!;
        field.value = value;
        field.dispatchEvent(new Event('input'));
        await fixture.whenStable();
      },
    };
  }

  const names = (rows: HTMLButtonElement[]) =>
    rows.map((row) => row.querySelector('strong')?.textContent);

  it('has no list and no filter without a TV, and says so', async () => {
    const { el } = await render([]);
    expect(el.querySelector('ul')).toBeNull();
    expect(el.querySelector('input')).toBeNull();
    expect(el.querySelector('[aria-live]')?.textContent?.trim()).toBe('Nenhuma TV com esse nome.');
  });

  it('keeps the order it is given, also among the matches', async () => {
    const list = [tv('9', 'Sala B'), ...many(8), tv('0', 'Sala A')];
    const { rows, type } = await render(list);
    expect(names(rows())).toEqual(list.map((one) => one.name));
    await type('sala');
    expect(names(rows())).toEqual(['Sala B', 'Sala A']);
  });

  it('shows every TV for a text with no letter or number', async () => {
    const { rows, type } = await render(many(9));
    await type(' - ');
    expect(rows()).toHaveLength(9);
  });

  it('brings each row in 30 ms after the one before, and none later than 200 ms', async () => {
    const { el } = await render(many(9));
    const delays = [...el.querySelectorAll('li')].map((row) => row.style.animationDelay);
    expect(delays).toEqual([0, 30, 60, 90, 120, 150, 180, 200, 200].map((ms) => `${ms}ms`));
  });

  it('enters only once: the rows that come back from the filter do not enter again', async () => {
    const { list, type } = await render(many(9));
    expect(list().classList.contains('entered')).toBe(false);
    await type('1');
    expect(list().classList.contains('entered')).toBe(true);
  });

  it('goes back to the top of the list when the text changes', async () => {
    const { list, type } = await render(many(9));
    list().scrollTop = 120;
    await type('aparelho');
    expect(list().scrollTop).toBe(0);
  });

  it.each([
    ['at the top', 0, false, true],
    ['one pixel down', 1, false, true],
    ['in the middle', 50, true, true],
    ['one pixel from the end', 99, true, false],
    ['at the end', 100, true, false],
  ])('fades the sides that hide rows: %s', async (_, top, before, after) => {
    const { fixture, list } = await render(many(9));
    Object.defineProperty(list(), 'scrollHeight', { value: 300 });
    Object.defineProperty(list(), 'clientHeight', { value: 200 });
    list().scrollTop = top;
    list().dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(list().classList.contains('more-before')).toBe(before);
    expect(list().classList.contains('more-after')).toBe(after);
  });

  it('marks the row before it tells which TV was picked', async () => {
    const { fixture, rows } = await render(many(3));
    const picks: FoundTvPick[] = [];
    let marked: boolean[] = [];
    fixture.componentInstance.picked.subscribe((pick) => {
      picks.push(pick);
      marked = rows().map((row) => row.classList.contains('chosen'));
    });
    rows()[1].click();
    expect(picks.map((pick) => [pick.tv.id, pick.event.type])).toEqual([['2', 'click']]);
    expect(marked).toEqual([false, true, false]);
  });
});
