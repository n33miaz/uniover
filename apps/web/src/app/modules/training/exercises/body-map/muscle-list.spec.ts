import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { MuscleId } from '../../domain/taxonomy';
import { MuscleList, type MuscleListGroup } from './muscle-list';

describe('MuscleList', () => {
  let fixture: ComponentFixture<MuscleList>;
  let el: HTMLElement;

  const groups: readonly MuscleListGroup[] = [
    {
      id: 'upper',
      label: 'Parte superior',
      muscles: [
        { id: 'chest' as MuscleId, label: 'Peitoral', count: 41, unit: 'exercícios', selected: true },
        { id: 'lats' as MuscleId, label: 'Dorsais', count: 18, unit: 'exercícios', selected: false },
      ],
    },
    {
      id: 'lower',
      label: 'Parte inferior',
      muscles: [
        { id: 'quads' as MuscleId, label: 'Quadríceps', count: 12, unit: 'exercícios', selected: false },
      ],
    },
  ];

  beforeEach(() => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(MuscleList);
    fixture.componentRef.setInput('groups', groups);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  it('renders every group and muscle with its label, count, and accessible unit', () => {
    const renderedGroups = Array.from(el.querySelectorAll('[role="group"]'));
    expect(renderedGroups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'Parte superior',
      'Parte inferior',
    ]);

    const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('button.chip'));
    expect(buttons.map((button) => button.dataset['muscle'])).toEqual(['chest', 'lats', 'quads']);
    expect(buttons.map((button) => button.querySelector('.muscle-name')?.textContent?.trim())).toEqual([
      'Peitoral',
      'Dorsais',
      'Quadríceps',
    ]);
    expect(buttons.map((button) => button.querySelector('.count')?.textContent?.trim())).toEqual([
      '41 exercícios',
      '18 exercícios',
      '12 exercícios',
    ]);
    expect(buttons.map((button) => button.querySelector('.count .ui-visually-hidden')?.textContent?.trim())).toEqual([
      'exercícios',
      'exercícios',
      'exercícios',
    ]);
  });

  it('reflects the selected state with aria-pressed', () => {
    const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('button.chip'));

    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
    ]);
  });

  it('emits the clicked muscle id', () => {
    const picked = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);

    el.querySelector<HTMLButtonElement>('[data-muscle="lats"]')!.click();

    expect(picked).toHaveBeenCalledExactlyOnceWith('lats');
  });
});
