import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { registerUnsavedWork } from '../../../../core/pwa/unsaved-work';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { assessmentTitle, measureLabel, measureType } from './assessment-format';
import {
  buildImportCandidates,
  hasInvalidCandidate,
  parseOptionalNumber,
  readDate,
  selectedMeasurements,
  writtenDate,
  type ImportCandidate,
} from './assessment-import-candidates';
import {
  prepareAssessmentDocuments,
  validateAssessmentExport,
  type ImportAssessment,
  type ImportedDocument,
  type PreparedDocument,
} from './assessment-import-file';

const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

@Component({
  selector: 'app-physical-assessment-import-page',
  imports: [FormsModule],
  template: `
    <div class="page" [class.ui-has-action-bar]="assessment()" aria-labelledby="title">
      <h2 id="title" class="title" i18n="@@training.assessments.import-title">
        Importar Avaliação
      </h2>
      <p class="muted" i18n="@@training.assessments.import-help">
        Escolha o arquivo exportado pelo UniOver e marque o que deseja guardar. Nada é importado sem
        a sua confirmação.
      </p>
      <label class="file ui-btn" [class.primary]="!assessment()" [class.go]="!assessment()">
        <span i18n="@@training.assessments.choose-json">Escolher Arquivo JSON</span>
        <input
          id="assessment-file"
          type="file"
          accept="application/json,.json"
          i18n-accept="@@training.assessments.accept-json"
          (change)="readFile($event)"
        />
      </label>
      @if (status() && !confirmed()) {
        <p class="status ui-notice" role="status">{{ status() }}</p>
      }
      @if (assessment(); as row) {
        <section class="preview-card ui-card ui-rise" aria-label="{{ previewLabel }}">
          <h3>{{ title(row) }}</h3>
          <p class="muted">
            {{ row.origin || missingOrigin }}
            @if (row.professional) {
              · {{ row.professional }}
            }
          </p>
          <p class="muted" i18n="@@training.assessments.import-local-warning">
            A avaliação e os arquivos selecionados serão guardados apenas neste aparelho.
          </p>
        </section>
        <p
          class="preview-count muted"
          role="status"
          aria-live="polite"
          i18n-aria-live="@@common.aria.polite"
        >
          {{ recognizedCount() }}
          <span i18n="@@training.assessments.import-recognized">dados reconhecidos</span>
          · {{ reviewCount() }}
          <span i18n="@@training.assessments.import-review-count">para revisar</span>
        </p>
        <button type="button" class="select-all ui-btn" (click)="selectAll(!allSelected())">
          @if (allSelected()) {
            <ng-container i18n="@@training.assessments.clear-selection"
              >Limpar Seleção</ng-container
            >
          } @else {
            <ng-container i18n="@@training.assessments.select-all">Selecionar Tudo</ng-container>
          }
        </button>
        <fieldset class="ui-card">
          <legend i18n="@@training.assessments.confirm-fields">
            Confirme cada campo a importar
          </legend>
          @for (candidate of candidates(); track candidate.key) {
            <article class="candidate">
              <label class="confirm-field option">
                <input
                  type="checkbox"
                  [ngModel]="candidate.selected"
                  [name]="'confirm-' + candidate.key"
                  (ngModelChange)="setCandidate(candidate.key, $event)"
                />
                <span
                  ><strong>{{ candidate.label }}</strong></span
                >
              </label>
              @if (candidate.measure; as measure) {
                <div class="measure-edit">
                  <label [for]="'type-' + candidate.key" i18n="@@training.assessments.measure-type"
                    >Medida</label
                  >
                  <input
                    class="ui-input"
                    [id]="'type-' + candidate.key"
                    [name]="'type-' + candidate.key"
                    [(ngModel)]="measure.type"
                  />
                  <label
                    [for]="'value-' + candidate.key"
                    i18n="@@training.assessments.measure-value"
                    >Valor</label
                  >
                  <div class="value-line">
                    <input
                      class="ui-input"
                      [id]="'value-' + candidate.key"
                      [name]="'value-' + candidate.key"
                      [(ngModel)]="measure.reportedValue"
                    />
                    <input
                      class="ui-input"
                      [attr.aria-label]="unitLabel"
                      [name]="'unit-' + candidate.key"
                      [(ngModel)]="measure.unit"
                    />
                  </div>
                  <label [for]="'kind-' + candidate.key" i18n="@@training.assessments.result-kind"
                    >Tipo do resultado</label
                  >
                  <select
                    class="ui-input"
                    [id]="'kind-' + candidate.key"
                    [name]="'kind-' + candidate.key"
                    [(ngModel)]="measure.kind"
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
                  <label [for]="'side-' + candidate.key" i18n="@@training.assessments.side"
                    >Lado</label
                  >
                  <select
                    class="ui-input"
                    [id]="'side-' + candidate.key"
                    [name]="'side-' + candidate.key"
                    [(ngModel)]="measure.side"
                  >
                    <option value="" i18n="@@training.assessments.side.none">Não se aplica</option>
                    <option value="left" i18n="@@training.assessments.left">Esquerdo</option>
                    <option value="right" i18n="@@training.assessments.right">Direito</option>
                  </select>
                  <label [for]="'method-' + candidate.key" i18n="@@training.assessments.method"
                    >Método</label
                  >
                  <input
                    class="ui-input"
                    [id]="'method-' + candidate.key"
                    [name]="'method-' + candidate.key"
                    [(ngModel)]="measure.method"
                  />
                  <label [for]="'source-' + candidate.key" i18n="@@training.assessments.provenance"
                    >Procedência deste campo</label
                  >
                  <input
                    class="ui-input"
                    [id]="'source-' + candidate.key"
                    [name]="'source-' + candidate.key"
                    [(ngModel)]="measure.source"
                  />
                </div>
              } @else {
                <label
                  class="candidate-value"
                  [for]="'field-' + candidate.key"
                  i18n="@@training.assessments.imported-value"
                  >Valor importado / edição</label
                >
                <input
                  class="ui-input"
                  [id]="'field-' + candidate.key"
                  [name]="'field-' + candidate.key"
                  [(ngModel)]="candidate.value"
                />
              }
            </article>
          }
        </fieldset>
        @if (importedDocuments().length) {
          <fieldset class="ui-card">
            <legend i18n="@@training.assessments.confirm-files">
              Confirme as imagens a guardar neste aparelho
            </legend>
            @for (doc of importedDocuments(); track $index) {
              <label class="candidate option">
                <input
                  type="checkbox"
                  [checked]="doc.selected"
                  [name]="'document-' + $index"
                  [id]="'document-' + $index"
                  (change)="setDocument($index, $any($event.target).checked)"
                />
                <span
                  ><strong>{{ doc.name }}</strong
                  ><small>{{ doc.mediaType }}</small></span
                >
              </label>
            }
          </fieldset>
        }
        <div class="ui-action-bar">
          <div class="ui-action-bar-inner">
            @if (status() && confirmed()) {
              <p class="status ui-notice" role="status">{{ status() }}</p>
            }
            <button
              class="primary ui-btn"
              type="button"
              [disabled]="saving()"
              (click)="confirmImport()"
              i18n="@@training.assessments.confirm-import"
            >
              Confirmar Campos Selecionados
            </button>
          </div>
        </div>
      }
    </div>
  `,
  styleUrls: ['../../shell/form-parts.css', './assessments.css'],
  styles: `
    .preview-card,
    .measure-edit {
      display: grid;
      gap: var(--space-2);
    }
    .preview-card {
      padding: var(--space-4);
    }
    .preview-count {
      text-align: center;
    }
    .candidate:not(.option) {
      display: grid;
      gap: var(--space-2);
      padding-bottom: var(--space-3);
      border-bottom: 1px solid var(--a-line);
    }
    .candidate:last-of-type {
      padding-bottom: 0;
      border-bottom: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhysicalAssessmentImportPage {
  private readonly repository = inject(PhysicalAssessmentRepository);
  private readonly router = inject(Router);
  protected readonly assessment = signal<ImportAssessment | null>(null);
  protected readonly candidates = signal<ImportCandidate[]>([]);
  protected readonly importedDocuments = signal<ImportedDocument[]>([]);
  protected readonly status = signal('');
  protected readonly saving = signal(false);
  /** O botão de confirmar já foi tocado: a resposta aparece junto dele, e não no alto da lista. */
  protected readonly confirmed = signal(false);
  /** Importação salva: a revisão deixou de ser trabalho pendente (mesmo que a navegação para o registro falhe). */
  private readonly imported = signal(false);
  protected readonly recognizedCount = computed(() => this.candidates().length);
  protected readonly reviewCount = computed(
    () => this.candidates().filter((candidate) => !candidate.selected).length,
  );
  protected readonly allSelected = computed(() =>
    [...this.candidates(), ...this.importedDocuments()].every((row) => row.selected),
  );
  protected readonly unitLabel = $localize`:@@training.assessments.unit:Unidade`;
  protected readonly title = (row: ImportAssessment) =>
    row.assessedOn
      ? assessmentTitle({ ...row, id: '', createdAt: 0, updatedAt: 0 } as LocalPhysicalAssessment)
      : '';
  protected readonly previewLabel = $localize`:@@training.assessments.import-preview:Prévia do registro`;
  protected readonly missingOrigin = $localize`:@@training.assessments.unknown-origin:Origem não informada`;

  constructor() {
    // A revisão vive só na memória desta tela (o seletor de arquivo já foi limpo): da leitura até salvar, as escolhas
    // feitas campo a campo e nos anexos se perderiam numa recarga. A recarga automática espera e o toque no aviso pergunta.
    registerUnsavedWork(() => this.assessment() !== null && !this.imported());
  }

  protected async readFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    this.imported.set(false);
    this.confirmed.set(false);
    this.assessment.set(null);
    this.candidates.set([]);
    this.importedDocuments.set([]);
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      this.status.set(
        $localize`:@@training.assessments.import-too-large:O arquivo ultrapassa o limite de 64 MB.`,
      );
      input.value = '';
      return;
    }
    try {
      const value: unknown = JSON.parse(await file.text());
      const row = validateAssessmentExport(value);
      this.assessment.set(row);
      const candidates = buildImportCandidates(row);
      // The field shows the name of the measure; the code goes back in on the way to the repository.
      for (const { measure } of candidates) if (measure) measure.type = measureLabel(measure.type);
      for (const candidate of candidates)
        if (candidate.key === 'assessedOn') candidate.value = writtenDate(candidate.value);
      this.candidates.set(candidates);
      this.importedDocuments.set(
        (row.documents ?? []).map((document) => ({ ...document, selected: false })),
      );
      const ready = $localize`:@@training.assessments.preview-ready:Prévia carregada. Revise e confirme cada campo.`;
      const skipped = $localize`:@@training.assessments.import-image-skipped:Uma imagem não pôde ser lida e ficou de fora.`;
      this.status.set(row.skippedDocuments ? `${ready} ${skipped}` : ready);
    } catch {
      this.status.set(
        $localize`:@@training.assessments.import-invalid:Não foi possível ler este arquivo. Escolha um JSON exportado pelo UniOver com uma avaliação física.`,
      );
    }
    input.value = '';
  }

  protected setCandidate(key: string, selected: boolean): void {
    this.candidates.update((rows) =>
      rows.map((row) => (row.key === key ? { ...row, selected } : row)),
    );
  }

  protected selectAll(selected: boolean): void {
    this.candidates.update((rows) => rows.map((row) => ({ ...row, selected })));
    this.importedDocuments.update((rows) => rows.map((row) => ({ ...row, selected })));
  }

  protected setDocument(index: number, selected: boolean): void {
    this.importedDocuments.update((rows) =>
      rows.map((row, current) => (current === index ? { ...row, selected } : row)),
    );
  }

  protected async confirmImport(): Promise<void> {
    const source = this.assessment();
    if (!source) return;
    this.confirmed.set(true);
    const chosen = this.candidates().filter((candidate) => candidate.selected);
    const date = readDate(chosen.find(({ key }) => key === 'assessedOn')?.value ?? '');
    if (!date) {
      this.status.set(
        $localize`:@@training.assessments.import-date-required:Confirme uma data válida para a avaliação antes de continuar.`,
      );
      return;
    }
    if (hasInvalidCandidate(chosen)) {
      this.status.set(
        $localize`:@@training.assessments.import-invalid-field:Corrija ou desmarque os campos inválidos antes de salvar. Nada foi importado.`,
      );
      return;
    }
    const picked = new Map(chosen.map((candidate) => [candidate.key, candidate.value]));
    const measurements = selectedMeasurements(this.candidates()).map((measure) => ({
      ...measure,
      type: measureType(measure.type),
    }));
    let prepared: PreparedDocument[];
    try {
      prepared = prepareAssessmentDocuments(
        this.importedDocuments().filter((document) => document.selected),
      );
    } catch {
      this.status.set(
        $localize`:@@training.assessments.invalid-files:Não foi possível validar as imagens escolhidas. Nenhum dado foi salvo.`,
      );
      return;
    }
    this.saving.set(true);
    let savedId: string | null = null;
    try {
      const row = await this.repository.save({
        assessedOn: date,
        origin: picked.get('origin')?.trim() || null,
        professional: picked.get('professional')?.trim() || null,
        reportedAgeYears: parseOptionalNumber(picked.get('reportedAgeYears')),
        statedGoal: picked.get('statedGoal')?.trim() || null,
        activityStatus: picked.get('activityStatus')?.trim() || null,
        plannedFrequencyPerWeek: parseOptionalNumber(picked.get('plannedFrequencyPerWeek')),
        notes: picked.get('notes')?.trim() || null,
        measurements,
      });
      savedId = row.id;
      for (const document of prepared) {
        const result = await this.repository.addDocument(row.id, document.blob, document.name);
        if (result.status !== 'saved') throw new Error('Documento não salvo');
      }
    } catch {
      if (savedId) {
        try {
          await this.repository.delete(savedId);
        } catch {
          this.status.set(
            $localize`:@@training.assessments.import-partial-failure:O navegador não conseguiu concluir nem reverter a importação. Confira a lista antes de tentar novamente.`,
          );
          return;
        }
      }
      this.status.set(
        $localize`:@@training.assessments.import-failed:Não foi possível salvar a avaliação. Nenhuma parte dela foi mantida.`,
      );
      return;
    } finally {
      this.saving.set(false);
    }
    this.imported.set(true);
    this.status.set(
      prepared.length
        ? $localize`:@@training.assessments.import-done-with-files:Campos confirmados; ${prepared.length}:count: arquivo(s) também foi(ram) salvo(s) neste aparelho.`
        : $localize`:@@training.assessments.import-done:Campos confirmados e salvos neste aparelho.`,
    );
    await this.router.navigate(['/treino/corpo/avaliacoes', savedId]);
  }
}
