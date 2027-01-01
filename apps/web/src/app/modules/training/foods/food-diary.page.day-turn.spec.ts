import { signal, type WritableSignal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { FakeRuntime } from '../../../core/offline-queue/queue-test-kit';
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
