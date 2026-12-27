import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CatalogRepository } from '../../data/catalog/catalog-repository';
import { TrainingSync } from '../../data/sync/training-sync';
import { localExercise } from '../../data/sync/training-test-kit';
import type { LocalSession, LocalSet } from '../../data/sessions/session';
import { catalog, eventually, setupScreen } from '../../shell/screen-test-kit';
import { ExerciseLibraryPage, PAGE_SIZE, SEARCH_URL_DELAY_MS } from './library.page';

const AT = 1_760_000_000_000;

describe('ExerciseLibraryPage', () => {
  // An address write that outlives the page fires after jsdom is gone and fails the whole run.
  const addressWrites = new Set<unknown>();

  beforeEach(() => {
    addressWrites.clear();
    const set = globalThis.setTimeout;
    const clear = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, ms?: number) => {
      if (ms !== SEARCH_URL_DELAY_MS) return set(handler, ms);
      const id = set(() => {
        addressWrites.delete(id);
        handler();
      }, ms);
      addressWrites.add(id);
      return id;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation((id) => {
      addressWrites.delete(id);
      clear(id);
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.mocked(globalThis.setTimeout).mockRestore();
    vi.mocked(globalThis.clearTimeout).mockRestore();
    const pending = [...addressWrites] as ReturnType<typeof setTimeout>[];
    pending.forEach((id) => clearTimeout(id));
    expect(pending, 'address writes left pending after the page was destroyed').toHaveLength(0);
  });

  async function open(url = '/treino/exercicios', rows = catalog()) {
    const kit = await setupScreen([{ path: 'treino/exercicios', component: ExerciseLibraryPage }]);
    await kit.trainingDb.exercises.bulkPut(rows);
    const harness = await kit.harness();
    await harness.navigateByUrl(url, ExerciseLibraryPage);
    const el = harness.routeNativeElement as HTMLElement;
    return { ...kit, fixture: harness.fixture, el, router: TestBed.inject(Router) };
  }

  /** O endereço do navegador (a tela o escreve sem navegar pelo roteador). */
  const path = () => TestBed.inject(Location).path();
  const names = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.list .name')).map((node) => node.textContent?.trim());
  const rows = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLAnchorElement>('.list .ui-row'));
  const count = (el: HTMLElement) => el.querySelector('.number')?.textContent?.trim();
  const search = (el: HTMLElement) => el.querySelector<HTMLInputElement>('input[type="search"]')!;
  const filter = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('.filter')).find((button) =>
      button.getAttribute('aria-label')?.startsWith(label),
    )!;
  const shown = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.filter')).map((button) => button.textContent?.trim());

  /** Abre a folha de um filtro e toca na opção. */
  function choose(
    fixture: { detectChanges(): void },
    el: HTMLElement,
    label: string,
    option: string,
  ) {
    filter(el, label).click();
    fixture.detectChanges();
    Array.from(el.querySelectorAll<HTMLButtonElement>('dialog .ui-row'))
      .find((button) => button.textContent?.trim() === option)!
      .click();
    fixture.detectChanges();
  }

  function type(el: HTMLElement, value: string) {
    const input = search(el);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  it('lists the catalog by name, with the group, the equipment and how many there are', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(names(el)).toHaveLength(5));
    expect(names(el)).toEqual([
      'Agachamento livre',
      'Elevação lateral',
      'Prancha isométrica',
      'Supino inclinado com halteres',
      'Supino reto com barra',
    ]);
    expect(count(el)).toBe('5 exercícios');
    expect(el.textContent).not.toContain('Catálogo em português');
    expect(rows(el)[4].querySelector('.sub')?.textContent).toContain('Peito · Barra');
  });

  it('rereads the catalog once after the typing stops, not on every letter', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(names(el)).toHaveLength(5));
    const reread = vi.spyOn(TestBed.inject(CatalogRepository), 'search');

    for (const partial of ['i', 'in', 'incl', 'inclin']) type(el, partial);
    // O campo mostra o que foi digitado na hora; a lista espera a pausa.
    expect(search(el).value).toBe('inclin');
    expect(reread).not.toHaveBeenCalled();

    await eventually(fixture, () => expect(names(el)).toEqual(['Supino inclinado com halteres']));
    expect(reread).toHaveBeenCalledTimes(1);
  });

  it('links each row to the exercise sheet', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    expect(rows(el)[4].getAttribute('href')).toBe('/treino/exercicios/supino-reto');
  });

  it('puts the exercise illustration at the left edge of each catalog row', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));

    const row = rows(el)[4];
    const body = row.querySelector('app-exercise-row-body')!;
    expect(body.firstElementChild?.classList.contains('thumb')).toBe(true);
    expect(row.querySelector('.thumb img')?.getAttribute('src')).toContain(
      '/exercise-art/0042-relaxation.webp',
    );
    expect(getComputedStyle(row.querySelector('.thumb')!).width).toBe('64px');
  });

  it('uses a neutral placeholder when an exercise has no illustration', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));

    const plank = rows(el).find((row) => row.textContent?.includes('Prancha'))!;
    expect(plank.querySelector('.thumb img')).toBeNull();
    expect(plank.querySelector('.thumb .placeholder app-training-glyph')).not.toBeNull();
  });

  it('finds an exercise without accent and without case, and writes the search in the address', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    type(el, 'ELEVACAO');
    await eventually(fixture, () => expect(names(el)).toEqual(['Elevação lateral']));
    expect(count(el)).toBe('1 exercício');
    await vi.waitFor(() => expect(path()).toContain('q=ELEVACAO'), { timeout: 2000 });
  });

  it('combines the group and the equipment, both in the address', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    choose(fixture, el, 'Filtrar por grupo muscular', 'Peito');
    await eventually(fixture, () => expect(rows(el)).toHaveLength(2));
    expect(shown(el)).toEqual(['Peito', 'Equipamento']);

    choose(fixture, el, 'Equipamento', 'Halteres');
    await eventually(fixture, () => expect(names(el)).toEqual(['Supino inclinado com halteres']));
    await vi.waitFor(() => expect(path()).toMatch(/group=chest.*equipment=dumbbell/), {
      timeout: 2000,
    });
    expect(count(el)).toBe('1 exercício');
  });

  it('opens already filtered when the address has filters, and fills the search box', async () => {
    const { fixture, el } = await open('/treino/exercicios?q=supino&group=chest&equipment=barbell');
    await eventually(fixture, () => expect(names(el)).toEqual(['Supino reto com barra']));
    expect(search(el).value).toBe('supino');
    expect(shown(el)).toEqual(['Peito', 'Barra']);
    expect(filter(el, 'Equipamento').getAttribute('aria-label')).toBe('Equipamento: Barra');
  });

  it('shows a muscle from the body map as a chip that one touch takes away', async () => {
    const { fixture, el } = await open('/treino/exercicios?muscle=shoulders');
    await eventually(fixture, () => expect(names(el)).toEqual(['Elevação lateral']));
    const remove = filter(el, 'Tirar o filtro de músculo');
    expect(remove.textContent).toContain('Músculo: Ombros');
    remove.click();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    expect(shown(el)).toEqual(['Grupo muscular', 'Equipamento']);
    await vi.waitFor(() => expect(path()).not.toContain('muscle'), { timeout: 2000 });
  });

  it('follows the address when it changes from outside (the back button)', async () => {
    const { fixture, el, router } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    await router.navigateByUrl('/treino/exercicios?q=agachamento');
    await eventually(fixture, () => expect(names(el)).toEqual(['Agachamento livre']));
    expect(search(el).value).toBe('agachamento');
  });

  it('reads "seu último" only for the rows on screen, and says nothing for the rest', async () => {
    const kit = await setupScreen([{ path: 'treino/exercicios', component: ExerciseLibraryPage }]);
    await kit.trainingDb.exercises.bulkPut(catalog());
    const session: LocalSession = {
      id: 's1',
      routineId: null,
      startedAt: AT,
      finishedAt: AT + 3_000_000,
      note: '',
      feeling: null,
      deviceId: 'd',
      updatedAt: AT,
      clientUpdatedAt: AT,
      deletedAt: null,
    };
    const set = (id: string, weightKg: number, reps: number, position: number): LocalSet => ({
      id,
      sessionId: 's1',
      exerciseId: 'supino-reto',
      position,
      setType: 'work',
      weightKg,
      reps,
      durationS: null,
      rir: null,
      rpe: null,
      note: '',
      completedAt: AT + position * 60_000,
      updatedAt: AT,
      clientUpdatedAt: AT,
      deletedAt: null,
    });
    await kit.trainingDb.sessions.put(session);
    await kit.trainingDb.sets.bulkPut([set('a', 40, 10, 1), set('b', 42.5, 8, 2)]);
    const harness = await kit.harness();
    await harness.navigateByUrl('/treino/exercicios', ExerciseLibraryPage);
    const el = harness.routeNativeElement as HTMLElement;
    await eventually(harness.fixture, () =>
      expect(rows(el)[4].querySelector('.sub')?.textContent).toContain('seu último: 42,5 kg × 8'),
    );
    expect(rows(el)[0].querySelector('.sub')?.textContent).not.toMatch(/registro|último/);
  });

  it('shows 50 rows at a time and the rest after "Mostrar Mais"', async () => {
    const extra = Array.from({ length: 70 }, (_, n) =>
      localExercise(`extra-${n}`, { name: `Extra ${String(n).padStart(2, '0')}` }),
    );
    const { fixture, el } = await open('/treino/exercicios', [...catalog(), ...extra]);
    await eventually(fixture, () => expect(rows(el)).toHaveLength(PAGE_SIZE));
    const more = el.querySelector<HTMLButtonElement>('.more')!;
    expect(more.textContent).toContain('Mostrar Mais (25)');
    more.click();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(75));
    expect(el.querySelector('.more')).toBeNull();
  });

  it('explains an empty catalog and offers to download it again', async () => {
    const { fixture, el } = await open('/treino/exercicios', []);
    await eventually(fixture, () =>
      expect(el.textContent).toContain('O Catálogo Ainda Não Chegou'),
    );
    // "0 exercícios" seria falso: o catálogo só não chegou.
    expect(count(el)).toBeUndefined();
    const pull = vi.spyOn(TestBed.inject(TrainingSync), 'pullNow').mockResolvedValue();
    const retry = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.includes('Tentar de Novo'),
    )!;
    retry.click();
    expect(pull).toHaveBeenCalledOnce();
  });

  it('shows an error with "Tentar de Novo" when the local read fails, and reads again on tap', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(names(el)).toHaveLength(5));
    const repository = TestBed.inject(CatalogRepository);
    const real = repository.search.bind(repository);
    vi.spyOn(repository, 'search').mockRejectedValueOnce(new Error('indexeddb unavailable'));
    type(el, 'supino');
    await eventually(fixture, () => expect(el.textContent).toContain('Os Exercícios Não Abriram'));
    expect(count(el)).toBeUndefined();
    vi.spyOn(repository, 'search').mockImplementation(real);
    Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Tentar de Novo'))!
      .click();
    await eventually(fixture, () => expect(names(el)).toHaveLength(2));
    expect(el.textContent).not.toContain('Os Exercícios Não Abriram');
  });

  it('says nothing was found, and offers to clear the filters or to create the exercise from the search', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    type(el, 'zzzz');
    await eventually(fixture, () => expect(el.textContent).toContain('Nenhum Exercício Achado'));
    // O título já diz que não há nada: a contagem fica só para o leitor de tela.
    expect(el.querySelector('.ui-visually-hidden .number')).not.toBeNull();
    const create = el.querySelector<HTMLAnchorElement>('.empty a')!;
    expect(create.textContent).toContain('Criar “zzzz”');
    expect(create.getAttribute('href')).toBe('/treino/exercicios/novo?nome=zzzz');
    const clear = Array.from(el.querySelectorAll<HTMLButtonElement>('.empty button')).find(
      (button) => button.textContent?.includes('Limpar Filtros'),
    )!;
    clear.click();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    expect(search(el).value).toBe('');
  });

  it('announces the count politely, and every control has a name', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    expect(el.querySelector('.number')?.getAttribute('role')).toBe('status');
    expect(search(el).labels?.[0]?.textContent).toContain('Buscar exercício');
    expect(
      Array.from(el.querySelectorAll('.filter')).map((node) => node.getAttribute('aria-label')),
    ).toEqual(['Filtrar por grupo muscular', 'Equipamento']);
    expect(el.querySelector('a[href$="/novo"]')?.getAttribute('aria-label')).toBe('Novo exercício');
    expect(el.querySelector('a[href$="/mapa"]')?.getAttribute('aria-label')).toBe('Mapa do Treino');
  });

  it('leaves no address write pending when the page is destroyed after typing and picking a filter', async () => {
    const { fixture, el } = await open();
    await eventually(fixture, () => expect(rows(el)).toHaveLength(5));
    const write = vi.spyOn(TestBed.inject(Location), 'replaceState');

    type(el, 'zzzz');
    choose(fixture, el, 'Filtrar por grupo muscular', 'Peito');
    expect(write).toHaveBeenCalledTimes(1);

    fixture.destroy();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(write).toHaveBeenCalledTimes(1);
  });
});
