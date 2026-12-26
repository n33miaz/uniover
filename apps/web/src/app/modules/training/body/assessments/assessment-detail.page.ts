import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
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
import { TrainingSheet } from '../../shell/training-sheet';
import { AssessmentDetailSkeleton } from './assessment-skeletons';

@Component({
  selector: 'app-physical-assessment-detail-page',
  imports: [RouterLink, AssessmentBodyTransferPanel, AssessmentDetailSkeleton, TrainingSheet],
  template: `
    <div class="page" aria-labelledby="title">
      @if (loading()) {
        <app-assessment-detail-skeleton />
      } @else if (failed()) {
        <h1 id="title" i18n="@@training.assessments.detail-title">Avaliação Física</h1>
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
          class="secondary ui-btn"
          routerLink="/treino/corpo/avaliacoes"
          i18n="@@training.assessments.back-to-list"
          >Ver Avaliações</a
        >
      } @else if (assessment(); as row) {
        <header>
          <h1 id="title">{{ title(row) }}</h1>
          <p class="muted">
            {{ row.origin || missingOrigin }}
            @if (row.professional) {
              · {{ row.professional }}
            }
          </p>
        </header>
        @if (row.reportedAgeYears !== null && row.reportedAgeYears !== undefined) {
          <p class="muted">{{ ageLabel }} · {{ row.reportedAgeYears }}</p>
        }
        @if (row.statedGoal || row.activityStatus || row.plannedFrequencyPerWeek !== null) {
          <section class="context-card ui-card" aria-label="{{ contextLabel }}">
            <h2 i18n="@@training.assessments.report-context">Contexto Informado no Relatório</h2>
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
          <h2 i18n="@@training.assessments.measurements-title">Medidas e Resultados</h2>
          @if ((row.measurements?.length ?? 0) === 0) {
            <p class="muted" i18n="@@training.assessments.no-measures">
              Nenhuma medida registrada.
            </p>
          }
          @for (measure of row.measurements ?? []; track $index) {
            <article class="measure">
              <div class="measure-head">
                <strong>{{ label(measure.type) }}</strong><span
                  class="ui-chip"
                  [class.accent]="measure.kind === 'calculated'"
                  >{{ kindLabel(measure.kind) }}</span
                >
              </div>
              <p class="value">{{ valueText(measure) }}</p>
              <div class="metadata muted">
                @if (measure.side) {
                  <span>{{ sideLabel(measure.side) }}</span>
                }
                @if (measure.method) {
                  <span>{{ methodPrefix }} · {{ measure.method }}</span>
                }
                @if (measure.source) {
                  <span>{{ sourcePrefix }} · {{ measure.source }}</span>
                }
              </div>
            </article>
          }
        </section>
        @if (row.notes) {
          <section class="context-card ui-card">
            <h2 i18n="@@training.assessments.notes-title">Observações</h2>
            <p>{{ row.notes }}</p>
          </section>
        }
        <section class="documents" aria-labelledby="documents-title">
          <h2 id="documents-title" i18n="@@training.assessments.documents-title">
            Fotos do Relatório
          </h2>
          @if (docs().length === 0) {
            <p class="muted" i18n="@@training.assessments.no-documents">Nenhum arquivo anexado.</p>
          } @else {
            <p class="muted" i18n="@@training.assessments.documents-local">
              Arquivos salvos apenas neste aparelho.
            </p>
          }
          @for (doc of docs(); track doc.id) {
            <div class="document-row">
              <button type="button" class="document-name" (click)="openDocument(doc)">
                {{ doc.name }}
              </button>
              <button
                type="button"
                class="quiet"
                (click)="removeDocument(doc)"
                [attr.aria-label]="removeLabel(doc.name)"
                i18n="@@training.assessments.remove-document"
              >
                Remover
              </button>
            </div>
          }
        </section>
        @if (transfer.opened()) {
          <app-assessment-body-transfer-panel
            [flow]="transfer"
            [measureCount]="row.measurements?.length ?? 0"
          />
        } @else {
          <div class="actions">
            <a class="primary ui-btn" [routerLink]="['editar']" i18n="@@training.assessments.edit"
              >Editar Avaliação</a
            >
            <button
              class="secondary ui-btn"
              type="button"
              (click)="transfer.open()"
              i18n="@@training.assessments.transfer.open"
            >
              Levar Medidas ao Corpo…
            </button>
            <button
              class="secondary ui-btn"
              type="button"
              (click)="export()"
              i18n="@@training.assessments.export"
            >
              Exportar Avaliação
            </button>
            <button
              class="delete"
              type="button"
              (click)="delete()"
              i18n="@@training.assessments.delete"
            >
              Excluir Avaliação
            </button>
          </div>
        }
        @if (message()) {
          <p class="ui-notice ok" role="status">{{ message() }}</p>
        }
        @if (exportError()) {
          <p class="ui-notice bad" role="alert">{{ exportError() }}</p>
        }
        @if (previewUrl(); as url) {
          <app-training-sheet [heading]="previewName()" (closed)="closePreview()">
            <img class="preview" [src]="url" alt="{{ previewAlt }}" />
          </app-training-sheet>
        }
      } @else {
        <h1 id="title" i18n="@@training.assessments.not-found">Avaliação Não Encontrada</h1>
        <a
          class="secondary ui-btn"
          routerLink="/treino/corpo/avaliacoes"
          i18n="@@training.assessments.back-to-list"
          >Ver Avaliações</a
        >
      }
    </div>
  `,
  styleUrl: './assessments.css',
  styles: `
    .failed {
      flex-direction: column;
    }
    .context-card {
      display: grid;
      gap: var(--space-2);
      padding: var(--space-3);
    }
    .measurements,
    .actions {
      display: grid;
      gap: var(--space-2);
    }
    .measure,
    .document-row {
      padding-bottom: var(--space-2);
      border-bottom: 1px solid var(--a-line);
    }
    .measure-head,
    .document-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: var(--space-2);
    }
    .value {
      font-size: var(--fs-title);
      font-weight: 700;
    }
    .metadata {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1) var(--space-3);
    }
    .document-name,
    .quiet,
    .delete {
      min-height: var(--tap);
      padding: 0;
      border: 0;
      color: var(--a-ink);
      background: none;
      font: inherit;
    }
    .document-name {
      flex: 1;
      overflow-wrap: anywhere;
      text-align: left;
      text-decoration: underline;
    }
    .quiet {
      color: var(--a-ink2);
    }
    .delete {
      color: var(--a-bad-ink);
      font-weight: 650;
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
