import { TestBed } from '@angular/core/testing';
import { RestMore } from './rest-more';

function restMore(inputs: { record?: string; last?: string; nextSet?: string } = {}) {
  const fixture = TestBed.createComponent(RestMore);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const text = (selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (label: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
  return { fixture, el, text, button };
}

describe('RestMore', () => {
  it('emits the finish actions', () => {
    const { fixture, button } = restMore();
    const exercise = vi.fn();
    const workout = vi.fn();
    fixture.componentInstance.finishExercise.subscribe(exercise);
    fixture.componentInstance.finishWorkout.subscribe(workout);

    button('Concluir Exercício')!.click();
    expect(exercise).toHaveBeenCalledTimes(1);
    expect(workout).not.toHaveBeenCalled();

    button('Concluir Treino')!.click();
    expect(workout).toHaveBeenCalledTimes(1);
    expect(exercise).toHaveBeenCalledTimes(1);
  });

  it('has no details block without references', () => {
    const { el } = restMore();

    expect(el.querySelector('details')).toBeNull();
  });

  it('announces the record in the summary and lists every reference', () => {
    const { el, text } = restMore({
      record: '45 kg × 8',
      last: '42,5 kg × 8',
      nextSet: 'Série 3',
    });

    expect(text('summary')).toBe('Ver recorde e detalhes');
    expect(
      Array.from(el.querySelectorAll('.details p'), (p) =>
        p.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['Recorde 45 kg × 8', 'Última carga 42,5 kg × 8', 'Próxima Série 3']);
  });

  it.each([
    [{ last: '42,5 kg × 8' }, 'Última carga 42,5 kg × 8'],
    [{ nextSet: 'Série 3' }, 'Próxima Série 3'],
  ])('shows series details without a record: %o', (references, line) => {
    const { el, text } = restMore(references);

    expect(text('summary')).toBe('Detalhes da série');
    expect(el.querySelectorAll('.details p')).toHaveLength(1);
    expect(text('.details p')).toBe(line);
  });
});
