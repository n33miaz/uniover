import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import type { LocalBodyProfile } from '../data/body/body-profile';
import { ProfileRepository } from '../data/body/profile-repository';
import type { BodyProfileIssue } from '../domain/body/body-limits';
import { SlideSwitch } from '../../../shared/ui/slide-switch';
import { TrainingSheet } from '../shell/training-sheet';
import { ChoiceRow } from './choice-row';
import { type Choice, SlideRelease } from './choice-switch';
import { formatFactor, parseDecimal, toFieldText } from './body-text';

let nextProfileId = 0;

@Component({
  selector: 'app-body-profile-sheet',
  imports: [TrainingSheet, ChoiceRow, SlideRelease, SlideSwitch],
  template: `
    <app-training-sheet [heading]="heading" [dismissLabel]="cancelLabel" (closed)="closed.emit()">
      <p class="explanation" i18n="@@training.body.profile.explanation">
        Seu perfil só é usado para estimativas; não é diagnóstico.
      </p>
      <div class="ui-field">
        <label [for]="heightId" i18n="@@training.body.profile.height">Altura (cm)</label>
        <input
          class="ui-input"
          [id]="heightId"
          [attr.inputmode]="'decimal'"
          [value]="heightText()"
          (input)="heightDraft.set($any($event.target).value)"
        />
      </div>
      <div class="ui-field">
        <label [for]="birthId" i18n="@@training.body.profile.birth">Data de nascimento</label>
        <input
          class="ui-input"
          [id]="birthId"
          type="date"
          min="1900-01-01"
          [max]="today()"
          [value]="birthDraft() ?? profile()?.birthDate ?? ''"
          (input)="birthDraft.set($any($event.target).value)"
        />
      </div>
      <div class="ui-field">
        <span class="choice-title" aria-hidden="true">{{ sexLabel }}</span>
        <div
          role="radiogroup"
          [attr.aria-label]="sexLabel"
          [appSlideSwitch]="sexIndex()"
          [slideCount]="sexes.length"
          (slidePicked)="sexDraft.set(sexes[$event].id)"
        >
          @for (option of sexes; track option.id) {
            <label class="choice">
              <input
                type="radio"
                [name]="sexName"
                [value]="option.id"
                [checked]="$index === sexIndex()"
                (change)="sexDraft.set(option.id)"
              />
              <span>{{ option.label }}</span>
            </label>
          }
        </div>
      </div>
      <app-choice-row
        [options]="factors"
        [selected]="factorId()"
        [label]="factorLabel"
        (picked)="factorDraft.set(+$event)"
      />
      @if (minor()) {
        <p class="minor" role="status" i18n="@@training.body.profile.minor">
          Você pode guardar o perfil, mas os cálculos de saúde ficam indisponíveis para menores de
          18 anos.
        </p>
      }
      @if (error(); as message) {
        <p class="error" role="alert" [id]="errorId">{{ message }}</p>
      }
      @if (failed()) {
        <section class="failed ui-notice bad" role="alert">
          <p i18n="@@training.body.read-failed">
            Não foi possível ler seus dados do Corpo neste aparelho.
          </p>
          <button type="button" class="secondary ui-btn" (click)="retry.emit()">
            <span i18n="@@training.body.read-retry">Tentar de Novo</span>
          </button>
        </section>
      } @else {
        <button sheetAction type="button" class="primary ui-btn" (click)="save()">
          <span i18n="@@training.body.profile.save">Salvar Perfil</span>
        </button>
      }
    </app-training-sheet>
  `,
  styleUrls: ['../../../shared/ui/slide-switch.css', './choice.css', './profile-sheet.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodyProfileSheet {
  private readonly profiles = inject(ProfileRepository);
  private readonly sheet = viewChild.required(TrainingSheet);
  readonly profile = input<LocalBodyProfile | null>(null);
  readonly today = input.required<string>();
  /** O perfil guardado não pôde ser lido: sem o Salvar, nada é gravado por cima dele. */
  readonly failed = input(false);
  readonly retry = output<void>();
  readonly closed = output<void>();
  protected readonly heading = $localize`:@@training.body.profile.sheet:Seu Perfil`;
  protected readonly cancelLabel = $localize`:@@training.body.profile.cancel:Cancelar`;
  protected readonly heightId = `body-height-${nextProfileId}`;
  protected readonly birthId = `body-birth-${nextProfileId}`;
  protected readonly errorId = `body-profile-error-${nextProfileId++}`;
  protected readonly heightDraft = signal<string | null>(null);
  protected readonly birthDraft = signal<string | null>(null);
  protected readonly sexDraft = signal<'male' | 'female' | null>(null);
  protected readonly factorDraft = signal<number | null>(null);
  protected readonly error = signal('');
  protected readonly sexLabel = $localize`:@@training.body.profile.sex:Sexo usado nas fórmulas`;
  protected readonly factorLabel = $localize`:@@training.body.profile.factor:Fator de Atividade`;
  protected readonly sexes: readonly Choice<'male' | 'female'>[] = [
    { id: 'male', label: $localize`:@@training.body.profile.sex.male:Masculino` },
    { id: 'female', label: $localize`:@@training.body.profile.sex.female:Feminino` },
  ];
  protected readonly sexName = `body-sex-${nextProfileId}`;
  protected readonly sexIndex = computed(() =>
    (this.sexDraft() ?? this.profile()?.sex) === 'female' ? 1 : 0,
  );
  protected readonly factors: readonly Choice[] = [1.2, 1.38, 1.55, 1.73, 1.9].map((value) => ({
    id: String(value),
    label: formatFactor(value),
  }));
  protected readonly factorId = computed(() =>
    String(this.factorDraft() ?? this.profile()?.activityFactor ?? 1.55),
  );
  protected readonly minor = computed(() => {
    const birth = this.birthDraft() ?? this.profile()?.birthDate;
    if (!birth || !this.today()) return false;
    const [by, bm, bd] = birth.split('-').map(Number);
    const [ty, tm, td] = this.today().split('-').map(Number);
    const age = ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
    return age < 18;
  });
  protected readonly heightText = computed(
    () => this.heightDraft() ?? (this.profile() ? toFieldText(this.profile()!.heightCm) : ''),
  );

  constructor() {
    // Folha com texto ainda não salvo: a recarga automática de atualização espera.
    registerUnsavedWork(() => {
      const saved = this.profile();
      const height = this.heightDraft();
      const birth = this.birthDraft();
      const sex = this.sexDraft();
      const factor = this.factorDraft();
      return (
        (height !== null && parseDecimal(height) !== (saved?.heightCm ?? null)) ||
        (birth !== null && birth !== (saved?.birthDate ?? '')) ||
        (sex !== null && sex !== (saved?.sex ?? 'male')) ||
        (factor !== null && factor !== (saved?.activityFactor ?? 1.55))
      );
    });
  }

  protected async save(): Promise<void> {
    const heightCm = parseDecimal(this.heightText());
    const birthDate = this.birthDraft() ?? this.profile()?.birthDate ?? '';
    const result = await this.profiles.save({
      heightCm: heightCm ?? Number.NaN,
      birthDate,
      sex: this.sexDraft() ?? this.profile()?.sex ?? 'male',
      activityFactor: this.factorDraft() ?? this.profile()?.activityFactor ?? 1.55,
    });
    if (result.status === 'saved') {
      this.sheet().close();
      return;
    }
    if (result.status === 'storage-full') {
      this.error.set(
        $localize`:@@training.body.profile.storage:Sem espaço no aparelho para guardar o perfil. Libere espaço e tente de novo.`,
      );
      return;
    }
    this.error.set(this.issueText(result.issues));
  }

  private issueText(issues: readonly BodyProfileIssue[]): string {
    if (issues.some((issue) => issue.path === 'birthDate'))
      return $localize`:@@training.body.profile.birth-invalid:Escolha uma data de nascimento válida.`;
    if (issues.some((issue) => issue.path === 'heightCm'))
      return $localize`:@@training.body.profile.height-invalid:Use uma altura entre 100 e 250 cm.`;
    return $localize`:@@training.body.profile.invalid:Confira os dados do perfil.`;
  }
}
