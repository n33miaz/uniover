import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { FoodRepository } from '../data/foods/food-repository';
import type { LocalFood } from '../data/foods/food';
import { MealRepository } from '../data/meals/meal-repository';
import { type LocalMealEntry, type MealType } from '../data/meals/meal';
import { ChoiceRow } from '../body/choice-row';
import { ChoiceSwitch } from '../body/choice-switch';
import { CurrentDay } from '../shell/current-day';
import { TrainingGlyph } from '../shell/training-glyph';
import { TrainingSheet } from '../shell/training-sheet';
import { DiaryDay } from './diary-day';
import { EntryEdit } from './entry-edit';
import { FoodDiarySkeleton, FoodSearchSkeleton } from './food-diary-skeleton';
import { entryModes, foodError, mealError, mealGroups } from './food-diary-text';
import { FoodSearch } from './food-search';
import { MealEntryForm, formatAmount, mealAt } from './meal-entry-form';

@Component({
  selector: 'app-food-diary-page',
  imports: [
    ChoiceRow,
    ChoiceSwitch,
    FoodDiarySkeleton,
    FoodSearchSkeleton,
    TrainingGlyph,
    TrainingSheet,
  ],
  template: `
    <section class="page" aria-labelledby="diary-title">
      <h2 id="diary-title" class="ui-visually-hidden" i18n="@@training.food.title">
        Diário Alimentar
      </h2>

      <section class="day-card" aria-label="{{ dayLabel }}">
        <button
          type="button"
          class="day-step"
          (click)="moveDay(-1)"
          [attr.aria-label]="previousDayLabel"
        >
          <app-training-glyph class="previous" name="next" />
        </button>
        <label for="diary-day" class="ui-visually-hidden" i18n="@@training.food.day">Dia</label>
        <!-- Escolher o dia só navega: não é trabalho que uma recarga perderia (data-live-work="off"). -->
        <input
          id="diary-day"
          class="day"
          type="date"
          [attr.data-live-work]="'off'"
          [value]="day()"
          (change)="changeDay($event)"
        />
        <button
          type="button"
          class="day-step"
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
      } @else {
        <section class="total ui-card" aria-labelledby="total-title">
          @if (entries().length === 0) {
            <h3 id="total-title" class="none" i18n="@@training.food.empty-title">
              Nada Registrado Neste Dia
            </h3>
          } @else {
            <h3 id="total-title">
              <span class="ui-visually-hidden" i18n="@@training.food.total">Total do dia: </span
              ><strong>{{ amount(dayKcal()) }}</strong>
              <span i18n="@@training.food.kcal-short">kcal</span>
            </h3>
          }
          <button type="button" class="primary ui-btn block go" (click)="add()">
            <app-training-glyph name="plus" />
            <span>{{ addHeading }}</span>
          </button>
        </section>
      }
      @if (savedMessage() && !formOpen()) {
        <p class="ui-notice ok" role="status">{{ savedMessage() }}</p>
      }
      @if (loaded()) {
        @for (group of mealsOfDay(); track group.id) {
          <section class="meal-group" [attr.aria-labelledby]="'group-' + group.id">
            <div class="group-heading">
              <h3 class="ui-section-label" [id]="'group-' + group.id">{{ group.label }}</h3>
              <span
                >{{ amount(groupKcal(group.id)) }}
                <span i18n="@@training.food.kcal-short">kcal</span></span
              >
            </div>
            <div class="ui-group">
              @for (entry of groupEntries(group.id); track entry.id) {
                <div class="ui-collapse" [animate.leave]="'leaving'">
                  <div class="ui-collapse-inner">
                    <button type="button" class="entry ui-row" (click)="edit(entry)">
                      <span class="ui-row-text">
                        <span class="ui-visually-hidden" i18n="@@training.food.edit">Editar</span>
                        <span class="food-name ui-row-title" [attr.title]="entry.name">{{
                          entry.name
                        }}</span>
                        <span class="ui-row-sub" i18n="@@training.food.entry-quantity"
                          >{{ amount(entry.quantityGrams) }} g · {{ amount(entry.kcal) }} kcal</span
                        >
                        @if (entry.note) {
                          <span class="ui-row-sub">{{ entry.note }}</span>
                        }
                      </span>
                      <app-training-glyph name="next" />
                    </button>
                  </div>
                </div>
              }
            </div>
          </section>
        }
      }
      <p class="muted" i18n="@@training.food.disclaimer">
        Os valores dependem dos dados cadastrados e servem apenas para registro pessoal.
      </p>
      @if (formOpen()) {
        <app-training-sheet
          [heading]="editing() ? editHeading : addHeading"
          [dismissLabel]="cancelLabel"
          (closed)="closeForm()"
        >
          <app-choice-switch
            [options]="modes"
            [selected]="form.mode()"
            [label]="entryModeLabel"
            (picked)="setMode($event)"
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
                <ul class="food-results ui-group" aria-label="{{ resultsLabel }}">
                  @for (food of foodSearch.foods(); track food.id) {
                    <li>
                      <button
                        type="button"
                        class="food-result ui-row"
                        [attr.aria-pressed]="form.selectedFood()?.id === food.id"
                        (click)="pickFood(food)"
                      >
                        <span class="ui-row-text">
                          <span class="food-name ui-row-title" [attr.title]="food.name">{{
                            food.name
                          }}</span>
                          @if (food.brand) {
                            <span class="ui-row-sub">{{ food.brand }}</span>
                          }
                        </span>
                        <span class="per" i18n="@@training.food.kcal-per-100g"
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
            <details class="own-food training-fold">
              <summary>
                <span i18n="@@training.food.create-own">Cadastrar Alimento Próprio</span>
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
          <app-choice-row
            [options]="groups"
            [selected]="form.mealType()"
            [label]="mealLabel"
            (picked)="form.mealType.set($event)"
          />
          <details class="more training-fold" [open]="moreOpen()">
            <summary>
              <span i18n="@@training.food.more">Horário e Observação</span>
            </summary>
            <div class="more-fields">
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
            </div>
          </details>
          @if (editing()) {
            @if (confirmDelete()) {
              <div class="ui-notice warn" role="group" [attr.aria-label]="deleteConfirmLabel">
                <div class="confirm-text">
                  <span i18n="@@training.food.delete-ask">Apagar esta refeição?</span>
                  <div class="pair">
                    <button
                      type="button"
                      class="danger ui-btn"
                      (click)="remove()"
                      [disabled]="deleting()"
                      i18n="@@training.food.confirm-delete"
                    >
                      Confirmar
                    </button>
                    <button
                      type="button"
                      class="secondary ui-btn"
                      (click)="confirmDelete.set(false)"
                      i18n="@@training.food.keep"
                    >
                      Manter
                    </button>
                  </div>
                </div>
              </div>
            } @else {
              <button
                type="button"
                class="delete destructive ui-btn"
                (click)="confirmDelete.set(true)"
                i18n="@@training.food.delete-entry"
              >
                Apagar Refeição
              </button>
            }
          }
          @if (formError()) {
            <p #note class="note ui-notice bad" role="alert">{{ formError() }}</p>
          } @else if (savedMessage()) {
            <p #note class="note ui-notice ok" role="status">{{ savedMessage() }}</p>
          }
          <button
            sheetAction
            type="button"
            class="primary ui-btn"
            (click)="saveEntry()"
            [disabled]="saving()"
          >
            {{ editing() ? saveEditLabel : saveLabel }}
          </button>
        </app-training-sheet>
      }
    </section>
  `,
  styleUrls: ['../shell/form-parts.css', '../shell/training-fold.css', './food-diary.page.css'],
  providers: [CurrentDay],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FoodDiaryPage {
  private readonly meals = inject(MealRepository);
  private readonly foodRepository = inject(FoodRepository);
  protected readonly foodSearch = new FoodSearch(this.foodRepository);
  protected readonly form = new MealEntryForm(() => mealAt(new Date().getHours()));
  private readonly entryEdit = new EntryEdit(this.form, this.foodSearch, this.foodRepository);
  private readonly editingId = this.entryEdit.editingId;
  protected readonly editing = computed(() => this.editingId() !== null);
  protected readonly amount = formatAmount;
  protected readonly today = inject(CurrentDay).today;
  private readonly diaryDay = new DiaryDay(this.meals, this.today, () => this.formInUse());
  protected readonly day = this.diaryDay.day;
  protected readonly loaded = this.diaryDay.loaded;
  protected readonly loadError = this.diaryDay.loadError;
  protected readonly entries = this.diaryDay.entries;
  /** A folha de registrar (ou corrigir) uma refeição está aberta. */
  protected readonly formOpen = signal(false);
  /** Gravado: a folha está descendo com o que tinha, e o formulário já não segura o dia nem a atualização. */
  private readonly leaving = signal(false);
  /** O horário e a observação já abertos quando a refeição em correção os tem. */
  protected readonly moreOpen = signal(false);
  protected readonly confirmDelete = signal(false);
  private readonly sheet = viewChild(TrainingSheet);
  private readonly note = viewChild<ElementRef<HTMLElement>>('note');
  protected readonly formError = signal('');
  protected readonly savedMessage = signal('');
  protected readonly groups = mealGroups();
  /** Só as refeições com lançamento: um dia vazio não repete "0 kcal" cinco vezes. */
  protected readonly mealsOfDay = computed(() => {
    const used = new Set(this.entries().map((entry) => entry.mealType));
    return this.groups.filter((group) => used.has(group.id));
  });
  /** A energia do dia, sem o ruído de ponto flutuante. */
  protected readonly dayKcal = computed(
    () =>
      Math.round(this.groups.reduce((sum, group) => sum + this.groupKcal(group.id), 0) * 100) / 100,
  );
  protected readonly modes = entryModes();
  protected readonly dayLabel = $localize`:@@training.food.day-label:Lançamentos por dia`;
  protected readonly previousDayLabel = $localize`:@@training.food.previous-day:Dia anterior`;
  protected readonly nextDayLabel = $localize`:@@training.food.next-day:Dia seguinte`;
  protected readonly resultsLabel = $localize`:@@training.food.results:Resultados de alimentos`;
  protected readonly entryModeLabel = $localize`:@@training.food.entry-mode:Tipo de lançamento`;
  protected readonly addHeading = $localize`:@@training.food.add-heading:Adicionar Refeição`;
  protected readonly editHeading = $localize`:@@training.food.edit-heading:Editar Refeição`;
  protected readonly mealLabel = $localize`:@@training.food.meal-type:Refeição`;
  protected readonly cancelLabel = $localize`:@@common.cancel:Cancelar`;
  protected readonly deleteConfirmLabel = $localize`:@@training.food.delete-confirm:Confirmar a exclusão`;
  protected readonly saveLabel = $localize`:@@training.food.save-entry:Registrar Refeição`;
  protected readonly saveEditLabel = $localize`:@@training.food.save-edit:Salvar Alterações`;
  protected readonly saving = signal(false);
  protected readonly savingFood = signal(false);
  protected readonly deleting = signal(false);

  constructor() {
    // Lançamento com algo digitado ou escolhido que ainda não foi registrado: a recarga automática de atualização espera.
    // O ponto de partida é o formulário vazio, ou os valores que "Editar" carregou (abrir sem mudar nada não é trabalho a perder).
    registerUnsavedWork(() => this.form.changed());
    // O recado nasce no fim da folha, que pode estar rolada: ela vai até ele.
    effect(() => this.note()?.nativeElement.scrollIntoView?.({ block: 'nearest' }));
  }

  protected loadDay(): Promise<void> {
    return this.diaryDay.load();
  }

  /** Há um lançamento sendo digitado, uma busca escrita ou uma refeição aberta para edição. */
  private formInUse(): boolean {
    return (
      !this.leaving() &&
      (this.editingId() !== null || this.foodSearch.query().trim() !== '' || this.form.changed())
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
        this.formError.set(foodError(result.status));
        return;
      }
      this.form.clearOwnFood();
      if (!this.foodSearch.showOwnFood(request, result.food)) return;
      this.form.selectFood(result.food);
      this.savedMessage.set($localize`:@@training.food.food-saved:Alimento salvo neste aparelho.`);
    } catch {
      this.formError.set(foodError('unavailable'));
    } finally {
      this.foodSearch.releaseOwnFood();
      this.savingFood.set(false);
    }
  }

  protected setMode(mode: 'food' | 'free'): void {
    this.form.mode.set(mode);
    this.formError.set('');
  }

  protected pickFood(food: LocalFood): void {
    this.form.selectFood(food);
    this.formError.set('');
  }

  protected add(): void {
    this.resetForm();
    this.moreOpen.set(false);
    this.formOpen.set(true);
  }

  protected edit(entry: LocalMealEntry): void {
    this.formError.set('');
    this.savedMessage.set('');
    this.entryEdit.open(entry);
    this.moreOpen.set(entry.eatenAt !== null || entry.note !== '');
    this.formOpen.set(true);
  }

  /** A folha saiu: o que não foi gravado sai com ela. */
  protected closeForm(): void {
    this.formOpen.set(false);
    this.confirmDelete.set(false);
    this.clearForm();
    this.leaving.set(false);
  }

  /** Gravado: solta o formulário e desce a folha, que ainda mostra o que tinha até sair. */
  private leave(message: string): void {
    this.form.markClean();
    this.leaving.set(true);
    this.savedMessage.set(message);
    this.sheet()?.close();
  }

  protected async remove(): Promise<void> {
    const id = this.editingId();
    if (id === null) return;
    this.formError.set('');
    this.deleting.set(true);
    try {
      const result = await this.meals.softDelete(id);
      this.confirmDelete.set(false);
      if (result.status === 'saved') {
        this.leave($localize`:@@training.food.deleted:Refeição apagada.`);
        await this.loadDay();
      } else this.formError.set(mealError(result.status));
    } catch {
      this.formError.set(mealError('unavailable'));
    } finally {
      this.deleting.set(false);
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
        this.formError.set(mealError(result.status));
        return;
      }
      this.leave(
        id
          ? $localize`:@@training.food.entry-updated:Refeição atualizada neste aparelho.`
          : $localize`:@@training.food.entry-saved:Refeição registrada neste aparelho.`,
      );
      await this.loadDay();
    } catch {
      this.formError.set(mealError('unavailable'));
    } finally {
      this.saving.set(false);
    }
  }

  protected resetForm(): void {
    this.clearForm();
    this.savedMessage.set('');
  }

  private clearForm(): void {
    this.entryEdit.close();
    this.foodSearch.query.set('');
    this.form.reset();
    this.formError.set('');
  }
}
