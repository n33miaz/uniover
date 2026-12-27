import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { AssessmentBodyCandidate } from './assessment-body-transfer';
import type { AssessmentBodyTransferFlow } from './assessment-body-transfer-flow';
import { KIND_LABELS, measureLabel, METHOD_PREFIX, SOURCE_PREFIX } from './assessment-format';

/** The choice of which measures of an assessment go to the Body history. The page opens it and owns the flow. */
@Component({
  selector: 'app-assessment-body-transfer-panel',
  template: `
    @let transfer = flow();
    <section class="transfer ui-card ui-rise" aria-labelledby="transfer-title">
      <h3 id="transfer-title" i18n="@@training.assessments.transfer.title">
        Escolher Medidas para o Corpo
      </h3>
      <p class="muted" i18n="@@training.assessments.transfer.copy">
        Só os campos selecionados serão registrados com a data desta avaliação. Eles poderão
        sincronizar como os outros dados do Corpo. As imagens do relatório ficam neste aparelho e
        nunca são copiadas.
      </p>
      @if (transfer.loading()) {
        <p role="status" i18n="@@training.assessments.transfer.checking">
          Conferindo o histórico do Corpo…
        </p>
      } @else if (transfer.already()) {
        <p class="ui-notice" role="status" i18n="@@training.assessments.transfer.already">
          Estas medidas já foram transferidas para o Corpo. Uma nova importação do mesmo registro
          também será reconhecida neste aparelho.
        </p>
      } @else if (transfer.candidates().length === 0) {
        <p class="muted" i18n="@@training.assessments.transfer.none">
          Esta avaliação não tem medidas compatíveis e completas para o Corpo.
        </p>
      } @else {
        @if (measureCount() > transfer.candidates().length) {
          <p class="muted" i18n="@@training.assessments.transfer.filtered">
            Só aparecem valores numéricos com unidade e campo sem ambiguidade que o Corpo
            representa. Os demais permanecem apenas no histórico local.
          </p>
        }
        <fieldset>
          <legend i18n="@@training.assessments.transfer.choose">
            Marque cada campo que deseja copiar
          </legend>
          @for (candidate of transfer.candidates(); track candidate.key) {
            <label class="transfer-option option" [for]="transferInputId(candidate)">
              <input
                type="checkbox"
                [id]="transferInputId(candidate)"
                [disabled]="transfer.isDone(candidate.field)"
                [checked]="transfer.isSelected(candidate.key)"
                (change)="transfer.toggle(candidate.key, $any($event.target).checked)"
              />
              <span>
                <strong>{{ label(candidate.measure.type) }}</strong>
                <span>{{ candidateValueText(candidate) }}</span>
                <small>{{ candidateProvenance(candidate) }}</small>
                @if (transfer.isDone(candidate.field)) {
                  <small i18n="@@training.assessments.transfer.field-done">
                    Este campo já foi registrado
                  </small>
                }
              </span>
            </label>
          }
        </fieldset>
        @if (transfer.noteTooLong()) {
          <p class="ui-notice bad" role="alert" i18n="@@training.assessments.transfer.note-long">
            A origem selecionada é longa demais para a anotação do Corpo. Desmarque campos até a
            procedência caber por inteiro.
          </p>
        }
        @if (transfer.selected().length > 0) {
          <div class="transfer-note">
            <strong i18n="@@training.assessments.transfer.note-label">
              Anotação que será registrada no Corpo
            </strong>
            <p>{{ transfer.note() }}</p>
          </div>
        }
        @if (transfer.error()) {
          <p class="ui-notice bad" role="alert">{{ transfer.error() }}</p>
          <button
            type="button"
            class="secondary ui-btn"
            (click)="transfer.open()"
            i18n="@@training.assessments.transfer.retry"
          >
            Tentar de Novo
          </button>
        }
        <div class="transfer-actions">
          <button
            type="button"
            class="primary ui-btn"
            [disabled]="
              !transfer.checkComplete() ||
              transfer.saving() ||
              transfer.selected().length === 0 ||
              transfer.noteTooLong()
            "
            (click)="transfer.save()"
            i18n="@@training.assessments.transfer.confirm"
          >
            Registrar Campos Selecionados
          </button>
        </div>
      }
      @if (!transfer.loading()) {
        <button
          type="button"
          class="secondary ui-btn"
          [disabled]="transfer.saving()"
          (click)="transfer.close()"
          i18n="@@training.assessments.transfer.cancel"
        >
          Cancelar
        </button>
      }
    </section>
  `,
  styleUrl: './assessments.css',
  styles: `
    .transfer {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-4);
    }
    fieldset {
      padding: 0;
      border: 0;
    }
    legend {
      font-size: var(--fs-small);
    }
    .transfer-actions {
      display: grid;
    }
    .transfer-note {
      display: grid;
      gap: var(--space-1);
      overflow-wrap: anywhere;
      font-size: var(--fs-small);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssessmentBodyTransferPanel {
  readonly flow = input.required<AssessmentBodyTransferFlow>();
  /** How many measures the assessment has, including the ones that do not fit the Body history. */
  readonly measureCount = input.required<number>();
  protected readonly label = measureLabel;

  protected transferInputId(candidate: AssessmentBodyCandidate): string {
    return `body-transfer-${candidate.key}`;
  }

  protected candidateProvenance(candidate: AssessmentBodyCandidate): string {
    return [
      KIND_LABELS[candidate.measure.kind],
      candidate.measure.method ? `${METHOD_PREFIX}: ${candidate.measure.method}` : '',
      candidate.measure.source ? `${SOURCE_PREFIX}: ${candidate.measure.source}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  protected candidateValueText(candidate: AssessmentBodyCandidate): string {
    const value = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(
      candidate.value,
    );
    return `${value} ${candidate.unit}`;
  }
}
