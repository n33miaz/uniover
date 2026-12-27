import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { registerUnsavedWork } from '../../../../core/pwa/unsaved-work';
import type { LocalBodyEntry } from '../../data/body/body-entry';
import { BodyRepository } from '../../data/body/body-repository';
import { BODY_LIMITS, type BodyEntryIssue } from '../../domain/body/body-limits';
import { round1 } from '../../domain/body/rounding';
import { HoldRepeater } from '../../../../shared/input/hold-repeater';
import { PressFx } from '../../../../shared/ui/press-fx';
import { slideIn } from '../../shell/slide-in';
import { TrainingGlyph } from '../../shell/training-glyph';
import { TrainingSheet } from '../../shell/training-sheet';
import { bumpValue } from '../../today/set-draft';
import { dayMonth, parseDecimal, toFieldText } from '../body-text';

let nextWeightSheetId = 0;

/**
 * Folha para registrar um peso (ou corrigir/apagar um que já existe). O campo é a pílula do treino ao vivo
 * (`today/stepper.css`). O peso digitado é arredondado para uma casa antes de
 * gravar: o número que vai para o aparelho e para o servidor é o mesmo que a tela mostra depois. Duas pesagens no mesmo dia
 * são aceitas (a tendência usa a última). Grava só pelo repositório: banco local e fila de envio, uma vez.
 */
