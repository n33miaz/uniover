import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { AssessmentBodyCandidate } from './assessment-body-transfer';
import type { AssessmentBodyTransferFlow } from './assessment-body-transfer-flow';
import { KIND_LABELS, measureLabel, METHOD_PREFIX, SOURCE_PREFIX } from './assessment-format';

/** The choice of which measures of an assessment go to the Body history. The page opens it and owns the flow. */
@Component({
  selector: 'app-assessment-body-transfer-panel',
  template: `
    @let transfer = flow();
    <section class="transfer" aria-labelledby="transfer-title">
      <h2 id="transfer-title" i18n="@@training.assessments.transfer.title">
        Escolher Medidas para o Corpo
      </h2>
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
        <p class="transfer-status" role="status" i18n="@@training.assessments.transfer.already">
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
        <fieldset class="transfer-fields">
          <legend i18n="@@training.assessments.transfer.choose">
            Marque cada campo que deseja copiar
          </legend>
          @for (candidate of transfer.candidates(); track candidate.key) {
            <label class="transfer-option" [for]="transferInputId(candidate)">
              <input
                type="checkbox"
                [id]="transferInputId(candidate)"
                [disabled]="transfer.isDone(candidate.field)"
                [checked]="transfer.isSelected(candidate.key)"
                (change)="transfer.toggle(candidate.key, $any($event.target).checked)"
              />
              <span class="transfer-value">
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
          <p class="transfer-error" role="alert" i18n="@@training.assessments.transfer.note-long">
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
          <p class="transfer-error" role="alert">{{ transfer.error() }}</p>
          <button
            type="button"
            class="secondary"
            (click)="transfer.open()"
            i18n="@@training.assessments.transfer.retry"
          >
            Conferir Novamente
          </button>
        }
        <div class="transfer-actions">
          <button
            type="button"
            class="primary"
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
          <button
            type="button"
            class="secondary"
            [disabled]="transfer.saving()"
            (click)="transfer.close()"
            i18n="@@training.assessments.transfer.cancel"
          >
            Cancelar
          </button>
        </div>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: 1rem;
    }
    .muted {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    .transfer {
      display: grid;
      gap: 7px;
      padding: var(--space-3);
      border-radius: var(--radius);
      background: var(--a-surface-2);
    }
    .primary {
      color: var(--a-on-accent, white);
      background: var(--a-accent);
    }
    .secondary {
      color: var(--a-ink);
      background: var(--a-surface-2);
    }
    .transfer-fields {
      display: grid;
      gap: 4px;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .transfer-fields legend {
      margin-bottom: 6px;
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    .transfer-option {
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      min-height: var(--tap);
      padding: 8px;
      border: 1px solid var(--a-line);
      border-radius: var(--radius-sm);
      background: var(--a-surface);
    }
    .transfer-option input {
      width: 20px;
      height: 20px;
      margin: 2px 0 0;
      accent-color: var(--a-accent);
    }
    .transfer-value {
      display: grid;
      gap: 2px;
      min-width: 0;
    }
    .transfer-value small {
      overflow-wrap: anywhere;
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    .transfer-status {
      margin: 0;
      padding: var(--space-2);
      border-radius: var(--radius-sm);
      background: var(--a-surface);
    }
    .transfer-note {
      display: grid;
      gap: 4px;
      padding: var(--space-2);
      border: 1px solid var(--a-line);
      border-radius: var(--radius-sm);
      background: var(--a-surface);
      overflow-wrap: anywhere;
      font-size: var(--fs-small);
    }
    .transfer-note p {
      margin: 0;
      color: var(--a-ink2);
    }
    .transfer-error {
      margin: 0;
      color: var(--a-bad-ink);
      font-size: var(--fs-small);
    }
    .transfer-actions {
      display: grid;
      gap: var(--space-2);
    }
    .transfer-actions > * {
      min-height: var(--tap);
      border: 0;
      border-radius: var(--radius-sm);
      font: inherit;
      font-weight: 650;
    }
    .transfer-actions button:disabled {
      opacity: 0.55;
    }
    button:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: 3px;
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
