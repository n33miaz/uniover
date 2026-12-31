import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ProgressChartShape, ProgressChartSkeleton, ProgressSkeleton } from './progress-skeleton';

const CHART_BONES = ['metric', 'value', 'when', 'plot'];

async function render(component: Type<unknown>): Promise<HTMLElement> {
  const fixture = TestBed.createComponent(component);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

const classesOfBones = (root: Element) =>
  Array.from(root.querySelectorAll('.ui-skeleton'), (bone) =>
    Array.from(bone.classList)
      .filter((name) => name !== 'ui-skeleton')
      .join(' '),
  );

function expectLoadingFrame(el: HTMLElement, label: string): void {
  const frame = el.querySelector('app-loading-frame')!;
  const status = frame.querySelectorAll('[role="status"]');
  const shape = frame.querySelector('.shape')!;

  expect(frame.getAttribute('aria-busy')).toBe('true');
  expect(status).toHaveLength(1);
  expect(status[0].textContent?.trim()).toBe(label);
  expect(shape.getAttribute('aria-hidden')).toBe('true');
  expect(shape.querySelectorAll('.ui-skeleton')).toHaveLength(
    el.querySelectorAll('.ui-skeleton').length,
  );
}

describe('ProgressChartShape', () => {
  it('draws the highlight lines above the plot', async () => {
    const el = await render(ProgressChartShape);

    expect(classesOfBones(el)).toEqual(CHART_BONES);
    expect(classesOfBones(el.querySelector('.read')!)).toEqual(['metric', 'value', 'when']);
  });

  it('hides every bone from assistive technology', async () => {
    const el = await render(ProgressChartShape);

    for (const bone of Array.from(el.querySelectorAll('.ui-skeleton'))) {
      expect(bone.getAttribute('aria-hidden')).toBe('true');
    }
  });
});

describe('ProgressSkeleton', () => {
  it('announces that progress is loading and keeps the bones inside the hidden shape', async () => {
    const el = await render(ProgressSkeleton);

    expectLoadingFrame(el, 'Carregando o progresso…');
  });

  it('outlines the exercise picker, the evolution card and three sections', async () => {
    const el = await render(ProgressSkeleton);
    const card = el.querySelector('.sk-card')!;

    expect(classesOfBones(el.querySelector('.sk-exercise')!)).toEqual(['sk-title']);
    expect(card.querySelector('app-progress-chart-shape')).not.toBeNull();
    expect(classesOfBones(card)).toEqual([...CHART_BONES, 'sk-seg', 'sk-seg']);
    const rows = Array.from(el.querySelectorAll('.sk-sections > li'));
    expect(rows.map(classesOfBones)).toEqual([['sk-title'], ['sk-title'], ['sk-title']]);
  });
});

describe('ProgressChartSkeleton', () => {
  it('announces that the chart is loading and keeps the bones inside the hidden shape', async () => {
    const el = await render(ProgressChartSkeleton);

    expectLoadingFrame(el, 'Carregando o gráfico…');
  });

  it('outlines only the chart, leaving the surrounding card to the real screen', async () => {
    const el = await render(ProgressChartSkeleton);

    expect(el.querySelector('app-progress-chart-shape')).not.toBeNull();
    expect(classesOfBones(el)).toEqual(CHART_BONES);
    expect(el.querySelector('.ui-card')).toBeNull();
  });
});
