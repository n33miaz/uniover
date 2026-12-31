import { TestBed } from '@angular/core/testing';
import { TrainingRowsSkeleton } from './training-rows-skeleton';

describe('TrainingRowsSkeleton', () => {
  async function create(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(TrainingRowsSkeleton);
    const all = { label: 'Carregando os exercícios', ...inputs };
    for (const [name, value] of Object.entries(all)) {
      fixture.componentRef.setInput(name, value);
    }
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const count = (selector: string) => root.querySelectorAll(selector).length;
    const status = () => root.querySelector('[role="status"]')?.textContent?.trim();
    const thumbs = () =>
      Array.from(root.querySelectorAll('.sk-tile'), (tile) => tile.classList.contains('sk-thumb'));
    return { fixture, root, count, status, thumbs };
  }

  it('renders five rows with small tiles and no library header by default', async () => {
    const { count, thumbs } = await create();

    expect(count('.sk-row')).toBe(5);
    expect(count('.sk-name')).toBe(5);
    expect(count('.sk-sub')).toBe(5);
    expect(thumbs()).toEqual([false, false, false, false, false]);
    expect(count('.sk-head')).toBe(0);
  });

  it('announces the label and follows its changes', async () => {
    const { fixture, status } = await create({ label: 'Carregando as rotinas' });

    expect(status()).toBe('Carregando as rotinas');

    fixture.componentRef.setInput('label', 'Carregando os programas');
    await fixture.whenStable();

    expect(status()).toBe('Carregando os programas');
  });

  it('draws the library header above the rows', async () => {
    const { root, count } = await create({ head: 'library' });

    expect(count('.sk-head .sk-switch')).toBe(1);
    expect(count('.sk-head .sk-search')).toBe(1);
    expect(count('.sk-head .sk-filter')).toBe(1);
    expect(count('.sk-head .sk-pill')).toBe(5);
    expect(count('.sk-head .sk-count')).toBe(1);
    expect(root.querySelector('.sk-head')!.nextElementSibling?.tagName).toBe('UL');
  });

  it('adds and removes the library header as head changes', async () => {
    const { fixture, count } = await create({ head: null });

    expect(count('.sk-head')).toBe(0);

    fixture.componentRef.setInput('head', 'library');
    await fixture.whenStable();

    expect(count('.sk-head')).toBe(1);

    fixture.componentRef.setInput('head', null);
    await fixture.whenStable();

    expect(count('.sk-head')).toBe(0);
  });

  it('switches every tile between the thumbnail and icon sizes', async () => {
    const { fixture, thumbs } = await create({ rows: 3, thumb: true });

    expect(thumbs()).toEqual([true, true, true]);

    fixture.componentRef.setInput('thumb', false);
    await fixture.whenStable();

    expect(thumbs()).toEqual([false, false, false]);
  });

  it('follows the requested row count', async () => {
    const { fixture, count } = await create({ rows: 2 });

    expect(count('.sk-row')).toBe(2);

    for (const rows of [8, 1, 0]) {
      fixture.componentRef.setInput('rows', rows);
      await fixture.whenStable();

      expect(count('.sk-row')).toBe(rows);
    }
  });
});
