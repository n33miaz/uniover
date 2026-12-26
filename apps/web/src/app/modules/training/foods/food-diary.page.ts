import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { FoodRepository } from '../data/foods/food-repository';
import type { LocalFood } from '../data/foods/food';
import { MealRepository } from '../data/meals/meal-repository';
import { type LocalMealEntry, type MealType } from '../data/meals/meal';
import { PrefersReducedMotion } from '../illustrations/prefers-reduced-motion';
import { ProgressSeg, type SegOption } from '../progress/progress-seg';
import { CurrentDay } from '../shell/current-day';
import { TrainingGlyph } from '../shell/training-glyph';
import { DiaryDay } from './diary-day';
import { FoodDiarySkeleton, FoodSearchSkeleton } from './food-diary-skeleton';
import { FoodSearch } from './food-search';
import { MealEntryForm, formatAmount, mealAt } from './meal-entry-form';

@Component({
  selector: 'app-food-diary-page',
  imports: [FoodDiarySkeleton, FoodSearchSkeleton, ProgressSeg, TrainingGlyph],
  template: `
    <section class="page" aria-labelledby="diary-title">
      <h1 id="diary-title" i18n="@@training.food.title">Diário Alimentar</h1>

      <section class="day-card ui-card" aria-label="{{ dayLabel }}">
        <button
          type="button"
          class="day-step ui-btn secondary"
          (click)="moveDay(-1)"
          [attr.aria-label]="previousDayLabel"
        >
          <app-training-glyph class="previous" name="next" />
        </button>
        <label for="diary-day" class="ui-visually-hidden" i18n="@@training.food.day">Dia</label>
        <!-- Escolher o dia só navega: não é trabalho que uma recarga perderia (data-live-work="off"). -->
        <input
          id="diary-day"
          class="ui-input"
          type="date"
          [attr.data-live-work]="'off'"
          [value]="day()"
          (change)="changeDay($event)"
        />
        <button
          type="button"
          class="day-step ui-btn secondary"
          (click)="moveDay(1)"
          [disabled]="day() >= today()"
          [attr.aria-label]="nextDayLabel"
        >
          <app-training-glyph name="next" />
        </button>
      </section>

      @if (!loaded()) {
        <app-food-diary-skeleton />
      } @else if (loadError()) {
        <section class="load-error ui-notice bad" role="alert">
          <p>{{ loadError() }}</p>
          <button
            type="button"
            class="secondary ui-btn"
            (click)="loadDay()"
            i18n="@@training.food.retry"
          >
            Tentar de Novo
          </button>
        </section>
      } @else if (entries().length === 0) {
        <section class="empty ui-card">
          <h2 i18n="@@training.food.empty-title">Nada Registrado Neste Dia</h2>
          <p class="muted" i18n="@@training.food.empty-text">
            Registre a primeira refeição abaixo.
          </p>
        </section>
      } @else {
        @for (group of mealsOfDay(); track group.type) {
          <section class="meal-group ui-card" [attr.aria-labelledby]="'group-' + group.type">
            <div class="group-heading">
              <h2 [id]="'group-' + group.type">{{ group.label }}</h2>
              <span
                >{{ amount(groupKcal(group.type)) }}
                <span i18n="@@training.food.kcal-short">kcal</span></span
              >
            </div>
            @for (entry of groupEntries(group.type); track entry.id) {
              <article class="ui-collapse" [animate.leave]="'leaving'">
                <div class="entry ui-collapse-inner">
                  <div class="entry-main">
                    <strong class="food-name" [attr.title]="entry.name">{{ entry.name }}</strong>
                    <span i18n="@@training.food.entry-quantity"
                      >{{ amount(entry.quantityGrams) }} g · {{ amount(entry.kcal) }} kcal</span
                    >
                    @if (entry.note) {
                      <small>{{ entry.note }}</small>
                    }
                  </div>
                  <div class="entry-actions">
                    @if (confirmDelete() === entry.id) {
                      <button
                        type="button"
                        class="text-button danger"
                        (click)="remove(entry)"
                        [disabled]="deletingId() === entry.id"
                        i18n="@@training.food.confirm-delete"
                      >
                        Confirmar
                      </button>
                      <button
                        type="button"
                        class="text-button"
                        (click)="confirmDelete.set(null)"
                        i18n="@@common.cancel"
                      >
                        Cancelar
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="text-button"
                        (click)="edit(entry)"
                        [attr.aria-label]="editLabel(entry.name)"
                        i18n="@@training.food.edit"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        class="text-button danger"
                        (click)="confirmDelete.set(entry.id)"
                        [attr.aria-label]="deleteLabel(entry.name)"
                        i18n="@@training.food.delete"
                      >
                        Apagar
                      </button>
                    }
                  </div>
                </div>
              </article>
            }
          </section>
        }
      }

      <section class="editor ui-card" aria-labelledby="entry-title">
        <h2 id="entry-title">{{ editingId() ? editHeading : addHeading }}</h2>
        <div class="field-grid">
          <div class="ui-field">
            <span class="label" i18n="@@training.food.meal-type">Refeição</span>
            <div
              class="meal-type-grid"
              role="group"
              aria-label="Refeição"
              i18n-aria-label="@@training.food.meal-type"
            >
              @for (group of groups; track group.type) {
                <button
                  type="button"
                  [attr.aria-pressed]="form.mealType() === group.type"
                  (click)="form.mealType.set(group.type)"
                >
                  {{ group.label }}
                </button>
              }
            </div>
          </div>
          <div class="ui-field">
            <label for="entry-time" i18n="@@training.food.time">Horário (opcional)</label>
            <input
              class="ui-input"
              id="entry-time"
              type="time"
              [value]="form.time()"
              (input)="form.time.set($any($event.target).value)"
            />
          </div>
        </div>
        <app-progress-seg
          [options]="modes"
          [selected]="form.mode()"
          [label]="entryModeLabel"
          (selectedChange)="setMode($event)"
        />

        @if (form.mode() === 'food') {
          <div class="search-field">
            <label for="food-search" i18n="@@training.food.search">Buscar alimento</label>
            <div class="search-row">
              <input
                class="ui-input"
                id="food-search"
                type="search"
                maxlength="80"
                [value]="foodSearch.query()"
                (input)="foodSearch.query.set($any($event.target).value)"
                (keydown.enter)="foodSearch.searchOnline()"
                placeholder="Ex.: arroz"
                i18n-placeholder="@@training.food.search-placeholder"
              />
              <button
                type="button"
                class="secondary ui-btn"
                (click)="foodSearch.searchOnline()"
                [disabled]="foodSearch.searching()"
                i18n="@@training.food.search-action"
              >
                Buscar
              </button>
            </div>
            @if (foodSearch.message()) {
              <p class="ui-notice warn" role="status">{{ foodSearch.message() }}</p>
            }
            @if (foodSearch.state() === 'loading') {
              <app-food-search-skeleton />
            }
            @if (foodSearch.foods().length > 0) {
              <ul class="food-results" aria-label="{{ resultsLabel }}">
                @for (food of foodSearch.foods(); track food.id) {
                  <li>
                    <button
                      type="button"
                      class="food-result"
                      [attr.aria-pressed]="form.selectedFood()?.id === food.id"
                      (click)="pickFood(food)"
                    >
                      <span>
                        <strong class="food-name" [attr.title]="food.name">{{ food.name }}</strong>
                        @if (food.brand) {
                          <small>{{ food.brand }}</small>
                        }
                      </span>
                      <span i18n="@@training.food.kcal-per-100g"
                        >{{ amount(food.kcalPer100g) }} kcal/100 g</span
                      >
                    </button>
                    @if (food.attribution) {
                      <small class="attribution">{{ food.attribution }}</small>
                    }
                  </li>
                }
              </ul>
            }
          </div>
          @if (form.selectedFood(); as food) {
            <div class="selected-food">
              <strong class="food-name" [attr.title]="food.name">{{ food.name }}</strong>
              <div class="ui-field">
                <label for="quantity" i18n="@@training.food.quantity">Quantidade em gramas</label>
                <input
                  class="ui-input"
                  id="quantity"
                  type="number"
                  inputmode="decimal"
                  i18n-inputmode="@@common.input.decimal"
                  min="0.01"
                  max="10000"
                  step="0.01"
                  [value]="form.grams()"
                  (input)="form.grams.set($any($event.target).value)"
                />
              </div>
              <p class="nutrition-line" i18n="@@training.food.nutrition-preview">
                {{ form.scaledKcal() }} kcal · P {{ form.scaledProtein() }} g · C
                {{ form.scaledCarbs() }} g · G {{ form.scaledFat() }} g
              </p>
            </div>
          }
          <details class="own-food fold">
            <summary>
              <span i18n="@@training.food.create-own">Cadastrar Alimento Próprio</span>
              <app-training-glyph name="down" />
            </summary>
            <div class="own-form">
              <div class="ui-field">
                <label for="own-name" i18n="@@training.food.food-name">Nome</label
                ><input
                  class="ui-input"
                  id="own-name"
                  maxlength="160"
                  [value]="form.ownName()"
                  (input)="form.ownName.set($any($event.target).value)"
                />
              </div>
              <div class="ui-field">
                <label for="own-brand" i18n="@@training.food.brand">Marca (opcional)</label
                ><input
                  class="ui-input"
                  id="own-brand"
                  maxlength="120"
                  [value]="form.ownBrand()"
                  (input)="form.ownBrand.set($any($event.target).value)"
                />
              </div>
              <p class="muted" i18n="@@training.food.per-100g">Valores por 100 g</p>
              <div class="nutrient-grid">
                <div class="ui-field">
                  <label for="own-kcal" i18n="@@training.food.kcal">Energia (kcal)</label
                  ><input
                    class="ui-input"
                    id="own-kcal"
                    type="number"
                    min="0"
                    max="99999.99"
                    step="0.01"
                    [value]="form.ownKcal()"
                    (input)="form.ownKcal.set($any($event.target).value)"
                  />
                </div>
                <div class="ui-field">
                  <label for="own-protein" i18n="@@training.food.protein">Proteína (g)</label
                  ><input
                    class="ui-input"
                    id="own-protein"
                    type="number"
                    min="0"
                    max="99999.99"
                    step="0.01"
                    [value]="form.ownProtein()"
                    (input)="form.ownProtein.set($any($event.target).value)"
                  />
                </div>
                <div class="ui-field">
                  <label for="own-carbs" i18n="@@training.food.carbs">Carboidratos (g)</label
                  ><input
                    class="ui-input"
                    id="own-carbs"
                    type="number"
                    min="0"
                    max="99999.99"
                    step="0.01"
                    [value]="form.ownCarbs()"
                    (input)="form.ownCarbs.set($any($event.target).value)"
                  />
                </div>
                <div class="ui-field">
                  <label for="own-fat" i18n="@@training.food.fat">Gorduras (g)</label
                  ><input
                    class="ui-input"
                    id="own-fat"
                    type="number"
                    min="0"
                    max="99999.99"
                    step="0.01"
                    [value]="form.ownFat()"
                    (input)="form.ownFat.set($any($event.target).value)"
                  />
                </div>
              </div>
              <button
                type="button"
                class="secondary ui-btn"
                (click)="saveOwnFood()"
                [disabled]="savingFood()"
                i18n="@@training.food.save-food"
              >
                Salvar Alimento
              </button>
            </div>
          </details>
        } @else {
          <div class="ui-field">
            <label for="free-name" i18n="@@training.food.free-name">Descrição do lançamento</label
            ><input
              class="ui-input"
              id="free-name"
              maxlength="160"
              [value]="form.freeName()"
              (input)="form.freeName.set($any($event.target).value)"
            />
          </div>
          <p class="muted" i18n="@@training.food.explicit-values">Valores desta porção</p>
          <div class="nutrient-grid">
            <div class="ui-field">
              <label for="free-kcal" i18n="@@training.food.kcal">Energia (kcal)</label
              ><input
                class="ui-input"
                id="free-kcal"
                type="number"
                min="0"
                max="99999.99"
                step="0.01"
                [value]="form.freeKcal()"
                (input)="form.freeKcal.set($any($event.target).value)"
              />
            </div>
            <div class="ui-field">
              <label for="free-protein" i18n="@@training.food.protein">Proteína (g)</label
              ><input
                class="ui-input"
                id="free-protein"
                type="number"
                min="0"
                max="99999.99"
                step="0.01"
                [value]="form.freeProtein()"
                (input)="form.freeProtein.set($any($event.target).value)"
              />
            </div>
            <div class="ui-field">
              <label for="free-carbs" i18n="@@training.food.carbs">Carboidratos (g)</label
              ><input
                class="ui-input"
                id="free-carbs"
                type="number"
                min="0"
                max="99999.99"
                step="0.01"
                [value]="form.freeCarbs()"
                (input)="form.freeCarbs.set($any($event.target).value)"
              />
            </div>
            <div class="ui-field">
              <label for="free-fat" i18n="@@training.food.fat">Gorduras (g)</label
              ><input
                class="ui-input"
                id="free-fat"
                type="number"
                min="0"
                max="99999.99"
                step="0.01"
                [value]="form.freeFat()"
                (input)="form.freeFat.set($any($event.target).value)"
              />
            </div>
          </div>
        }
        <div class="ui-field">
          <label for="entry-note" i18n="@@training.food.note">Observação (opcional)</label
          ><input
            class="ui-input"
            id="entry-note"
            maxlength="300"
            [value]="form.note()"
            (input)="form.note.set($any($event.target).value)"
          />
        </div>
        @if (formError()) {
          <p class="ui-notice bad" role="alert">{{ formError() }}</p>
        } @else if (savedMessage()) {
          <p class="ui-notice ok" role="status">{{ savedMessage() }}</p>
        }
        <div class="form-actions">
          <button type="button" class="primary ui-btn" (click)="saveEntry()" [disabled]="saving()">
            {{ editingId() ? saveEditLabel : saveLabel }}
          </button>
          @if (editingId()) {
            <button
              type="button"
              class="secondary ui-btn"
              (click)="resetForm()"
              i18n="@@common.cancel"
            >
              Cancelar
            </button>
          }
        </div>
      </section>
      <p class="muted" i18n="@@training.food.disclaimer">
        Os valores dependem dos dados cadastrados e servem apenas para registro pessoal.
      </p>
    </section>
  `,
  styleUrls: ['./food-diary.page.css', '../body/fold.css'],
  providers: [CurrentDay],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FoodDiaryPage {
  private readonly meals = inject(MealRepository);
  private readonly foodRepository = inject(FoodRepository);
  private readonly reducedMotion = inject(PrefersReducedMotion);
  protected readonly foodSearch = new FoodSearch(this.foodRepository);
  protected readonly form = new MealEntryForm(() => mealAt(new Date().getHours()));
  protected readonly amount = formatAmount;
  protected readonly today = inject(CurrentDay).today;
  private readonly diaryDay = new DiaryDay(this.meals, this.today, () => this.formInUse());
  protected readonly day = this.diaryDay.day;
  protected readonly loaded = this.diaryDay.loaded;
  protected readonly loadError = this.diaryDay.loadError;
  protected readonly entries = this.diaryDay.entries;
  protected readonly editingId = signal<string | null>(null);
  protected readonly confirmDelete = signal<string | null>(null);
  protected readonly formError = signal('');
  protected readonly savedMessage = signal('');
  protected readonly groups = [
    { type: 'breakfast' as const, label: $localize`:@@training.food.breakfast:Café da manhã` },
    { type: 'lunch' as const, label: $localize`:@@training.food.lunch:Almoço` },
    { type: 'snack' as const, label: $localize`:@@training.food.snack:Lanche` },
    { type: 'dinner' as const, label: $localize`:@@training.food.dinner:Jantar` },
    { type: 'other' as const, label: $localize`:@@training.food.other:Outros` },
  ];
  /** Só as refeições com lançamento: um dia vazio não repete "0 kcal" cinco vezes. */
  protected readonly mealsOfDay = computed(() => {
    const used = new Set(this.entries().map((entry) => entry.mealType));
    return this.groups.filter((group) => used.has(group.type));
  });
  protected readonly modes: readonly SegOption<'food' | 'free'>[] = [
    { id: 'food', label: $localize`:@@training.food.mode-food:Alimento` },
    { id: 'free', label: $localize`:@@training.food.mode-free:Lançamento Livre` },
  ];
  protected readonly dayLabel = $localize`:@@training.food.day-label:Lançamentos por dia`;
  protected readonly previousDayLabel = $localize`:@@training.food.previous-day:Dia anterior`;
  protected readonly nextDayLabel = $localize`:@@training.food.next-day:Dia seguinte`;
  protected readonly resultsLabel = $localize`:@@training.food.results:Resultados de alimentos`;
  protected readonly entryModeLabel = $localize`:@@training.food.entry-mode:Tipo de lançamento`;
  protected readonly addHeading = $localize`:@@training.food.add-heading:Adicionar Refeição`;
  protected readonly editHeading = $localize`:@@training.food.edit-heading:Editar Refeição`;
  protected readonly saveLabel = $localize`:@@training.food.save-entry:Registrar Refeição`;
  protected readonly saveEditLabel = $localize`:@@training.food.save-edit:Salvar Alterações`;
  protected readonly editLabel = (name: string) =>
    $localize`:@@training.food.edit-label:Editar ${name}:name:`;
  protected readonly deleteLabel = (name: string) =>
    $localize`:@@training.food.delete-label:Apagar ${name}:name:`;
  protected readonly saving = signal(false);
  protected readonly savingFood = signal(false);
  protected readonly deletingId = signal<string | null>(null);
  private editRequest = 0;

  constructor() {
    // Lançamento com algo digitado ou escolhido que ainda não foi registrado: a recarga automática de atualização espera.
    // O ponto de partida é o formulário vazio, ou os valores que "Editar" carregou (abrir sem mudar nada não é trabalho a perder).
    registerUnsavedWork(() => this.form.changed());
  }

  protected loadDay(): Promise<void> {
    return this.diaryDay.load();
  }

  /** Há um lançamento sendo digitado, uma busca escrita ou uma refeição aberta para edição. */
  private formInUse(): boolean {
    return (
      this.editingId() !== null || this.foodSearch.query().trim() !== '' || this.form.changed()
    );
  }

  protected async changeDay(event: Event): Promise<void> {
    this.diaryDay.choose((event.target as HTMLInputElement).value);
    this.resetForm();
    await this.loadDay();
  }

  protected async moveDay(offset: number): Promise<void> {
    if (!this.diaryDay.move(offset)) return;
    this.resetForm();
    await this.loadDay();
  }

  protected groupEntries(type: MealType): LocalMealEntry[] {
    return this.diaryDay.entriesOf(type);
  }

  protected groupKcal(type: MealType): number {
    return this.diaryDay.kcalOf(type);
  }

  protected async saveOwnFood(): Promise<void> {
    this.formError.set('');
    this.savingFood.set(true);
    const request = this.foodSearch.holdForOwnFood();
    const draft = this.form.ownFoodDraft();
    try {
      const result = await this.foodRepository.saveOwn(draft);
      if (result.status !== 'saved') {
        this.formError.set(this.foodError(result.status));
        return;
      }
      this.form.clearOwnFood();
      if (!this.foodSearch.showOwnFood(request, result.food)) return;
      this.form.selectFood(result.food);
      this.savedMessage.set($localize`:@@training.food.food-saved:Alimento salvo neste aparelho.`);
    } catch {
      this.formError.set(this.foodError('unavailable'));
    } finally {
      this.foodSearch.releaseOwnFood();
      this.savingFood.set(false);
    }
  }

  protected setMode(mode: string): void {
    this.form.mode.set(mode as 'food' | 'free');
    this.formError.set('');
  }

  protected pickFood(food: LocalFood): void {
    this.form.selectFood(food);
    this.formError.set('');
  }

  protected edit(entry: LocalMealEntry): void {
    const request = ++this.editRequest;
    this.editingId.set(entry.id);
    this.form.mealType.set(entry.mealType);
    this.form.time.set(
      entry.eatenAt === null ? '' : new Date(entry.eatenAt).toTimeString().slice(0, 5),
    );
    this.form.note.set(entry.note);
    this.formError.set('');
    this.savedMessage.set('');
    const food = this.foodSearch.foods().find((item) => item.id === entry.foodId);
    if (entry.foodId) {
      this.form.mode.set('food');
      this.form.selectedFood.set(null);
      void this.foodRepository
        .get(entry.foodId)
        .then((match) => {
          if (request !== this.editRequest || this.editingId() !== entry.id) return;
          // Só vira o novo ponto de partida se a pessoa ainda não mexeu: o que ela digitou nesse meio-tempo continua a perder.
          const untouched = !this.form.changed();
          if (match) {
            this.form.selectFood(match);
            this.form.grams.set(String(entry.quantityGrams));
          } else this.form.useFreeEntry(entry);
          if (untouched) this.form.markClean();
        })
        .catch(() => {
          if (request === this.editRequest && this.editingId() === entry.id) {
            const untouched = !this.form.changed();
            this.form.useFreeEntry(entry);
            if (untouched) this.form.markClean();
          }
        });
      if (food) {
        this.form.selectFood(food);
        this.form.grams.set(String(entry.quantityGrams));
      }
    } else this.form.useFreeEntry(entry);
    this.form.markClean();
    document.getElementById('entry-title')?.scrollIntoView({
      behavior: this.reducedMotion.reduced() ? 'auto' : 'smooth',
      block: 'start',
    });
  }

  protected async remove(entry: LocalMealEntry): Promise<void> {
    this.deletingId.set(entry.id);
    try {
      const result = await this.meals.softDelete(entry.id);
      this.confirmDelete.set(null);
      if (result.status === 'saved') {
        this.savedMessage.set($localize`:@@training.food.deleted:Refeição apagada.`);
        await this.loadDay();
      } else this.formError.set(this.mealError(result.status));
    } catch {
      this.formError.set(this.mealError('unavailable'));
    } finally {
      this.deletingId.set(null);
    }
  }

  protected async saveEntry(): Promise<void> {
    this.formError.set('');
    this.savedMessage.set('');
    const draft = this.form.mealDraft(this.day());
    if (!draft) {
      this.formError.set(
        $localize`:@@training.food.choose-food:Escolha um alimento da lista ou cadastre um alimento próprio.`,
      );
      return;
    }
    this.saving.set(true);
    const id = this.editingId();
    try {
      const result = id ? await this.meals.editEntry(id, draft) : await this.meals.addEntry(draft);
      if (result.status !== 'saved') {
        this.formError.set(this.mealError(result.status));
        return;
      }
      this.resetForm();
      this.savedMessage.set(
        id
          ? $localize`:@@training.food.entry-updated:Refeição atualizada neste aparelho.`
          : $localize`:@@training.food.entry-saved:Refeição registrada neste aparelho.`,
      );
      await this.loadDay();
    } catch {
      this.formError.set(this.mealError('unavailable'));
    } finally {
      this.saving.set(false);
    }
  }

  protected resetForm(): void {
    this.editRequest++;
    this.editingId.set(null);
    this.foodSearch.query.set('');
    this.form.reset();
    this.formError.set('');
    this.savedMessage.set('');
  }

  private mealError(status: string): string {
    return status === 'storage-full'
      ? $localize`:@@training.food.storage-full:Sem espaço no aparelho para guardar a alteração. Libere espaço e tente de novo.`
      : status === 'not-found'
        ? $localize`:@@training.food.not-found:Este registro não está mais disponível. Atualize a lista e tente de novo.`
        : $localize`:@@training.food.invalid:Confira os campos e os limites indicados e tente novamente.`;
  }
  private foodError(status: string): string {
    return status === 'storage-full'
      ? $localize`:@@training.food.storage-full:Sem espaço no aparelho para guardar a alteração. Libere espaço e tente de novo.`
      : $localize`:@@training.food.invalid:Confira os campos e os limites indicados e tente novamente.`;
  }
}
