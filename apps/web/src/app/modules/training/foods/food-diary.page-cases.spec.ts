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
});
