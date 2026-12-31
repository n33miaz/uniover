import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../../shared/ui/skeleton/loading-frame';
import { ExerciseDetailSkeleton } from './detail-skeleton';

describe('ExerciseDetailSkeleton', () => {
  function render() {
    const fixture = TestBed.createComponent(ExerciseDetailSkeleton);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('renders the loading frame with its localized label', () => {
    const { fixture, el } = render();

    const frame = fixture.debugElement.query(By.directive(LoadingFrame))
      .componentInstance as LoadingFrame;
    expect(frame.label()).toBe('Carregando o exercício…');
    expect(el.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'Carregando o exercício…',
    );
  });

  it('lays out the placeholders of the exercise page', () => {
    const { el } = render();
    const detail = el.querySelector('app-loading-frame .sk-detail') as HTMLElement;

    expect(detail).not.toBeNull();
    expect(detail.querySelectorAll('.sk-visuals > .sk-figure')).toHaveLength(2);
    expect(detail.querySelectorAll('.sk-chips > .sk-chip')).toHaveLength(3);
    expect(detail.querySelectorAll(':scope > .sk-name')).toHaveLength(1);
    expect(detail.querySelectorAll(':scope > .sk-action')).toHaveLength(1);
    const parts = detail.querySelectorAll(':scope > .sk-part');
    expect(parts).toHaveLength(2);
    expect(parts[0].querySelector('.sk-label')).not.toBeNull();
    expect(parts[0].querySelector('.sk-steps')).not.toBeNull();
    expect(parts[1].querySelector('.sk-label')).not.toBeNull();
    expect(parts[1].querySelector('.sk-facts')).not.toBeNull();
  });

  it('gives every placeholder a class with the sk- prefix', () => {
    const { el } = render();
    const placeholders = Array.from(el.querySelectorAll('.sk-detail [appSkeleton]'));

    expect(placeholders).toHaveLength(11);
    for (const placeholder of placeholders) {
      const own = Array.from(placeholder.classList).filter((name) => name !== 'ui-skeleton');
      expect(own).toHaveLength(1);
      expect(own[0]).toMatch(/^sk-/);
    }
  });
});
