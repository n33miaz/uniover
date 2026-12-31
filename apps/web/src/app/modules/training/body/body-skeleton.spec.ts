import { inputBinding, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { BodyMealsSkeleton, BodyPhotosSkeleton, BodySkeleton } from './body-skeleton';

async function render<T>(component: Type<T>, inputs: Record<string, unknown> = {}) {
  const bindings = Object.entries(inputs).map(([name, value]) => inputBinding(name, () => value));
  const fixture = TestBed.createComponent(component, { bindings });
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const all = (selector: string) => Array.from(el.querySelectorAll(selector));
  const frame = () =>
    fixture.debugElement.query(By.directive(LoadingFrame)).componentInstance as LoadingFrame;
  return { el, all, frame };
}

/** Classes on the placeholder shapes that are not shared `ui-` styles. */
function ownClasses(elements: Element[]): string[] {
  return elements
    .flatMap((element) => Array.from(element.classList))
    .filter((name) => !name.startsWith('ui-'));
}

describe('BodySkeleton', () => {
  it('draws the summary tab by default', async () => {
    const { all } = await render(BodySkeleton);

    expect(all('.sk-weight')).toHaveLength(1);
    const rows = all('.sk-row');
    expect(rows.map((row) => row.classList.contains('sk-signal'))).toEqual([true, true, false]);
    expect(all('.sk-chart')).toHaveLength(1);
    expect(all('.sk-map')).toHaveLength(1);
    expect(all('.sk-energy')).toHaveLength(0);
  });

  it('draws the records tab', async () => {
    const { all } = await render(BodySkeleton, { view: 'records' });

    expect(all('.sk-row')).toHaveLength(3);
    expect(all('.sk-signal')).toHaveLength(0);
    expect(all('.sk-energy')).toHaveLength(1);
    expect(all('.sk-weight, .sk-chart, .sk-map')).toHaveLength(0);
  });

  it('leaves out the tabs placeholder by default', async () => {
    const { all } = await render(BodySkeleton);

    expect(all('.sk-head')).toHaveLength(0);
  });

  it('adds the tabs placeholder while the whole screen is missing', async () => {
    const { all } = await render(BodySkeleton, { withHead: true });

    expect(all('.sk-head .sk-tabs')).toHaveLength(1);
  });

  it('announces its label through the loading frame', async () => {
    const { el, frame } = await render(BodySkeleton);

    expect(frame().label()).toBe('Carregando seus registros…');
    expect(el.querySelector('[role="status"]')?.textContent?.trim()).toBe(frame().label());
  });

  it.each(['summary', 'records'])('prefixes its %s classes with sk-', async (view) => {
    const { all } = await render(BodySkeleton, { view, withHead: true });
    const classes = ownClasses(all('.shape *'));

    expect(classes.length).toBeGreaterThan(0);
    for (const name of classes) expect(name).toMatch(/^sk-/);
  });
});

describe('BodyPhotosSkeleton', () => {
  it('announces its label through the loading frame', async () => {
    const { frame } = await render(BodyPhotosSkeleton);

    expect(frame().label()).toBe('Carregando as fotos…');
  });

  it('draws two photo cards with image and date', async () => {
    const { all } = await render(BodyPhotosSkeleton);
    const cards = all('.sk-card');

    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.querySelectorAll('.sk-image')).toHaveLength(1);
      expect(card.querySelectorAll('.sk-date')).toHaveLength(1);
    }
  });
});

describe('BodyMealsSkeleton', () => {
  it('announces its label through the loading frame', async () => {
    const { frame } = await render(BodyMealsSkeleton);

    expect(frame().label()).toBe('Lendo seus lançamentos locais…');
  });

  it('draws the total and the three macro sums', async () => {
    const { all } = await render(BodyMealsSkeleton);

    expect(all('.sk-total')).toHaveLength(1);
    expect(all('.sk-macro')).toHaveLength(3);
  });
});
