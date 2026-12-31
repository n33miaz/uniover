import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../../shared/ui/skeleton/loading-frame';
import {
  AssessmentDetailSkeleton,
  AssessmentFormSkeleton,
  AssessmentsListSkeleton,
} from './assessment-skeletons';

function render<T>(component: Type<T>): ComponentFixture<T> {
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  return fixture;
}

function select(fixture: ComponentFixture<unknown>, selector: string): HTMLElement[] {
  return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
}

/** The class that sizes each placeholder, in document order, without the shared shimmer class. */
function shapes(elements: HTMLElement[]): string[] {
  return elements.map((element) =>
    Array.from(element.classList)
      .filter((name) => name.startsWith('sk-'))
      .join(' '),
  );
}

describe('assessment skeletons', () => {
  const variants: [string, Type<unknown>, string][] = [
    ['list', AssessmentsListSkeleton, 'Carregando o histórico…'],
    ['detail', AssessmentDetailSkeleton, 'Carregando a avaliação…'],
    ['form', AssessmentFormSkeleton, 'Carregando a avaliação…'],
  ];

  describe.each(variants)('%s skeleton', (_name, component, label) => {
    it('announces the wait through the loading frame and hides the shapes', () => {
      const fixture = render(component);
      const frame = fixture.debugElement.query(By.directive(LoadingFrame))
        .componentInstance as LoadingFrame;

      expect(frame.label()).toBe(label);
      expect(select(fixture, '[role="status"]').map((e) => e.textContent?.trim())).toEqual([label]);
      expect(select(fixture, 'app-loading-frame')[0].getAttribute('aria-busy')).toBe('true');
      expect(select(fixture, '.shape')[0].getAttribute('aria-hidden')).toBe('true');
    });

    it('draws every placeholder as a shared skeleton surface', () => {
      const fixture = render(component);
      const placeholders = select(fixture, '[appSkeleton]');

      expect(placeholders.length).toBeGreaterThan(0);
      expect(placeholders.every((e) => e.classList.contains('ui-skeleton'))).toBe(true);
    });
  });

  it('draws three history records with a date and a source each', () => {
    const fixture = render(AssessmentsListSkeleton);
    const records = select(fixture, '.ui-group > .sk-record');

    expect(records).toHaveLength(3);
    for (const record of records) {
      expect(shapes(Array.from(record.children) as HTMLElement[])).toEqual([
        'sk-date',
        'sk-source',
      ]);
    }
  });

  it('draws the header, actions, context and measures of one assessment', () => {
    const fixture = render(AssessmentDetailSkeleton);

    expect(shapes(select(fixture, '.sk-head > [appSkeleton]'))).toEqual(['sk-title', 'sk-origin']);
    expect(shapes(select(fixture, '.sk-detail > [appSkeleton]'))).toEqual([
      'sk-go',
      'sk-transfer',
      'sk-context',
      'sk-measures',
    ]);
  });

  it('draws two field cards with a legend and three labelled inputs each', () => {
    const fixture = render(AssessmentFormSkeleton);
    const cards = select(fixture, '.sk-form > .sk-fieldset.ui-card');
    const field = ['sk-field-label', 'sk-field-input'];

    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(shapes(Array.from(card.children) as HTMLElement[])).toEqual([
        'sk-legend',
        ...field,
        ...field,
        ...field,
      ]);
    }
  });
});