@Component({
  selector: 'app-weight-sheet',
  imports: [PressFx, TrainingGlyph, TrainingSheet],
  template: `
    <app-training-sheet [heading]="heading()" [dismissLabel]="cancelLabel" (closed)="closed.emit()">
      <div class="stepper" [class.invalid]="error() !== ''">
        <span class="text">
          <label class="label" [for]="weightId" i18n="@@training.body.weight.field"
            >Peso (kg)</label
          >
        </span>
        @for (side of steps; track side.direction) {
          <button
            type="button"
            class="step"
            [class.less]="side.direction < 0"
            [class.more]="side.direction > 0"
            [appPressFx]="side.glyph"
            [pressHoldMs]="60"
            [attr.aria-label]="side.label"
            (pointerdown)="hold($event, side.direction)"
            (pointerup)="repeater.stop()"
            (pointercancel)="repeater.stop()"
            (pointerleave)="repeater.stop()"
            (contextmenu)="$event.preventDefault()"
            (click)="tap($event, side.direction)"
          >
            <app-training-glyph [name]="side.glyph" />
          </button>
        }
        <input
          #field
          [id]="weightId"
          class="value"
          type="text"
          autocomplete="off"
          placeholder="—"
          [attr.inputmode]="'decimal'"
          [attr.enterkeyhint]="'done'"
          [attr.aria-invalid]="error() ? 'true' : null"
          [attr.aria-describedby]="error() ? errorId : null"
          [value]="weightText()"
          (input)="typeWeight($any($event.target).value)"
          (keydown.enter)="save()"
        />
      </div>
      <div class="ui-field">
        <label [for]="dateId" i18n="@@training.body.weight.date">Dia</label>
        <input
          [id]="dateId"
          class="ui-input"
          type="date"
          [attr.min]="'1900-01-01'"
          [max]="today()"
          [value]="dateText()"
          (input)="dateDraft.set($any($event.target).value)"
        />
      </div>
      @if (error(); as message) {
        <p class="error" role="alert" [id]="errorId">{{ message }}</p>
      }
      @if (entry() !== null) {
        @if (confirming()) {
          <div class="ui-notice warn" role="group" [attr.aria-label]="confirmLabel">
            <span class="confirm">
              <span i18n="@@training.body.weight.delete-ask">Apagar esta pesagem?</span>
              <span class="confirm-actions">
                <button type="button" class="danger ui-btn" (click)="remove()">
                  <span i18n="@@training.body.weight.delete-yes">Apagar</span>
                </button>
                <button type="button" class="secondary ui-btn" (click)="confirming.set(false)">
                  <span i18n="@@training.body.weight.delete-no">Manter</span>
                </button>
              </span>
            </span>
          </div>
        } @else {
          <button type="button" class="remove destructive ui-btn" (click)="confirming.set(true)">
            <span i18n="@@training.body.weight.delete">Apagar Pesagem</span>
          </button>
        }
      }
      <button sheetAction type="button" class="primary ui-btn" (click)="save()">
        <span i18n="@@training.body.weight.save">Salvar</span>
      </button>
    </app-training-sheet>
  `,
  styleUrls: ['../../today/stepper.css', '../../shell/form-parts.css', './weight-sheet.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WeightSheet {
  private readonly body = inject(BodyRepository);
  private readonly sheet = viewChild.required(TrainingSheet);

  /** A pesagem que está sendo corrigida; `null` ao registrar uma nova. */
  readonly entry = input<LocalBodyEntry | null>(null);
  /** O último peso registrado: uma pesagem nova começa nele e se ajusta com um dedo. */
  readonly lastKg = input<number | null>(null);
  /** O dia de hoje do aparelho (o último dia aceito). */
  readonly today = input.required<string>();
  readonly closed = output<void>();

  protected readonly cancelLabel = $localize`:@@training.body.weight.cancel:Cancelar`;
  protected readonly confirmLabel = $localize`:@@training.body.weight.delete-confirm:Confirmar a exclusão`;
  protected readonly weightId = `weight-input-${nextWeightSheetId}`;
  protected readonly dateId = `weight-date-${nextWeightSheetId}`;
  protected readonly errorId = `weight-error-${nextWeightSheetId++}`;
  protected readonly weightDraft = signal<string | null>(null);
  protected readonly dateDraft = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly confirming = signal(false);

  protected readonly heading = computed(() => {
    const entry = this.entry();
    if (entry === null) return $localize`:@@training.body.weight.sheet-new:Registrar Peso`;
    const day = dayMonth(entry.measuredOn);
    return $localize`:@@training.body.weight.sheet-edit:Pesagem de ${day}:day:`;
  });

  /** O texto do campo antes de a pessoa mexer: o peso da pesagem em edição, ou o último registrado numa nova. */
  private readonly savedWeightText = computed(() => {
    const entry = this.entry();
    const weight = entry === null ? this.lastKg() : entry.weightKg;
    return weight === null ? '' : toFieldText(weight);
  });

  /** O texto do campo: o que a pessoa digitou, ou o peso atual da pesagem em edição. */
  protected readonly weightText = computed(() => this.weightDraft() ?? this.savedWeightText());

  protected readonly dateText = computed(
    () => this.dateDraft() ?? this.entry()?.measuredOn ?? this.today(),
  );

  private readonly weightChanged = computed(() => {
    const typed = this.weightDraft();
    return typed !== null && typed !== this.savedWeightText();
  });

  private readonly dateChanged = computed(() => {
    const typed = this.dateDraft();
    return typed !== null && typed !== (this.entry()?.measuredOn ?? this.today());
  });

  protected readonly steps = [
    {
      direction: -1,
      glyph: 'minus',
      label: $localize`:@@training.body.weight.less:Diminuir 0,1 kg`,
    },
    { direction: 1, glyph: 'plus', label: $localize`:@@training.body.weight.more:Somar 0,1 kg` },
  ] as const;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private direction: 1 | -1 = 1;
  /** Segurar já somou: o clique que vem ao soltar não soma de novo. */
  private repeated = false;
  /** O ritmo dos campos do treino ao vivo. */
  protected readonly repeater = new HoldRepeater(
    () => {
      this.repeated = true;
      this.bump(this.direction);
    },
    400,
    250,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.repeater.stop());
    // Folha com texto ainda não salvo: a recarga automática de atualização espera.
    registerUnsavedWork(() => this.weightChanged() || this.dateChanged());
  }

  /** O peso novo fica no dia que a folha mostrava, mesmo que a meia-noite passe antes de salvar. */
  protected typeWeight(value: string): void {
    if (this.entry() === null) this.dateDraft.set(this.dateText());
    this.weightDraft.set(value);
  }

  protected hold(event: PointerEvent, direction: 1 | -1): void {
    if (event.button !== 0) return;
    this.repeated = false;
    this.direction = direction;
    this.repeater.start();
  }

  protected tap(event: MouseEvent, direction: 1 | -1): void {
    this.repeater.stop();
    // `detail` 0 é o teclado ou o leitor de tela, que nunca seguram.
    if (!this.repeated || event.detail === 0) this.bump(direction);
    this.repeated = false;
  }

  private bump(direction: 1 | -1): void {
    const from = parseDecimal(this.weightText());
    const next = bumpValue(
      from,
      direction,
      0.1,
      BODY_LIMITS.weightKg.min,
      BODY_LIMITS.weightKg.max,
    );
    if (next !== from) slideIn(this.field().nativeElement, direction * 8);
    this.typeWeight(toFieldText(next));
  }

  protected async save(): Promise<void> {
    const value = parseDecimal(this.weightText());
    if (value === null) {
      this.error.set($localize`:@@training.body.weight.not-a-number:Digite o peso, como 82,4.`);
      return;
    }

    const existing = this.entry();
    const measuredOn = this.dateText() || this.today();
    // O que o dono viu é o que vai: uma casa decimal.
    const weightKg = round1(value);
    const result =
      existing === null
        ? await this.body.saveEntry({ measuredOn, weightKg })
        : // Na correção vai só o que a pessoa mudou: as outras medidas ficam como estão guardadas.
          await this.body.updateEntry(existing.id, {
            ...(this.weightChanged() ? { weightKg } : {}),
            ...(this.dateChanged() ? { measuredOn } : {}),
          });
    switch (result.status) {
      case 'saved':
      case 'not-found':
        this.sheet().close();
        return;
      case 'invalid':
        this.error.set(this.issueText(result.issues));
        return;
      case 'storage-full':
        this.error.set(this.storageText());
        return;
    }
  }

  protected async remove(): Promise<void> {
    const existing = this.entry();
    if (existing === null) return;
    const result = await this.body.deleteWeighing(existing.id);
    if (result.status === 'storage-full') {
      this.confirming.set(false);
      this.error.set(this.storageText());
      return;
    }
    this.sheet().close();
  }

  private issueText(issues: readonly BodyEntryIssue[]): string {
    if (issues.some((issue) => issue.path === 'measuredOn')) {
      return $localize`:@@training.body.weight.date-invalid:Escolha um dia até hoje.`;
    }
    return $localize`:@@training.body.weight.range:Use de 20 a 400 kg.`;
  }

  private storageText(): string {
    return $localize`:@@training.body.weight.storage:Sem espaço no aparelho para guardar o peso. Libere espaço e tente de novo.`;
  }
}
