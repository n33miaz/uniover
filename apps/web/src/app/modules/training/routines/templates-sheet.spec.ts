import { TestBed } from '@angular/core/testing';
import type { RoutineTemplatesDto } from '../data/routines/routine';
import { seedCatalog, setupRoutines, TEMPLATES_DTO } from '../data/routines/routine-data-test-kit';
import type { TemplateResult } from '../data/routines/routine-repository';
import { eventually } from '../shell/screen-test-kit';
import { TemplateCreated, TemplatesSheet } from './templates-sheet';

const [DUO] = TEMPLATES_DTO.items;
const SLUGS = ['supino', 'crucifixo', 'rosca', 'triceps'];

/** Um modelo por forma: semana definida com descrição longa, e uma ficha só sem dias. */
const VARIED: RoutineTemplatesDto = {
  items: [
    {
      ...DUO,
      id: 'semana',
      name: 'Semana',
      description: 'Resumo curto.\n\nPrimeiro detalhe.\n\nSegundo detalhe.',
      routines: [
        { ...DUO.routines[0], weekdays: [1, 2, 3] },
        { ...DUO.routines[1], weekdays: [5] },
      ],
    },
    {
      ...DUO,
      id: 'solo',
      name: 'Solo',
      description: 'Uma ficha.',
      routines: [DUO.routines[0]],
    },
  ],
};

