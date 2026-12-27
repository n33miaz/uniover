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
      <h2 id="title" class="title" i18n="@@training.assessments.title">Avaliações Físicas</h2>
      <a class="primary ui-btn block go" routerLink="nova">
        <app-training-glyph name="plus" />
        <span i18n="@@training.assessments.new">Nova Avaliação</span>
      </a>
      <a class="secondary ui-btn block" routerLink="importar" i18n="@@training.assessments.import"
        >Importar Arquivo</a
      >
      <aside class="privacy ui-notice" role="note">
        <strong i18n="@@training.assessments.private-title">Somente Neste Aparelho</strong>
        <p i18n="@@training.assessments.private-copy">
          Nada aqui é enviado ou sincronizado. Exporte uma cópia para não perder os registros.
        </p>
      </aside>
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
        <section class="empty ui-card calm">
          <span class="ui-tile lg"><app-training-glyph name="list" /></span>
          <h3 i18n="@@training.assessments.empty-title">Seu Histórico Começa Aqui</h3>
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
  styleUrls: ['../../shell/form-parts.css', '../../shell/empty-card.css', './assessments.css'],
  styles: `
    .privacy {
      display: grid;
      gap: var(--space-1);
    }
    .privacy p {
      font-weight: 400;
    }
    .record app-training-glyph {
      color: var(--a-ink3);
    }
    /* O título do vazio cabe numa linha em qualquer largura. */
    .empty h3 {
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
