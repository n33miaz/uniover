import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { LocalExercise } from '../data/catalog/exercise';
import { HowToSheet } from './how-to-sheet';

const TWO_POSES = 'supino-reto-com-barra';
const ONE_POSE = 'prancha';
const NO_ART = 'exercicio-sem-figura';
const NO_STEPS_TEXT = 'Este exercício ainda não tem passo a passo.';

function exercise(overrides: Partial<LocalExercise> = {}): LocalExercise {
  return {
    name: 'Supino Reto',
    slug: TWO_POSES,
    instructions: ['Deite no banco.', 'Empurre a barra.'],
    ...overrides,
  } as LocalExercise;
}

async function open(overrides: Partial<LocalExercise> = {}) {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const fixture = TestBed.createComponent(HowToSheet);
  fixture.componentRef.setInput('exercise', exercise(overrides));
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const steps = () =>
    Array.from(element.querySelectorAll('ol li'), (step) => step.textContent!.trim());
  const change = async (next: Partial<LocalExercise>) => {
    fixture.componentRef.setInput('exercise', exercise(next));
    await fixture.whenStable();
  };
  return { element, closed, steps, change };
}

describe('HowToSheet', () => {
  it('is headed by the name of the exercise', async () => {
    const { element } = await open();
    expect(element.querySelector('h2')!.textContent!.trim()).toBe('Supino Reto');
  });

  it('lists the steps in the order given, repeated ones included', async () => {
    const instructions = ['Suba.', 'Desça.', 'Suba.'];
    const { element, steps } = await open({ instructions });
    expect(steps()).toEqual(instructions);
    expect(element.querySelector('h3')!.textContent!.trim()).toBe('Passo a Passo');
    expect(element.textContent).not.toContain(NO_STEPS_TEXT);
  });

  it('shows markup in a step as plain text', async () => {
    const { element, steps } = await open({ instructions: ['<b>Força</b>'] });
    expect(steps()).toEqual(['<b>Força</b>']);
    expect(element.querySelector('ol b')).toBeNull();
  });

  it('says there are no steps yet, and still shows the drawing', async () => {
    const { element } = await open({ instructions: [] });
    expect(element.textContent).toContain(NO_STEPS_TEXT);
    expect(element.querySelector('ol')).toBeNull();
    expect(element.querySelector('h3')).toBeNull();
    expect(element.querySelector('app-exercise-illustration img')).not.toBeNull();
  });

  it.each([
    [TWO_POSES, 2, 'Everkinetic'],
    [ONE_POSE, 1, 'Open Exercise Art'],
  ])('shows the drawing of %s with its credit', async (slug, poses, source) => {
    const { element } = await open({ slug });
    expect(element.querySelectorAll('app-exercise-illustration img')).toHaveLength(poses);
    expect(element.querySelector('app-exercise-credit-line')!.textContent).toContain(source);
  });

  it.each([NO_ART, '', 'constructor'])(
    'shows only the text for the slug "%s", which has no drawing',
    async (slug) => {
      const { element, steps } = await open({ slug });
      expect(element.querySelector('app-exercise-illustration')).toBeNull();
      expect(element.querySelector('app-exercise-credit-line')).toBeNull();
      expect(steps()).toHaveLength(2);
    },
  );

  it('still opens with neither drawing nor steps', async () => {
    const { element } = await open({ slug: NO_ART, instructions: [] });
    expect(element.querySelector('.art')).toBeNull();
    expect(element.textContent).toContain(NO_STEPS_TEXT);
  });

  it('follows the exercise when it changes', async () => {
    const { element, steps, change } = await open();
    await change({ name: 'Remada', slug: NO_ART, instructions: [] });
    expect(element.querySelector('h2')!.textContent!.trim()).toBe('Remada');
    expect(element.querySelector('.art')).toBeNull();
    expect(steps()).toEqual([]);

    await change({ slug: ONE_POSE, instructions: ['Segure.'] });
    expect(element.querySelector('.art img')).not.toBeNull();
    expect(steps()).toEqual(['Segure.']);
    expect(element.textContent).not.toContain(NO_STEPS_TEXT);
  });

  it('tells the parent once when it is closed', async () => {
    const { element, closed } = await open();
    const dismiss = Array.from(element.querySelectorAll('button')).find(
      (button) => button.textContent!.trim() === 'Fechar',
    )!;
    expect(closed).not.toHaveBeenCalled();
    dismiss.click();
    dismiss.click();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