describe('TemplatesSheet', () => {
  function mount(prepare: (kit: ReturnType<typeof setupRoutines>) => void = () => undefined) {
    const kit = setupRoutines();
    prepare(kit);
    const fixture = TestBed.createComponent(TemplatesSheet);
    const created: TemplateCreated[] = [];
    const closed = vi.fn();
    fixture.componentInstance.created.subscribe((event) => created.push(event));
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { ...kit, fixture, el, created, closed };
  }

  type Mounted = ReturnType<typeof mount>;

  const rows = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLButtonElement>('.ui-row'));
  const button = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === label,
    );
  const textOf = (el: HTMLElement, selector: string) =>
    Array.from(el.querySelectorAll(selector)).map((node) =>
      node.textContent?.replace(/\s+/g, ' ').trim(),
    );
  const alert = (el: HTMLElement) => el.querySelector('[role="alert"]')?.textContent?.trim();

  async function loaded({ fixture, el }: Mounted, count = 1) {
    await eventually(fixture, () => expect(rows(el)).toHaveLength(count));
  }

  async function choose({ fixture, el }: Mounted, label = 'Usar Este Modelo') {
    rows(el)[0].click();
    fixture.detectChanges();
    button(el, label)!.click();
    fixture.detectChanges();
  }

  it('shows the skeleton only while the templates are loading', async () => {
    let answer!: (dto: RoutineTemplatesDto) => void;
    const { fixture, el } = mount(({ api }) => {
      api.templates = () => new Promise((resolve) => (answer = resolve));
    });

    expect(el.querySelector('app-training-rows-skeleton')).not.toBeNull();
    expect(rows(el)).toHaveLength(0);
    expect(el.querySelector('.sheet-note')).toBeNull();

    answer(TEMPLATES_DTO);

    await eventually(fixture, () => {
      expect(el.querySelector('app-training-rows-skeleton')).toBeNull();
      expect(rows(el)).toHaveLength(1);
      expect(el.querySelector('.sheet-note')).not.toBeNull();
    });
  });

  it('loads again from the retry button after a failure with nothing to show', async () => {
    const { fixture, el, api } = mount((kit) => (kit.api.failing = true));
    await eventually(fixture, () =>
      expect(alert(el)).toContain('Não deu para carregar os modelos'),
    );
    expect(el.querySelector('app-training-rows-skeleton')).toBeNull();

    api.failing = false;
    button(el, 'Tentar de Novo')!.click();

    await eventually(fixture, () => expect(rows(el)).toHaveLength(1));
    expect(alert(el)).toBeUndefined();
    expect(button(el, 'Tentar de Novo')).toBeUndefined();
    expect(api.calls).toBe(2);
  });

  it('keeps the first paragraph in the row and the others in the details', async () => {
    const sheet = mount(({ api }) => (api.dto = VARIED));
    await loaded(sheet, 2);
    const { fixture, el } = sheet;

    expect(textOf(el, '.ui-row-sub')).toEqual(['Resumo curto.', 'Uma ficha.']);
    expect(textOf(el, '.ui-chip')).toEqual(['2 treinos', '1 treino']);

    rows(el)[0].click();
    fixture.detectChanges();
    const note = el.querySelector('.template-details p:not(.weekly-plan)');
    expect(note?.textContent).toBe('Primeiro detalhe.\n\nSegundo detalhe.');
  });

  it('previews the days of each routine and of the week', async () => {
    const sheet = mount(({ api }) => (api.dto = VARIED));
    await loaded(sheet, 2);
    const { fixture, el } = sheet;

    rows(el)[0].click();
    fixture.detectChanges();

    expect(textOf(el, '.routine-preview li span:last-child')).toEqual(['Seg–qua', 'Sex']);
    expect(textOf(el, '.weekly-plan')).toEqual([
      'Este modelo organiza a semana assim: Seg–qua Peito · Sex Braços.',
    ]);
  });

  it('opens one template at a time and closes it on a second tap', async () => {
    const sheet = mount(({ api }) => (api.dto = VARIED));
    await loaded(sheet, 2);
    const { fixture, el } = sheet;
    const expanded = () => rows(el).map((row) => row.getAttribute('aria-expanded'));
    const details = () => Array.from(el.querySelectorAll('.template-details'), (node) => node.id);
    const tap = (index: number) => {
      rows(el)[index].click();
      fixture.detectChanges();
    };

    expect(expanded()).toEqual(['false', 'false']);
    tap(0);
    expect(expanded()).toEqual(['true', 'false']);
    expect(details()).toEqual([rows(el)[0].getAttribute('aria-controls')]);
    tap(1);
    expect(expanded()).toEqual(['false', 'true']);
    expect(details()).toEqual([rows(el)[1].getAttribute('aria-controls')]);
    // Sem parágrafos além do resumo, não há nota vazia.
    expect(el.querySelector('.template-details p:not(.weekly-plan)')).toBeNull();
    tap(1);
    expect(expanded()).toEqual(['false', 'false']);
    expect(details()).toEqual([]);
  });

  it('closes without creating anything on cancel', async () => {
    const sheet = mount();
    await loaded(sheet);
    const { el, closed, created, outbox } = sheet;

    button(el, 'Cancelar')!.click();

    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(created).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it('reports the program it created, with what was left out, and closes', async () => {
    const sheet = mount();
    await seedCatalog(sheet.trainingDb, ['supino', 'crucifixo', 'rosca']);
    await loaded(sheet);
    const { created, closed } = sheet;

    await choose(sheet);

    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(created).toEqual([
      { name: 'Duplo', count: 2, missing: 1, draft: false, historical: false, program: true },
    ]);
  });

  it('reports the historical template as a draft that is not the program', async () => {
    const sheet = mount(({ api }) => {
      api.dto = { items: [{ ...DUO, id: 'historical-ab' }] };
    });
    await seedCatalog(sheet.trainingDb, SLUGS);
    await loaded(sheet);
    const { created, closed, repository } = sheet;

    await choose(sheet, 'Criar Este Rascunho Parcial');

    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(created).toEqual([
      { name: 'Duplo', count: 2, missing: 0, draft: true, historical: true, program: false },
    ]);
    expect(await repository.activeProgramId()).toBeNull();
  });

  it('holds every choice while one is being created', async () => {
    const sheet = mount(({ api }) => (api.dto = VARIED));
    await loaded(sheet, 2);
    const { fixture, el, repository } = sheet;
    let finish!: (result: TemplateResult) => void;
    const select = vi
      .spyOn(repository, 'selectProgram')
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));

    await choose(sheet);
    const create = button(el, 'Usar Este Modelo')!;
    expect(create.disabled).toBe(true);
    expect(rows(el).map((row) => row.disabled)).toEqual([true, true]);
    create.click();
    expect(select).toHaveBeenCalledTimes(1);

    finish({ status: 'storage-full' });

    await eventually(fixture, () => expect(create.disabled).toBe(false));
    expect(rows(el).map((row) => row.disabled)).toEqual([false, false]);
  });

  it.each<[TemplateResult, string]>([
    [{ status: 'no-exercises', missing: SLUGS }, 'Nenhum exercício deste modelo'],
    [{ status: 'storage-full' }, 'Sem espaço no aparelho'],
    [{ status: 'template-not-found' }, 'Não deu para carregar os modelos'],
    [{ status: 'templates-unavailable' }, 'Não deu para carregar os modelos'],
  ])('stays open and explains the result $status', async (result, message) => {
    const sheet = mount();
    await loaded(sheet);
    const { fixture, el, created, closed, repository } = sheet;
    vi.spyOn(repository, 'selectProgram').mockResolvedValue(result);

    await choose(sheet);

    await eventually(fixture, () => expect(alert(el)).toContain(message));
    expect(button(el, 'Usar Este Modelo')!.disabled).toBe(false);
    // Os modelos seguem na tela: tentar de novo é escolher outra vez, sem recarregar.
    expect(button(el, 'Tentar de Novo')).toBeUndefined();
    expect(created).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
  });

  it('clears the previous error when the choice is tried again', async () => {
    const sheet = mount();
    await seedCatalog(sheet.trainingDb, SLUGS);
    await loaded(sheet);
    const { fixture, el, closed, repository } = sheet;
    vi.spyOn(repository, 'selectProgram').mockResolvedValueOnce({ status: 'storage-full' });
    await choose(sheet);
    await eventually(fixture, () => expect(alert(el)).toBeDefined());

    button(el, 'Usar Este Modelo')!.click();
    fixture.detectChanges();

    expect(alert(el)).toBeUndefined();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  });
});
