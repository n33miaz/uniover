import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { registerUnsavedWork } from '../../../../core/pwa/unsaved-work';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import type { PhysicalAssessmentMeasure } from '../../data/physical-assessments/physical-assessment';
import { isAssessmentImageFile } from '../../data/physical-assessments/assessment-image';
import {
  ASSESSMENT_DOCUMENT_MAX_BYTES,
  ASSESSMENT_DOCUMENTS_MAX_BYTES,
  PhysicalAssessmentRepository,
} from '../../data/physical-assessments/physical-assessment-repository';
import { KIND_LABELS, measureLabel, measureType } from './assessment-format';
import { TrainingGlyph } from '../../shell/training-glyph';
import { AssessmentFormSkeleton } from './assessment-skeletons';

interface AssessmentFormDraft {
  assessedOn: string;
  origin: string;
  professional: string;
  reportedAgeYears: string;
  statedGoal: string;
  activityStatus: string;
  plannedFrequencyPerWeek: string;
  notes: string;
}

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

@Component({
  selector: 'app-physical-assessment-editor-page',
  imports: [FormsModule, AssessmentFormSkeleton, TrainingGlyph],
  template: `
    <div class="page" aria-labelledby="title">
      <h1 id="title">{{ editing() ? editTitle : newTitle }}</h1>
      @if (recordLoading()) {
        <app-assessment-form-skeleton />
      } @else {
        <form class="ui-has-action-bar" (ngSubmit)="save()" (input)="touch()" (change)="touch()">
          <fieldset>
            <legend i18n="@@training.assessments.identification">Identificação do Registro</legend>
            <label for="assessedOn" i18n="@@training.assessments.date">Data da avaliação</label>
            <input
              class="ui-input"
              id="assessedOn"
              name="assessedOn"
              type="date"
              required
              [(ngModel)]="draft.assessedOn"
            />
            <label for="origin" i18n="@@training.assessments.origin"
              >Origem / clínica / sistema</label
            >
            <input
              class="ui-input"
              id="origin"
              name="origin"
              autocomplete="organization"
              [(ngModel)]="draft.origin"
            />
            <label for="professional" i18n="@@training.assessments.professional"
              >Profissional informado</label
            >
            <input
              class="ui-input"
              id="professional"
              name="professional"
              [(ngModel)]="draft.professional"
            />
          </fieldset>
          <fieldset>
            <legend i18n="@@training.assessments.report-context">
              Contexto Informado no Relatório
            </legend>
            <label for="age" i18n="@@training.assessments.reported-age"
              >Idade na data (se constar)</label
            >
            <input
              class="ui-input"
              id="age"
              name="age"
              type="number"
              min="0"
              max="130"
              [(ngModel)]="draft.reportedAgeYears"
            />
            <label for="goal" i18n="@@training.assessments.goal">Objetivo informado</label>
            <input class="ui-input" id="goal" name="goal" [(ngModel)]="draft.statedGoal" />
            <label for="activity" i18n="@@training.assessments.activity">Atividade informada</label>
            <input
              class="ui-input"
              id="activity"
              name="activity"
              [(ngModel)]="draft.activityStatus"
            />
            <label for="frequency" i18n="@@training.assessments.frequency"
              >Frequência planejada informada</label
            >
            <input
              class="ui-input"
              id="frequency"
              name="frequency"
              type="number"
              min="0"
              max="14"
              [(ngModel)]="draft.plannedFrequencyPerWeek"
            />
          </fieldset>
          <fieldset>
            <legend i18n="@@training.assessments.measurements-title">Medidas e Resultados</legend>
            <p class="muted" i18n="@@training.assessments.measure-help">
              Mantenha o valor como aparece no documento. Campos vazios não serão registrados.
            </p>
            @for (measure of measures(); track $index) {
              <article class="measure-row">
                <label [for]="'type-' + $index" i18n="@@training.assessments.measure-type"
                  >Medida</label
                >
                <input
                  class="ui-input"
                  [id]="'type-' + $index"
                  [name]="'type-' + $index"
                  [ngModel]="measure.type"
                  (ngModelChange)="updateMeasure($index, 'type', $event)"
                  list="measure-types"
                />
                <label [for]="'value-' + $index" i18n="@@training.assessments.measure-value"
                  >Valor</label
                >
                <div class="value-line">
                  <input
                    class="ui-input"
                    [id]="'value-' + $index"
                    [name]="'value-' + $index"
                    [ngModel]="measure.reportedValue"
                    (ngModelChange)="updateMeasure($index, 'reportedValue', $event)"
                  />
                  <input
                    class="ui-input"
                    [attr.aria-label]="unitLabel"
                    [name]="'unit-' + $index"
                    [ngModel]="measure.unit"
                    (ngModelChange)="updateMeasure($index, 'unit', $event)"
                  />
                </div>
                <label [for]="'side-' + $index" i18n="@@training.assessments.side">Lado</label>
                <select
                  class="ui-input"
                  [id]="'side-' + $index"
                  [name]="'side-' + $index"
                  [ngModel]="measure.side ?? ''"
                  (ngModelChange)="updateMeasure($index, 'side', $event)"
                >
                  <option value="" i18n="@@training.assessments.side.none">Não se aplica</option>
                  <option value="left" i18n="@@training.assessments.left">Esquerdo</option>
                  <option value="right" i18n="@@training.assessments.right">Direito</option>
                </select>
                <details class="fold">
                  <summary>
                    <span>{{ detailsText(measure) || moreDetails }}</span>
                    <app-training-glyph name="down" />
                  </summary>
                  <div class="details">
                    <label [for]="'kind-' + $index" i18n="@@training.assessments.result-kind"
                      >Tipo do resultado</label
                    >
                    <select
                      class="ui-input"
                      [id]="'kind-' + $index"
                      [name]="'kind-' + $index"
                      [ngModel]="measure.kind"
                      (ngModelChange)="updateMeasure($index, 'kind', $event)"
                    >
                      <option value="measured" i18n="@@training.assessments.kind.measured">
                        Medido
                      </option>
                      <option value="calculated" i18n="@@training.assessments.kind.calculated">
                        Calculado pela origem
                      </option>
                      <option value="reference" i18n="@@training.assessments.kind.reference">
                        Referência sugerida
                      </option>
                    </select>
                    <label [for]="'method-' + $index" i18n="@@training.assessments.method"
                      >Método</label
                    >
                    <input
                      class="ui-input"
                      [id]="'method-' + $index"
                      [name]="'method-' + $index"
                      [ngModel]="measure.method ?? ''"
                      (ngModelChange)="updateMeasure($index, 'method', $event)"
                    />
                    <label [for]="'source-' + $index" i18n="@@training.assessments.provenance"
                      >Procedência deste campo</label
                    >
                    <input
                      class="ui-input"
                      [id]="'source-' + $index"
                      [name]="'source-' + $index"
                      [ngModel]="measure.source ?? ''"
                      (ngModelChange)="updateMeasure($index, 'source', $event)"
                    />
                  </div>
                </details>
                <button
                  type="button"
                  class="remove"
                  (click)="removeMeasure($index)"
                  [attr.aria-label]="removeMeasureLabel($index)"
                  i18n="@@training.assessments.remove-measure"
                >
                  Remover Medida
                </button>
              </article>
            }
            <datalist id="measure-types">
              @for (type of knownTypes; track type) {
                <option [value]="label(type)"></option>
              }
            </datalist>
            <button
              type="button"
              class="secondary ui-btn"
              (click)="addMeasure()"
              i18n="@@training.assessments.add-measure"
            >
              Adicionar Medida
            </button>
          </fieldset>
          <fieldset>
            <legend i18n="@@training.assessments.attach-title">Fotos do Relatório</legend>
            <p class="muted" i18n="@@training.assessments.attach-local">
              Os arquivos selecionados ficam somente neste aparelho e não são enviados.
            </p>
            <label class="file secondary ui-btn">
              <span i18n="@@training.assessments.choose-images">Escolher Imagens</span>
              <input
                id="documents"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                i18n-accept="@@training.assessments.accept-images"
                multiple
                (change)="attach($event)"
              />
            </label>
            @if (documents() + pendingDocuments().length) {
              <p class="muted">
                {{ documents() + pendingDocuments().length }} {{ documentCountLabel }}
              </p>
            }
          </fieldset>
          <fieldset>
            <legend i18n="@@training.assessments.notes-title">Observações</legend>
            <label for="notes" i18n="@@training.assessments.notes-label"
              >Observações do registro</label
            >
            <textarea
              class="ui-input"
              id="notes"
              name="notes"
              rows="4"
              [(ngModel)]="draft.notes"
            ></textarea>
          </fieldset>
          <div class="ui-action-bar">
            <div class="ui-action-bar-inner">
              @if (status()) {
                <p class="status ui-notice" role="status">{{ status() }}</p>
              }
              <button
                class="primary ui-btn"
                type="button"
                [disabled]="saveDisabled()"
                (click)="save()"
                i18n="@@training.assessments.save"
              >
                Salvar Avaliação
              </button>
            </div>
          </div>
        </form>
      }
    </div>
  `,
  styleUrls: ['./assessments.css', '../fold.css'],
  styles: `
    .measure-row {
      display: grid;
      gap: var(--space-2);
      padding-top: var(--space-3);
      border-top: 1px solid var(--a-line);
      animation: ui-rise var(--dur-base) var(--ease-out);
    }
    .details {
      display: grid;
      gap: var(--space-2);
    }
    .remove {
      justify-self: start;
      min-height: var(--tap);
      padding: 0;
      border: 0;
      color: var(--a-bad-ink);
      background: none;
      font: inherit;
      font-weight: 650;
    }
    @media (prefers-reduced-motion: reduce) {
      .measure-row {
        animation: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhysicalAssessmentEditorPage {
  private readonly repository = inject(PhysicalAssessmentRepository);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private persistedId: string | undefined;
  protected readonly editing = signal(false);
  /** Editar um registro existente espera a leitura dele: o formulário vazio não aparece antes para ser preenchido depois. */
  protected readonly recordLoading = signal(false);
  protected readonly measures = signal<PhysicalAssessmentMeasure[]>([]);
  protected readonly documents = signal(0);
  protected readonly pendingDocuments = signal<File[]>([]);
  protected readonly saving = signal(false);
  protected readonly status = signal('');
  /**
   * O rascunho é um objeto comum ligado por `ngModel`, que o Angular não observa: o formulário avisa por `touch()` a cada
   * digitação, e é essa versão que faz o estado de "mudou" e de "válido" ser relido.
   */
  private readonly edits = signal(0);
  /** Como o formulário estava quando abriu (ou depois de carregar a avaliação); o que difere disso é mudança. */
  private readonly baseline = signal('');
  protected readonly dirty = computed(() => {
    this.edits();
    return this.snapshot() !== this.baseline() || this.pendingDocuments().length > 0;
  });
  /** Salvar só vale com algo mudado, a data preenchida e nenhuma gravação em andamento. */
  protected readonly saveDisabled = computed(() => {
    this.edits();
    return this.saving() || !this.dirty() || !this.draft.assessedOn;
  });
  protected readonly draft: AssessmentFormDraft = {
    assessedOn: todayKey(),
    origin: '',
    professional: '',
    reportedAgeYears: '',
    statedGoal: '',
    activityStatus: '',
    plannedFrequencyPerWeek: '',
    notes: '',
  };
  protected readonly editTitle = $localize`:@@training.assessments.edit-title:Editar Avaliação`;
  protected readonly newTitle = $localize`:@@training.assessments.new-title:Nova Avaliação`;
  protected readonly unitLabel = $localize`:@@training.assessments.unit:Unidade`;
  protected readonly documentCountLabel = $localize`:@@training.assessments.files-selected:arquivo(s) selecionado(s)`;
  protected readonly knownTypes = [
    'weight',
    'height',
    'body-fat',
    'lean-mass',
    'fat-mass',
    'chest',
    'abdomen',
    'waist',
    'neck',
    'hip',
    'arm-relaxed',
    'arm-contracted',
    'forearm',
    'thigh',
    'calf',
    'skinfold-chest',
    'skinfold-abdominal',
    'skinfold-thigh',
    'skinfold-triceps',
    'skinfold-suprailiac',
    'body-density',
    'pollock-3-body-fat',
  ];
  protected readonly label = measureLabel;
  protected readonly moreDetails = $localize`:@@training.assessments.more-details:Mais Detalhes`;
  /** What the closed fold holds, so nothing filled in stays out of sight; empty while all of it is the default. */
  protected readonly detailsText = (measure: PhysicalAssessmentMeasure) =>
    [measure.kind === 'measured' ? '' : KIND_LABELS[measure.kind], measure.method, measure.source]
      .filter(Boolean)
      .join(' · ');

  constructor() {
    // Editor sujo: a recarga automática de atualização espera.
    registerUnsavedWork(() => this.dirty());
    this.baseline.set(this.snapshot());
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.persistedId = id;
      this.editing.set(true);
      this.recordLoading.set(true);
      void this.load(id);
    }
  }

  protected touch(): void {
    this.edits.update((value) => value + 1);
  }

  protected addMeasure(): void {
    this.measures.update((rows) => [
      ...rows,
      { type: '', reportedValue: '', unit: '', kind: 'measured', side: null },
    ]);
    const field = `type-${this.measures().length - 1}`;
    afterNextRender(() => document.getElementById(field)?.focus(), { injector: this.injector });
  }

  protected removeMeasure(index: number): void {
    this.measures.update((rows) => rows.filter((_, i) => i !== index));
  }

  protected updateMeasure(index: number, key: string, value: string): void {
    this.measures.update((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row;
        if (key === 'kind') return { ...row, kind: value as PhysicalAssessmentMeasure['kind'] };
        if (key === 'side')
          return { ...row, side: (value || null) as PhysicalAssessmentMeasure['side'] };
        if (key === 'reportedValue') return { ...row, reportedValue: value };
        if (key === 'type') return { ...row, type: value };
        if (key === 'unit') return { ...row, unit: value };
        if (key === 'method') return { ...row, method: value || null };
        if (key === 'source') return { ...row, source: value || null };
        return row;
      }),
    );
  }

  protected removeMeasureLabel(index: number): string {
    return $localize`:@@training.assessments.remove-measure-label:Remover medida ${index + 1}:index:`;
  }

  protected async attach(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    input.value = '';
    try {
      const images = await Promise.all(files.map((file) => isAssessmentImageFile(file)));
      if (images.includes(false)) {
        this.status.set(this.documentError('invalid-type'));
        return;
      }
    } catch {
      this.status.set(this.documentError('unreadable'));
      return;
    }
    const next = [...this.pendingDocuments(), ...files];
    const total = next.reduce((sum, file) => sum + file.size, 0);
    if (
      next.some((file) => file.size > ASSESSMENT_DOCUMENT_MAX_BYTES) ||
      total > ASSESSMENT_DOCUMENTS_MAX_BYTES
    ) {
      this.status.set(this.documentError('too-large'));
      return;
    }
    this.pendingDocuments.set(next);
    this.status.set(
      $localize`:@@training.assessments.documents-staged:Imagens selecionadas. Toque em Salvar avaliação para guardá-las neste aparelho.`,
    );
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.status.set($localize`:@@training.assessments.saving:Salvando a avaliação neste aparelho…`);
    try {
      const id = await this.saveDraft();
      if (id) {
        while (this.pendingDocuments().length) {
          const file = this.pendingDocuments()[0];
          const result = await this.repository.addDocument(id, file, file.name);
          if (result.status !== 'saved') {
            this.status.set(this.documentError(result.status));
            return;
          }
          this.pendingDocuments.update((rows) => rows.slice(1));
          this.documents.update((count) => count + 1);
        }
        this.status.set(
          $localize`:@@training.assessments.saved:Registro salvo somente neste aparelho.`,
        );
        const navigated = await this.router.navigateByUrl(`/treino/corpo/avaliacoes/${id}`);
        if (!navigated)
          this.status.set(
            $localize`:@@training.assessments.navigation-failed:Registro salvo. Abra-o pela lista de avaliações.`,
          );
      }
    } catch {
      this.status.set(
        $localize`:@@training.assessments.save-failed:Não foi possível salvar a avaliação neste aparelho. Tente novamente.`,
      );
    } finally {
      this.saving.set(false);
    }
  }

  private async saveDraft(): Promise<string | null> {
    if (!this.draft.assessedOn) {
      this.status.set(
        $localize`:@@training.assessments.date-required:Informe a data da avaliação.`,
      );
      return null;
    }
    // O que está sendo salvo: é com isto que o editor passa a se comparar, e mexer durante o salvamento continua contando.
    const saved = this.snapshot();
    const measurements = this.measures()
      .filter((row) => row.type.trim() && String(row.reportedValue).trim())
      .map((row) => ({ ...row, type: measureType(row.type), unit: row.unit.trim() }));
    const row = await this.repository.save(
      {
        assessedOn: this.draft.assessedOn,
        origin: this.draft.origin.trim() || null,
        professional: this.draft.professional.trim() || null,
        reportedAgeYears: this.draft.reportedAgeYears ? Number(this.draft.reportedAgeYears) : null,
        statedGoal: this.draft.statedGoal.trim() || null,
        activityStatus: this.draft.activityStatus.trim() || null,
        plannedFrequencyPerWeek: this.draft.plannedFrequencyPerWeek
          ? Number(this.draft.plannedFrequencyPerWeek)
          : null,
        notes: this.draft.notes.trim() || null,
        measurements,
      },
      this.persistedId,
    );
    this.persistedId = row.id;
    // Salvo: o editor deixa de estar sujo antes de navegar (os anexos pendentes ainda contam até subirem).
    this.baseline.set(saved);
    return row.id;
  }

  private async load(id: string): Promise<void> {
    try {
      await this.loadRecord(id);
    } finally {
      this.recordLoading.set(false);
    }
  }

  private async loadRecord(id: string): Promise<void> {
    const row = await this.repository.get(id);
    if (!row) {
      this.status.set($localize`:@@training.assessments.not-found:Avaliação Não Encontrada.`);
      return;
    }
    Object.assign(this.draft, {
      assessedOn: row.assessedOn,
      origin: row.origin ?? '',
      professional: row.professional ?? '',
      reportedAgeYears: row.reportedAgeYears == null ? '' : String(row.reportedAgeYears),
      statedGoal: row.statedGoal ?? '',
      activityStatus: row.activityStatus ?? '',
      plannedFrequencyPerWeek:
        row.plannedFrequencyPerWeek == null ? '' : String(row.plannedFrequencyPerWeek),
      notes: row.notes ?? '',
    });
    // The field shows the name of the measure; the code goes back in when it is saved.
    this.measures.set(
      (row.measurements ?? []).map((item) => ({ ...item, type: measureLabel(item.type) })),
    );
    this.baseline.set(this.snapshot());
    this.touch();
    this.documents.set((await this.repository.documents(id)).length);
  }

  private snapshot(): string {
    return JSON.stringify([this.draft, this.measures()]);
  }

  private documentError(status: string): string {
    if (status === 'invalid-type')
      return $localize`:@@training.assessments.document-type-error:Esse formato de imagem não é aceito.`;
    if (status === 'too-large')
      return $localize`:@@training.assessments.document-size-error:O arquivo ou o total de arquivos passa do limite de armazenamento.`;
    if (status === 'storage-full')
      return $localize`:@@training.assessments.storage-full:O navegador não tem espaço suficiente para salvar este arquivo.`;
    return $localize`:@@training.assessments.document-error:Não foi possível salvar este arquivo.`;
  }
}
