import { signal, type WritableSignal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { FakeRuntime } from '../../../core/offline-queue/queue-test-kit';
import { LiveScreenWork } from '../../../core/pwa/live-screen-work';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { FoodRepository } from '../data/foods/food-repository';
import { MealRepository } from '../data/meals/meal-repository';
import { localFood } from '../data/foods/food-data-test-kit';
import { localMeal } from '../data/meals/meal-data-test-kit';
import { dateKey, deviceTimeZone } from '../domain/progress/calendar';
import { FoodDiaryPage } from './food-diary.page';

describe('FoodDiaryPage', () => {
  const food = localFood('food-a', { name: 'Iogurte natural' });
  const entry = localMeal('meal-a', { name: 'Iogurte natural', foodId: food.id });
  let foodRevision: WritableSignal<number>;
  let mealRevision: WritableSignal<number>;
  let runtime: FakeRuntime;
  let foods: {
    revision: ReturnType<WritableSignal<number>['asReadonly']>;
    get: ReturnType<typeof vi.fn>;
    searchLocal: ReturnType<typeof vi.fn>;
    searchOnline: ReturnType<typeof vi.fn>;
    saveOwn: ReturnType<typeof vi.fn>;
  };
  let meals: {
    revision: ReturnType<WritableSignal<number>['asReadonly']>;
    today: ReturnType<typeof vi.fn>;
    entriesOf: ReturnType<typeof vi.fn>;
    addEntry: ReturnType<typeof vi.fn>;
    editEntry: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    TestBed.resetTestingModule();
  });

  async function open(saved: (typeof entry)[] = []) {
    foodRevision = signal(0);
    mealRevision = signal(0);
    runtime = new FakeRuntime();
    runtime.time = new Date(2026, 9, 23, 22).getTime();
    foods = {
      revision: foodRevision.asReadonly(),
      get: vi.fn(async (id: string) => (id === food.id ? food : undefined)),
      searchLocal: vi.fn(async (query: string) =>
        query.toLowerCase().includes('iogurte') ? [food] : [],
      ),
      searchOnline: vi.fn(async () => ({ status: 'ok', foods: [food] })),
      saveOwn: vi.fn(async () => ({ status: 'saved', food })),
    };
    meals = {
      revision: mealRevision.asReadonly(),
      today: vi.fn(() => dateKey(runtime.now(), deviceTimeZone())),
      entriesOf: vi.fn(async () => saved),
      addEntry: vi.fn(async () => ({ status: 'saved', entry })),
      editEntry: vi.fn(async () => ({ status: 'saved', entry })),
      softDelete: vi.fn(async () => ({ status: 'saved', entry })),
    };
    TestBed.configureTestingModule({
      imports: [FoodDiaryPage],
      providers: [
        provideRouter([]),
        { provide: FoodRepository, useValue: foods },
        { provide: MealRepository, useValue: meals },
        { provide: QUEUE_RUNTIME, useValue: runtime },
      ],
    });
    const fixture = TestBed.createComponent(FoodDiaryPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  function button(fixture: ComponentFixture<FoodDiaryPage>, label: string): HTMLButtonElement {
    const element = fixture.nativeElement as HTMLElement;
    const found = Array.from(element.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  }

  /** O formulário mora na folha que o botão do dia abre. */
  async function openForm(saved: (typeof entry)[] = []) {
    const fixture = await open(saved);
    add(fixture);
    return fixture;
  }

  function add(fixture: ComponentFixture<FoodDiaryPage>): void {
    button(fixture, 'Adicionar Refeição').click();
    fixture.detectChanges();
  }

  it('does not repeat remote search when applying results increments the food revision', async () => {
    const fixture = await openForm();
    const input = fixture.nativeElement.querySelector('#food-search') as HTMLInputElement;
    input.value = 'iogurte';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();

    button(fixture, 'Buscar').click();
    await vi.waitFor(() => expect(foods.searchOnline).toHaveBeenCalledTimes(1));
    foodRevision.update((value) => value + 1);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(foods.searchOnline).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.textContent).toContain('Iogurte natural');
  });

  it('clears the remote search warning and shows the result when retrying the same query', async () => {
    const fixture = await openForm();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector('#food-search') as HTMLInputElement;
    const query = 'iogurte';
    foods.searchLocal.mockResolvedValue([]);
    foods.searchOnline
      .mockResolvedValueOnce({ status: 'unavailable', foods: [] })
      .mockResolvedValueOnce({ status: 'ok', foods: [food] });

    input.value = query;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();

    button(fixture, 'Buscar').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.querySelector('.search-field [role="status"]')?.textContent).toContain(
      'Não foi possível consultar o catálogo externo.',
    );
    expect(root.querySelector('.food-results')).toBeNull();

    button(fixture, 'Buscar').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(foods.searchOnline.mock.calls).toEqual([[query], [query]]);
    expect(root.querySelector('.search-field [role="status"]')).toBeNull();
    expect(root.querySelector('.food-results')?.textContent).toContain(food.name);
  });

  it('keeps a long food name available in its title in the diary and search results', async () => {
    const fixture = await open();
    const name = 'Iogurte Natural Integral Sem Lactose com Granola de Castanhas e Frutas Vermelhas';
    const longEntry = localMeal('meal-long', { name, foodId: food.id });
    const longFood = localFood('food-long', { name });
    meals.entriesOf.mockResolvedValue([longEntry]);
    mealRevision.update((value) => value + 1);
    foods.searchOnline.mockResolvedValue({ status: 'ok', foods: [longFood] });
    await fixture.whenStable();
    fixture.detectChanges();

    add(fixture);
    const input = fixture.nativeElement.querySelector('#food-search') as HTMLInputElement;
    input.value = 'iogurte';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button(fixture, 'Buscar').click();
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const titles = Array.from(root.querySelectorAll<HTMLElement>('.food-name'), (el) => el.title);
    expect(titles.filter((title) => title === name)).toHaveLength(2);
  });

  it('selects the own food just saved even when saving it bumps the food revision with an empty search', async () => {
    const fixture = await openForm();
    const own = food;
    foods.saveOwn.mockImplementation(async () => {
      foodRevision.update((value) => value + 1);
      await fixture.whenStable();
      return { status: 'saved', food: own };
    });
    (fixture.nativeElement.querySelector('.own-food summary') as HTMLElement).click();
    fixture.detectChanges();
    const name = fixture.nativeElement.querySelector('#own-name') as HTMLInputElement;
    name.value = 'Iogurte natural';
    name.dispatchEvent(new Event('input'));
    for (const selector of ['#own-kcal', '#own-protein', '#own-carbs', '#own-fat']) {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = '1';
      input.dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
    button(fixture, 'Salvar Alimento').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.selected-food strong')?.textContent).toBe(
        'Iogurte natural',
      );
    });
  });

  it('ignores an older search response after the query changes', async () => {
    const fixture = await openForm();
    let finishOld!: (value: { status: 'ok'; foods: (typeof food)[] }) => void;
    foods.searchOnline.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
    foods.searchOnline.mockImplementationOnce(async () => ({ status: 'ok', foods: [food] }));
    const input = fixture.nativeElement.querySelector('#food-search') as HTMLInputElement;
    input.value = 'iogurte';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button(fixture, 'Buscar').click();
    fixture.detectChanges();

    input.value = 'outro';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button(fixture, 'Buscar').disabled).toBe(false);
    await fixture.whenStable();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    finishOld({ status: 'ok', foods: [localFood('stale', { name: 'Resultado antigo' })] });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Resultado antigo');
    expect(foods.searchOnline).toHaveBeenCalledTimes(2);
  });

  it('keeps the online results when local and online searches finish in either order', async () => {
    const fixture = await openForm();
    const delayedLocal = localFood('local-delayed', { name: 'Resultado local atrasado' });
    const firstRemote = localFood('remote-first', { name: 'Resultado online imediato' });
    let finishLocal!: (value: (typeof food)[]) => void;
    foods.searchLocal.mockImplementationOnce(
      () =>
        new Promise<(typeof food)[]>((resolve) => {
          finishLocal = resolve;
        }),
    );
    foods.searchOnline.mockImplementationOnce(async () => ({ status: 'ok', foods: [firstRemote] }));

    const input = fixture.nativeElement.querySelector('#food-search') as HTMLInputElement;
    input.value = 'iogurte';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button(fixture, 'Buscar').click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Resultado online imediato');
    });
    foodRevision.update((value) => value + 1);
    fixture.detectChanges();
    finishLocal([delayedLocal]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).not.toContain('Resultado local atrasado');
    });

    const immediateLocal = localFood('local-immediate', { name: 'Resultado local imediato' });
    const delayedRemote = localFood('remote-delayed', { name: 'Resultado online atrasado' });
    let finishOnline!: (value: { status: 'ok'; foods: (typeof food)[] }) => void;
    foods.searchLocal.mockImplementationOnce(async () => [immediateLocal]);
    foods.searchOnline.mockImplementationOnce(
      () =>
        new Promise<{ status: 'ok'; foods: (typeof food)[] }>((resolve) => {
          finishOnline = resolve;
        }),
    );

    input.value = 'aveia';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Resultado local imediato');
    });
    button(fixture, 'Buscar').click();
    finishOnline({ status: 'ok', foods: [delayedRemote] });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Resultado online atrasado');
    });
  });

  it('shows a day-load failure with a working retry action', async () => {
    const fixture = await open();
    meals.entriesOf.mockRejectedValueOnce(new Error('database unavailable'));
    await fixture.componentInstance['loadDay']();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Não foi possível ler os lançamentos',
    );

    meals.entriesOf.mockResolvedValueOnce([entry]);
    button(fixture, 'Tentar de Novo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Iogurte natural');
  });

  it('rejects a free-form entry with a blank nutrient instead of treating it as zero', async () => {
    const fixture = await openForm();
    meals.addEntry.mockResolvedValue({ status: 'invalid' });
    button(fixture, 'Lançamento Livre').click();
    fixture.detectChanges();
    const set = (selector: string, value: string) => {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    set('#free-name', 'Refeição informada');
    set('#free-kcal', '0');
    set('#free-protein', '0');
    set('#free-carbs', '0');
    button(fixture, 'Registrar Refeição').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(meals.addEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        nutrition: expect.objectContaining({ kcal: 0, proteinG: 0, carbG: 0, fatG: Number.NaN }),
      }),
    );
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Confira os campos',
    );

    const fat = fixture.nativeElement.querySelector('#free-fat') as HTMLInputElement;
    fat.value = '0';
    fat.dispatchEvent(new Event('input'));
    meals.addEntry.mockResolvedValue({ status: 'saved', entry });
    button(fixture, 'Registrar Refeição').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(meals.addEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nutrition: { kcal: 0, proteinG: 0, carbG: 0, fatG: 0 },
      }),
    );
  });

  it('shows save and own-food failures and clears the busy state', async () => {
    const fixture = await openForm();
    meals.addEntry.mockRejectedValue(new Error('storage unavailable'));
    foods.saveOwn.mockRejectedValue(new Error('storage unavailable'));
    const free = button(fixture, 'Lançamento Livre');
    free.click();
    fixture.detectChanges();
    const name = fixture.nativeElement.querySelector('#free-name') as HTMLInputElement;
    name.value = 'Refeição';
    name.dispatchEvent(new Event('input'));
    for (const selector of ['#free-kcal', '#free-protein', '#free-carbs', '#free-fat']) {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = '0';
      input.dispatchEvent(new Event('input'));
    }
    button(fixture, 'Registrar Refeição').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Confira os campos',
    );
    expect(button(fixture, 'Registrar Refeição').disabled).toBe(false);

    button(fixture, 'Alimento').click();
    fixture.detectChanges();
    const own = fixture.nativeElement.querySelector('#own-name') as HTMLInputElement;
    own.value = 'Alimento';
    own.dispatchEvent(new Event('input'));
    for (const selector of ['#own-kcal', '#own-protein', '#own-carbs', '#own-fat']) {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = '0';
      input.dispatchEvent(new Event('input'));
    }
    const summary = fixture.nativeElement.querySelector('.own-food summary') as HTMLElement;
    summary.click();
    fixture.detectChanges();
    button(fixture, 'Salvar Alimento').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Confira os campos',
    );
  });

  it('shows edit and delete failures without losing the entry', async () => {
    const fixture = await open();
    meals.entriesOf.mockResolvedValue([entry]);
    mealRevision.update((value) => value + 1);
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.entry').click();
    await fixture.whenStable();
    fixture.detectChanges();
    meals.editEntry.mockRejectedValue(new Error('storage unavailable'));
    button(fixture, 'Salvar Alterações').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Confira os campos',
    );
    expect(fixture.nativeElement.textContent).toContain('Iogurte natural');

    meals.softDelete.mockRejectedValue(new Error('storage unavailable'));
    button(fixture, 'Apagar Refeição').click();
    fixture.detectChanges();
    button(fixture, 'Confirmar').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Confira os campos',
    );
    expect(fixture.nativeElement.textContent).toContain('Iogurte natural');
  });

  it('keeps the quantity and the food when the catalog renamed it', async () => {
    const fixture = await open();
    const old = localMeal('meal-b', { name: 'Leite antigo', foodId: food.id, quantityG: 250 });
    meals.entriesOf.mockResolvedValue([old]);
    mealRevision.update((value) => value + 1);
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.entry').click();
    await fixture.whenStable();
    fixture.detectChanges();
    const note = fixture.nativeElement.querySelector('#entry-note') as HTMLInputElement;
    note.value = 'sem açúcar';
    note.dispatchEvent(new Event('input'));
    button(fixture, 'Salvar Alterações').click();

    await vi.waitFor(() => expect(meals.editEntry).toHaveBeenCalled());
    expect(meals.editEntry).toHaveBeenCalledWith(
      'meal-b',
      expect.objectContaining({ foodId: food.id, grams: 250, note: 'sem açúcar' }),
    );
  });

  it('keeps the entries on screen, with no wait, while the same day is read again', async () => {
    const fixture = await open([entry]);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('.entry')).toHaveLength(1);

    let finish!: (entries: (typeof entry)[]) => void;
    meals.entriesOf.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const reading = fixture.componentInstance['loadDay']();
    fixture.detectChanges();
    expect(root.querySelector('app-food-diary-skeleton')).toBeNull();
    expect(root.querySelectorAll('.entry')).toHaveLength(1);
    finish([entry]);
    await reading;
  });

  it('shows only the meals that have entries', async () => {
    const fixture = await open([entry]);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('.meal-group')).toHaveLength(1);
  });

  it('shows the group total without floating point noise', async () => {
    const fixture = await open();
    meals.entriesOf.mockResolvedValue(
      [120.1, 80.2, 35.4].map((kcal, index) => localMeal(`meal-${index}`, { kcal, foodId: null })),
    );
    mealRevision.update((value) => value + 1);
    await fixture.whenStable();
    fixture.detectChanges();

    const totals = Array.from<HTMLElement>(
      fixture.nativeElement.querySelectorAll('.group-heading > span'),
    ).map((total) => total.textContent?.trim());
    expect(totals).toContain('235,7 kcal');
  });

  describe('unsaved work', () => {
    const type = (fixture: ComponentFixture<FoodDiaryPage>, selector: string, value: string) => {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    async function openWithEntry() {
      const fixture = await open();
      meals.entriesOf.mockResolvedValue([entry]);
      mealRevision.update((value) => value + 1);
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture;
    }

    it('is clean when untouched, dirty once a note is typed, and clean again after cancelling', async () => {
      const fixture = await openForm();
      const unsaved = TestBed.inject(UnsavedWork);
      expect(unsaved.hasUnsaved()).toBe(false);

      type(fixture, '#entry-note', 'sem açúcar');
      expect(unsaved.needsConfirmation()).toBe(true);

      // Dia seguinte (ou anterior) recomeça o formulário: o texto digitado não vale mais nada.
      await (
        fixture.componentInstance as unknown as { moveDay(offset: number): Promise<void> }
      ).moveDay(-1);
      fixture.detectChanges();
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('does not count picking another day as live work, so a new version is not held by the day picker', async () => {
      const fixture = await open();
      TestBed.inject(LiveScreenWork).start();
      const unsaved = TestBed.inject(UnsavedWork);
      const day = fixture.nativeElement.querySelector('#diary-day') as HTMLInputElement;
      day.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      day.value = '2020-01-02';
      day.dispatchEvent(new Event('change', { bubbles: true }));
      fixture.detectChanges();
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('does not count opening "Editar" on an existing entry as unsaved work, but counts a change to it', async () => {
      const fixture = await openWithEntry();
      const unsaved = TestBed.inject(UnsavedWork);
      fixture.nativeElement.querySelector('.entry').click();
      await fixture.whenStable();
      fixture.detectChanges();
      await vi.waitFor(() => expect(foods.get).toHaveBeenCalled());
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.sheet-title')?.textContent).toContain('Editar');
      expect(unsaved.hasUnsaved()).toBe(false);

      type(fixture, '#entry-note', 'mudei');
      expect(unsaved.needsConfirmation()).toBe(true);

      button(fixture, 'Cancelar').click();
      fixture.detectChanges();
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('is clean again after an edited entry is saved', async () => {
      const fixture = await openWithEntry();
      const unsaved = TestBed.inject(UnsavedWork);
      fixture.nativeElement.querySelector('.entry').click();
      await fixture.whenStable();
      fixture.detectChanges();
      type(fixture, '#entry-note', 'mudei');
      expect(unsaved.hasUnsaved()).toBe(true);

      button(fixture, 'Salvar Alterações').click();
      await vi.waitFor(() => expect(meals.editEntry).toHaveBeenCalled());
      await fixture.whenStable();
      fixture.detectChanges();
      expect(unsaved.hasUnsaved()).toBe(false);
    });

    it('counts a food picked from the results as unsaved, and the own-food fields typed in the details', async () => {
      const fixture = await openForm();
      const unsaved = TestBed.inject(UnsavedWork);
      (fixture.nativeElement.querySelector('.own-food summary') as HTMLElement).click();
      fixture.detectChanges();
      type(fixture, '#own-name', 'Pão caseiro');
      expect(unsaved.needsConfirmation()).toBe(true);

      button(fixture, 'Salvar Alimento').click();
      await fixture.whenStable();
      fixture.detectChanges();
      // Salvou o alimento: os campos do cadastro limpam, mas o alimento ficou escolhido para o lançamento.
      expect(unsaved.hasUnsaved()).toBe(true);
    });
  });

  describe('day turn', () => {
    const HOUR = 3_600_000;

    afterEach(() => vi.restoreAllMocks());

    const dayField = (fixture: ComponentFixture<FoodDiaryPage>) =>
      fixture.nativeElement.querySelector('#diary-day') as HTMLInputElement;
    const step = (fixture: ComponentFixture<FoodDiaryPage>, label: string) =>
      fixture.nativeElement.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;

    const type = (fixture: ComponentFixture<FoodDiaryPage>, selector: string, value: string) => {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    async function settle(fixture: ComponentFixture<FoodDiaryPage>) {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    /** O app passa a noite em segundo plano (das 22h às 8h, se o teste não diz outra coisa) e volta para a tela. */
    async function resumeNextMorning(fixture: ComponentFixture<FoodDiaryPage>, hours = 10) {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      runtime.advance(hours * HOUR);
      await settle(fixture);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle(fixture);
    }

    async function saveFreeEntry(fixture: ComponentFixture<FoodDiaryPage>) {
      if (!fixture.nativeElement.querySelector('.sheet')) add(fixture);
      button(fixture, 'Lançamento Livre').click();
      fixture.detectChanges();
      type(fixture, '#free-name', 'Café');
      for (const field of ['kcal', 'protein', 'carbs', 'fat']) type(fixture, `#free-${field}`, '1');
      button(fixture, 'Registrar Refeição').click();
      await vi.waitFor(() => expect(meals.addEntry).toHaveBeenCalled());
      await settle(fixture);
    }

    it('moves to the new day when the app is resumed after midnight', async () => {
      const fixture = await open();
      expect(dayField(fixture).value).toBe('2026-10-23');

      await resumeNextMorning(fixture);

      expect(dayField(fixture).value).toBe('2026-10-24');
      expect(meals.entriesOf).toHaveBeenLastCalledWith('2026-10-24');
      expect(step(fixture, 'Dia seguinte').disabled).toBe(true);
      await saveFreeEntry(fixture);
      expect(meals.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ eatenOn: '2026-10-24' }),
      );
    });

    it('moves to the new day at midnight while the page is on screen, night after night', async () => {
      const fixture = await open();

      runtime.advance(2 * HOUR - 1);
      await settle(fixture);
      expect(dayField(fixture).value).toBe('2026-10-23');

      runtime.advance(1);
      await settle(fixture);
      expect(dayField(fixture).value).toBe('2026-10-24');

      runtime.advance(24 * HOUR);
      await settle(fixture);
      expect(dayField(fixture).value).toBe('2026-10-25');

      fixture.destroy();
      expect(runtime.activeTimers).toBe(0);
    });

    it('keeps the day the person chose and accepts the new day as the limit', async () => {
      const fixture = await open();
      step(fixture, 'Dia anterior').click();
      await settle(fixture);

      await resumeNextMorning(fixture);
      expect(dayField(fixture).value).toBe('2026-10-22');

      const field = dayField(fixture);
      field.value = '2026-10-24';
      field.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);
      expect(dayField(fixture).value).toBe('2026-10-24');
      expect(meals.entriesOf).toHaveBeenLastCalledWith('2026-10-24');
    });

    it('keeps the day and the text while a meal is being typed, and moves once it is saved', async () => {
      const fixture = await openForm();
      type(fixture, '#entry-note', 'sem açúcar');

      await resumeNextMorning(fixture);
      expect(dayField(fixture).value).toBe('2026-10-23');
      expect(fixture.nativeElement.querySelector('#entry-note').value).toBe('sem açúcar');
      expect(step(fixture, 'Dia seguinte').disabled).toBe(false);

      await saveFreeEntry(fixture);
      expect(meals.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ eatenOn: '2026-10-23' }),
      );
      expect(dayField(fixture).value).toBe('2026-10-24');
    });

    it('keeps the day while a food is being searched or an entry is open for editing', async () => {
      const fixture = await openForm();
      type(fixture, '#food-search', 'iogurte');
      await resumeNextMorning(fixture);
      expect(dayField(fixture).value).toBe('2026-10-23');

      type(fixture, '#food-search', '');
      await settle(fixture);
      expect(dayField(fixture).value).toBe('2026-10-24');

      meals.entriesOf.mockResolvedValue([entry]);
      mealRevision.update((value) => value + 1);
      await settle(fixture);
      fixture.nativeElement.querySelector('.entry').click();
      await settle(fixture);
      await resumeNextMorning(fixture, 24);
      expect(dayField(fixture).value).toBe('2026-10-24');
      expect(step(fixture, 'Dia seguinte').disabled).toBe(false);
    });
  });
});
