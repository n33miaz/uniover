import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { assessmentTitle } from './assessment-format';
import { TrainingGlyph } from '../../shell/training-glyph';
import { AssessmentsListSkeleton } from './assessment-skeletons';

@Component({
  selector: 'app-physical-assessments-page',
  imports: [RouterLink, TrainingGlyph, AssessmentsListSkeleton],
  template: `
    <div class="page" aria-labelledby="title">
      <h1 id="title" i18n="@@training.assessments.title">Avaliações Físicas</h1>
      <aside class="privacy ui-notice" role="note">
        <strong i18n="@@training.assessments.private-title">Somente Neste Aparelho</strong>
        <p i18n="@@training.assessments.private-copy">
          Nada aqui é enviado ou sincronizado. Exporte uma cópia para não perder os registros.
        </p>
      </aside>
      <div class="actions">
        <a class="primary ui-btn" routerLink="nova" i18n="@@training.assessments.new"
          >Nova Avaliação</a
        >
        <a class="secondary ui-btn" routerLink="importar" i18n="@@training.assessments.import"
          >Importar Arquivo</a
        >
      </div>
      @if (loading()) {
        <app-assessments-list-skeleton />
      } @else if (failed()) {
        <section class="failed ui-notice bad" role="alert">
          <p i18n="@@training.assessments.list-failed">
            Não foi possível ler as avaliações deste aparelho.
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
      } @else if (rows().length === 0) {
        <section class="empty">
          <span class="ui-tile lg"><app-training-glyph name="list" /></span>
          <h2 i18n="@@training.assessments.empty-title">Seu Histórico Começa Aqui</h2>
        </section>
      } @else {
        <section aria-label="{{ historyLabel }}" class="ui-group">
          @for (row of rows(); track row.id) {
            <a class="record ui-row" [routerLink]="[row.id]">
              <span class="ui-row-text">
                <span class="ui-row-title">{{ title(row) }}</span>
                <span class="ui-row-sub"
                  >{{ row.origin || row.professional || sourceFallback }} ·
                  {{ measureCount(row.measurements?.length ?? 0) }}</span
                >
              </span>
              <app-training-glyph name="next" />
            </a>
          }
        </section>
      }
    </div>
  `,
  styleUrl: './assessments.css',
  styles: `
    .privacy {
      display: grid;
      gap: var(--space-1);
    }
    .privacy p {
      font-weight: 400;
    }
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-2);
    }
    .actions a {
      padding-inline: var(--space-2);
    }
    .failed {
      flex-direction: column;
    }
    .record app-training-glyph {
      color: var(--a-ink3);
    }
    .empty {
      display: grid;
      justify-items: center;
      gap: var(--space-3);
      padding: var(--space-6) 0;
    }
    /* O título do vazio cabe numa linha em qualquer largura. */
    .empty h2 {
      font-size: clamp(1.0625rem, 5vw, 1.25rem);
      white-space: nowrap;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhysicalAssessmentsPage {
  private readonly repository = inject(PhysicalAssessmentRepository);
  protected readonly rows = signal<LocalPhysicalAssessment[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly historyLabel = $localize`:@@training.assessments.history:Histórico de avaliações`;
  protected readonly sourceFallback = $localize`:@@training.assessments.unknown-origin:Origem não informada`;
  protected readonly measureCount = (count: number) =>
    count === 1
      ? $localize`:@@training.assessments.one-measure:1\u00a0medida`
      : $localize`:@@training.assessments.measure-count:${count}:count:\u00a0medidas`;
  protected readonly title = assessmentTitle;

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.rows.set((await this.repository.list()).reverse());
    } catch {
      // Uma leitura que falha não é um histórico vazio.
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
