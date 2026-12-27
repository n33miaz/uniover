import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  AssessmentDocumentInfo,
  LocalPhysicalAssessment,
} from '../../data/physical-assessments/physical-assessment';
import { PhysicalAssessmentExport } from '../../data/physical-assessments/physical-assessment-export';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { ExportDelivery } from '../../data/export/export-delivery';
import {
  assessmentTitle,
  KIND_LABELS,
  measureLabel,
  measurementText,
  METHOD_PREFIX,
  SOURCE_PREFIX,
} from './assessment-format';
import { AssessmentBodyTransferFlow } from './assessment-body-transfer-flow';
import { AssessmentBodyTransferPanel } from './assessment-body-transfer-panel';
import { TrainingGlyph } from '../../shell/training-glyph';
import { TrainingHeaderActions } from '../../shell/training-header-actions';
import { TrainingSheet } from '../../shell/training-sheet';
import { AssessmentDetailSkeleton } from './assessment-skeletons';

@Component({
  selector: 'app-physical-assessment-detail-page',
  imports: [
    RouterLink,
    AssessmentBodyTransferPanel,
    AssessmentDetailSkeleton,
    TrainingGlyph,
    TrainingSheet,
  ],
  template: `
    <div class="page" aria-labelledby="title">
      @if (loading()) {
        <app-assessment-detail-skeleton />
      } @else if (failed()) {
        <h2 id="title" class="title" i18n="@@training.assessments.detail-title">
          Avaliação Física
        </h2>
        <section class="failed ui-notice bad" role="alert">
          <p i18n="@@training.assessments.detail-failed">
            Não foi possível ler esta avaliação neste aparelho.
          </p>
          <button
            type="button"
            class="secondary ui-btn"
            (click)="load()"
            i18n="@@training.assessments.retry"
          >
            Tentar de Novo
          </button>
        </section>
        <a
          class="secondary ui-btn block"
          routerLink="/treino/corpo/avaliacoes"
          i18n="@@training.assessments.back-to-list"
          >Ver Avaliações</a
        >
      } @else if (assessment(); as row) {
        <header>
          <h2 id="title" class="title">{{ title(row) }}</h2>
          <p class="muted">
            {{ row.origin || missingOrigin }}
            @if (row.professional) {
              · {{ row.professional }}
            }
          </p>
        </header>
        @if (transfer.opened()) {
          <app-assessment-body-transfer-panel
            [flow]="transfer"
            [measureCount]="row.measurements?.length ?? 0"
          />
        } @else {
          <a class="primary ui-btn block go" [routerLink]="['editar']">
            <app-training-glyph name="pencil" />
            <span i18n="@@training.assessments.edit">Editar Avaliação</span>
          </a>
          <button
            class="secondary ui-btn block"
            type="button"
            (click)="transfer.open()"
            i18n="@@training.assessments.transfer.open"
          >
            Levar Medidas ao Corpo…
          </button>
        }
        @if (message()) {
          <p class="ui-notice ok" role="status">{{ message() }}</p>
        }
        @if (exportError()) {
          <p class="ui-notice bad" role="alert">{{ exportError() }}</p>
        }
        @if (row.reportedAgeYears !== null && row.reportedAgeYears !== undefined) {
          <p class="muted">{{ ageLabel }} · {{ row.reportedAgeYears }}</p>
        }
        @if (row.statedGoal || row.activityStatus || row.plannedFrequencyPerWeek !== null) {
          <section class="context-card ui-card" aria-label="{{ contextLabel }}">
            <h3 i18n="@@training.assessments.report-context">Contexto Informado no Relatório</h3>
            @if (row.statedGoal) {
              <p>{{ goalLabel }} · {{ row.statedGoal }}</p>
            }
            @if (row.activityStatus) {
              <p>{{ activityLabel }} · {{ row.activityStatus }}</p>
            }
            @if (
              row.plannedFrequencyPerWeek !== null && row.plannedFrequencyPerWeek !== undefined
            ) {
              <p>{{ frequencyLabel }} · {{ row.plannedFrequencyPerWeek }}</p>
            }
          </section>
        }
        <section class="measurements" aria-label="{{ measurementLabel }}">
          <h3 class="ui-section-label" i18n="@@training.assessments.measurements-title">
            Medidas e Resultados
          </h3>
          @if ((row.measurements?.length ?? 0) === 0) {
            <p class="muted" i18n="@@training.assessments.no-measures">
              Nenhuma medida registrada.
            </p>
          } @else {
            <ul class="ui-group ui-plain">
              @for (measure of row.measurements ?? []; track $index) {
                <li class="measure ui-row">
                  <span class="ui-row-text">
                    <span class="ui-row-title">{{ label(measure.type) }}</span>
                    <span class="metadata ui-row-sub">
                      <span>{{ kindLabel(measure.kind) }}</span>
                      @if (measure.side) {
                        <span>{{ sideLabel(measure.side) }}</span>
                      }
                      @if (measure.method) {
                        <span>{{ methodPrefix }} · {{ measure.method }}</span>
                      }
                      @if (measure.source) {
                        <span>{{ sourcePrefix }} · {{ measure.source }}</span>
                      }
                    </span>
                  </span>
                  <strong class="value">{{ valueText(measure) }}</strong>
                </li>
              }
            </ul>
          }
        </section>
        @if (row.notes) {
          <section class="context-card ui-card">
            <h3 i18n="@@training.assessments.notes-title">Observações</h3>
            <p>{{ row.notes }}</p>
          </section>
        }
        <section class="documents" aria-labelledby="documents-title">
          <h3
            id="documents-title"
            class="ui-section-label"
            i18n="@@training.assessments.documents-title"
          >
            Fotos do Relatório
          </h3>
          @if (docs().length === 0) {
            <p class="muted" i18n="@@training.assessments.no-documents">Nenhum arquivo anexado.</p>
          } @else {
            <p class="muted" i18n="@@training.assessments.documents-local">
              Arquivos salvos apenas neste aparelho.
            </p>
          }
          @if (docs().length > 0) {
            <ul class="ui-group ui-plain">
              @for (doc of docs(); track doc.id) {
                <li class="document-row">
                  <button type="button" class="document-name ui-row" (click)="openDocument(doc)">
                    <span class="ui-row-title">{{ doc.name }}</span>
                  </button>
                  <button
                    type="button"
                    class="quiet"
                    (click)="removeDocument(doc)"
                    [attr.aria-label]="removeLabel(doc.name)"
                  >
                    <app-training-glyph name="trash" />
                  </button>
                </li>
              }
            </ul>
          }
        </section>
        @if (previewUrl(); as url) {
          <app-training-sheet [heading]="previewName()" (closed)="closePreview()">
            <img class="preview" [src]="url" alt="{{ previewAlt }}" />
          </app-training-sheet>
        }
      } @else {
        <h2 id="title" class="title" i18n="@@training.assessments.not-found">
          Avaliação Não Encontrada
        </h2>
        <a
          class="secondary ui-btn block"
          routerLink="/treino/corpo/avaliacoes"
          i18n="@@training.assessments.back-to-list"
          >Ver Avaliações</a
        >
      }
    </div>
  `,
  styleUrls: ['../../shell/form-parts.css', './assessments.css'],
  styles: `
    .context-card {
      display: grid;
      gap: var(--space-2);
      padding: var(--space-4);
    }
    .measurements,
    .documents {
      display: grid;
      gap: var(--space-2);
      margin-top: var(--space-2);
    }
    .value {
      font-size: 1.125rem;
      font-weight: 750;
      font-variant-numeric: tabular-nums;
      text-align: right;
      overflow-wrap: anywhere;
    }
    .metadata {
      display: flex;
      flex-wrap: wrap;
      gap: 0 var(--space-3);
    }
    .document-row {
      display: flex;
      align-items: center;
      padding-right: var(--space-2);
    }
    .document-name {
      flex: 1;
      min-width: 0;
    }
    .document-name:focus-visible {
      outline-offset: -3px;
    }
    .quiet {
      display: grid;
      flex: none;
      place-items: center;
      width: var(--tap);
      height: var(--tap);
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: none;
      color: var(--a-ink2);
    }
    .quiet:active {
      background: var(--a-elev);
    }
    .preview {
      display: block;
      width: 100%;
      max-height: 65vh;
      object-fit: contain;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhysicalAssessmentDetailPage {
  private readonly repository = inject(PhysicalAssessmentRepository);
  private readonly exports = inject(PhysicalAssessmentExport);
  private readonly delivery = inject(ExportDelivery);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly assessment = signal<LocalPhysicalAssessment | null>(null);
  protected readonly docs = signal<AssessmentDocumentInfo[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly message = signal('');
  protected readonly exportError = signal('');
  protected readonly transfer = new AssessmentBodyTransferFlow(this.assessment, () =>
    this.message.set(
      $localize`:@@training.assessments.transfer.saved:Os campos selecionados foram registrados no Corpo com a data e a origem da avaliação.`,
    ),
  );
  protected readonly previewUrl = signal<string | null>(null);
  protected readonly previewName = signal('');
  protected readonly title = assessmentTitle;
  protected readonly label = measureLabel;
  protected readonly valueText = measurementText;
  protected readonly kindLabel = (kind: keyof typeof KIND_LABELS) => KIND_LABELS[kind];
  protected readonly missingOrigin = $localize`:@@training.assessments.unknown-origin:Origem não informada`;
  protected readonly ageLabel = $localize`:@@training.assessments.reported-age:Idade informada`;
  protected readonly goalLabel = $localize`:@@training.assessments.goal:Objetivo informado`;
  protected readonly activityLabel = $localize`:@@training.assessments.activity:Atividade informada`;
  protected readonly frequencyLabel = $localize`:@@training.assessments.frequency:Frequência planejada informada`;
  protected readonly methodPrefix = METHOD_PREFIX;
  protected readonly sourcePrefix = SOURCE_PREFIX;
  protected readonly contextLabel = $localize`:@@training.assessments.context-label:Contexto da avaliação`;
  protected readonly measurementLabel = $localize`:@@training.assessments.measurements-label:Resultados da avaliação`;
  protected readonly previewAlt = $localize`:@@training.assessments.preview-alt:Imagem do relatório anexado`;
  protected readonly sideLabel = (side: 'left' | 'right') =>
    side === 'left'
      ? $localize`:@@training.assessments.left:Esquerdo`
      : $localize`:@@training.assessments.right:Direito`;

  constructor() {
    const header = inject(TrainingHeaderActions);
    // O que se usa pouco mora nos três pontos do cabeçalho, enquanto há uma avaliação na tela.
    effect((onCleanup) => {
      if (this.assessment() === null || this.transfer.opened()) return;
      const leave = untracked(() => [
        header.register({
          id: 'assessment-export',
          label: $localize`:@@training.assessments.export:Exportar Avaliação`,
          run: () => void this.export(),
          onScreen: true,
        }),
        header.register({
          id: 'assessment-delete',
          label: $localize`:@@training.assessments.delete:Excluir Avaliação`,
          run: () => void this.delete(),
        }),
      ]);
      onCleanup(() => leave.forEach((off) => off()));
    });
    this.destroyRef.onDestroy(() => this.revokePreview());
    void this.load();
  }

  protected async openDocument(document: AssessmentDocumentInfo): Promise<void> {
    this.revokePreview();
    const data = await this.repository.documentData(document.id);
    if (!data) return;
    const url = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(new Blob([data], { type: document.mediaType }));
    });
    if (url) {
      this.previewName.set(document.name);
      this.previewUrl.set(url);
    }
  }

  protected closePreview(): void {
    this.revokePreview();
  }

  protected async removeDocument(document: AssessmentDocumentInfo): Promise<void> {
    if (
      !this.doc.defaultView?.confirm(
        $localize`:@@training.assessments.confirm-remove-document:Remover este arquivo deste aparelho?`,
      )
    )
      return;
    await this.repository.removeDocument(document.id);
    this.docs.update((rows) => rows.filter((row) => row.id !== document.id));
    this.revokePreview();
    this.message.set(
      $localize`:@@training.assessments.document-removed:Arquivo removido deste aparelho.`,
    );
  }

  protected removeLabel(name: string): string {
    return $localize`:@@training.assessments.remove-document-label:Remover ${name}:name:`;
  }

  protected async export(): Promise<void> {
    const row = this.assessment();
    if (!row) return;
    this.message.set('');
    this.exportError.set('');
    try {
      const payload = await this.exports.build(row.id);
      if (!payload) return;
      this.delivery.download(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
        `avaliacao-fisica-${row.assessedOn}.json`,
      );
    } catch {
      this.exportError.set(
        $localize`:@@training.assessments.export-failed:Não foi possível salvar o arquivo. A avaliação continua neste aparelho. Com muitas fotos do relatório, ele pode ficar grande demais para o app.`,
      );
      return;
    }
    this.message.set(
      $localize`:@@training.assessments.exported:A avaliação e seus arquivos foram exportados para uma cópia local.`,
    );
  }

  protected async delete(): Promise<void> {
    const row = this.assessment();
    if (
      !row ||
      !this.doc.defaultView?.confirm(
        $localize`:@@training.assessments.confirm-delete:Excluir esta avaliação e todos os arquivos anexados? Esta ação não pode ser desfeita.`,
      )
    )
      return;
    await this.repository.delete(row.id);
    await this.router.navigateByUrl('/treino/corpo/avaliacoes');
  }

  protected async load(): Promise<void> {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.failed.set(false);
    try {
      const [row, documents] = await Promise.all([
        this.repository.get(id),
        this.repository.documents(id),
      ]);
      this.assessment.set(row ?? null);
      this.docs.set(documents);
    } catch {
      // A failed read does not mean the assessment is missing.
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  private revokePreview(): void {
    this.previewUrl.set(null);
  }
}
