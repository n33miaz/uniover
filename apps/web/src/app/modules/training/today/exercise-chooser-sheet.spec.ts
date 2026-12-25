import { TestBed } from '@angular/core/testing';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import type { LocalExercise } from '../data/catalog/exercise';
import { localExercise, setupTraining } from '../data/sync/training-test-kit';
import { eventually } from '../shell/screen-test-kit';
import { CHOOSER_PAGE_SIZE, ExerciseChooserSheet } from './exercise-chooser-sheet';

const make = (id: string, primaryMuscles: string[], equipment = 'barbell') =>
  localExercise(id, { name: id, primaryMuscles, equipment });

const catalog = [
  make('supino', ['chest', 'triceps']),
  make('paralelas', ['triceps', 'chest']),
  make('crucifixo', ['chest']),
  make('flexao', ['chest'], 'bodyweight'),
  make('testa', ['triceps']),
  make('remada', ['lats']),
];

const many = Array.from({ length: CHOOSER_PAGE_SIZE + 3 }, (_, index) =>
  make(`supino ${String(index).padStart(2, '0')}`, ['chest']),
);

async function open(inputs: Record<string, unknown> = {}, rows: LocalExercise[] = catalog) {
  setupTraining().pause();
  const repository = TestBed.inject(CatalogRepository);
  await repository.applyRemote(rows);
  const fixture = TestBed.createComponent(ExerciseChooserSheet);
  fixture.componentRef.setInput('heading', 'Escolher');
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const listed = () => Array.from(element.querySelectorAll('.name'), (name) => name.textContent);
  const shows = (names: string[]) => eventually(fixture, () => expect(listed()).toEqual(names));
  const button = (label: string) =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent!.includes(label));
  const click = (label: string) => {
    button(label)!.click();
    fixture.detectChanges();
  };
  const chips = () =>
    Array.from(element.querySelectorAll('.chip'), (chip) => chip.textContent!.trim());
  const type = (text: string) => {
    const input = element.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return { fixture, element, repository, listed, shows, button, click, chips, type };
}

describe('ExerciseChooserSheet', () => {
  afterEach(() => vi.restoreAllMocks());

  it('holds the shape of the list until the catalog is read', async () => {
    vi.spyOn(CatalogRepository.prototype, 'search').mockReturnValue(new Promise(() => undefined));
    const { element } = await open();
    expect(element.querySelector('app-training-rows-skeleton')).not.toBeNull();
    expect(element.textContent).not.toContain('Nenhum exercício achado.');
  });

  it('lists everything by name, and narrows it by muscle group', async () => {
    const { shows, chips, click } = await open();
    await shows(['crucifixo', 'flexao', 'paralelas', 'remada', 'supino', 'testa']);
    expect(chips()[0]).toBe('Todos');

    click('Costas');
    await shows(['remada']);
    click('Todos');
    await shows(['crucifixo', 'flexao', 'paralelas', 'remada', 'supino', 'testa']);
  });

  it('says nothing was found by the search', async () => {
    const { element, fixture, type, shows } = await open();
    type('supi');
    await shows(['supino']);
    type('zzz');
    await eventually(fixture, () =>
      expect(element.querySelector('.none')?.textContent).toContain('Nenhum exercício achado.'),
    );
  });

  it('opens on the muscle being replaced, and can widen to all', async () => {
    const { shows, chips, click } = await open({ muscle: 'lats' });
    await shows(['remada']);
    expect(chips()).toHaveLength(2);
    expect(chips()[1]).toBe('Todos');

    click('Todos');
    await shows(['crucifixo', 'flexao', 'paralelas', 'remada', 'supino', 'testa']);
  });

  it('leaves out the excluded exercises', async () => {
    const { shows } = await open({ muscle: 'chest', excludeIds: ['supino', 'flexao'] });
    await shows(['crucifixo', 'paralelas']);
  });

  it('ranks similar exercises by shared muscles, on the same equipment', async () => {
    const { shows, chips } = await open({ similarTo: catalog[0] });
    await shows(['paralelas', 'crucifixo', 'testa']);
    expect(chips()).toEqual([]);
  });

  it('shows a page at a time, and starts over on a new search', async () => {
    const { fixture, listed, button, click, type } = await open({}, many);
    await eventually(fixture, () => expect(listed()).toHaveLength(CHOOSER_PAGE_SIZE));
    expect(button('Mostrar Mais')!.textContent).toContain('(3)');

    click('Mostrar Mais');
    expect(listed()).toHaveLength(CHOOSER_PAGE_SIZE + 3);
    expect(button('Mostrar Mais')).toBeUndefined();

    type('supino');
    await eventually(fixture, () => expect(listed()).toHaveLength(CHOOSER_PAGE_SIZE));
  });

  it('reads the catalog again when it changes', async () => {
    const { shows, repository } = await open({ muscle: 'lats' });
    await shows(['remada']);
    await repository.applyRemote([make('barra fixa', ['lats'])]);
    await shows(['barra fixa', 'remada']);
  });

  it('ignores an older search that answers late', async () => {
    const answers: ((rows: LocalExercise[]) => void)[] = [];
    vi.spyOn(CatalogRepository.prototype, 'search').mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const { fixture, listed, type } = await open();
    type('rem');
    expect(answers).toHaveLength(2);

    answers[1]([catalog[5]]);
    answers[0](catalog);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(listed()).toEqual(['remada']);
  });

  it('hands over the tapped exercise and closes', async () => {
    const { fixture, shows, click } = await open({ muscle: 'lats' });
    const events: string[] = [];
    fixture.componentInstance.picked.subscribe((exercise) => events.push(exercise.id));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    await shows(['remada']);
    click('remada');
    expect(events).toEqual(['remada', 'closed']);
  });

  it('closes without picking when given up', async () => {
    const { fixture, click } = await open();
    const picked = vi.fn();
    const closed = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    fixture.componentInstance.closed.subscribe(closed);
    click('Cancelar');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(picked).not.toHaveBeenCalled();
  });
});
