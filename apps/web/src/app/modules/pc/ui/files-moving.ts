import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { PcFiles } from '../data/pc-files';

/** How many failed files are told by name; the rest is a number. */
const SHOWN_FAILURES = 3;

/**
 * What is on the way between the phone and the PC, and how it ended: the same lines in the Transfer sheet and in the page of
 * the files. What it wraps is what the person can do, and leaves when nothing can be done.
 */
@Component({
  selector: 'app-pc-files-moving',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (files.progress(); as now) {
      <div class="moving">
        <p
          class="progress"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          [attr.aria-valuenow]="now.percent"
          [attr.aria-label]="now.name"
        >
          <span class="name">{{ now.name }}</span>&ngsp;
          <span class="count" i18n="@@pc.files.progress"
            >· {{ now.percent }}% · {{ now.position }} de {{ now.total }}</span
          >
        </p>
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'cancel'"
          (click)="files.cancel()"
          i18n="@@pc.files.cancel"
        >
          Cancelar
        </button>
      </div>
      <span class="track" aria-hidden="true" [style.--done]="now.percent / 100"></span>
      @if (now.cut && !door()) {
        <p class="hint" role="status" i18n="@@pc.files.cut">
          A conexão caiu. Continua de onde parou.
        </p>
      }
    }

    @if (door(); as door) {
      <p class="hint" role="status" [attr.data-door]="door.kind">{{ door.text }}</p>
      @if (door.kind !== 'closed') {
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'retry'"
          (click)="files.retry()"
          i18n="@@pc.files.retry"
        >
          Tentar de Novo
        </button>
      }
    } @else {
      <ng-content />
    }

    @for (file of files.ready(); track file) {
      <div class="moving">
        <p class="progress">
          <span class="name">{{ file.name }}</span>
        </p>
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'save'"
          [attr.aria-label]="saveLabel(file)"
          (click)="files.save(file)"
          i18n="@@pc.files.save"
        >
          Salvar no Celular
        </button>
      </div>
    }
    @if (files.notice(); as text) {
      <p class="ui-notice" role="status">{{ text }}</p>
    }
    @if (failures(); as lines) {
      <div class="ui-notice bad failures" role="alert">
        @for (line of lines; track $index) {
          <p>{{ line }}</p>
        }
      </div>
    }
  `,
  styleUrls: ['./transfer-card.css', './files-moving.css'],
})
export class PcFilesMoving {
  protected readonly files = inject(PcFiles);
  /** Off: only what a transfer ran into is told, not what the next one would. */
  readonly ahead = input(true);
  protected readonly door = computed(() => (this.ahead() ? this.files.door() : this.files.told()));
  protected readonly failures = computed(() => {
    const all = this.files.failures();
    if (all.length === 0) return null;
    const more = all.length - SHOWN_FAILURES;
    const shown = all.slice(0, SHOWN_FAILURES);
    if (more <= 0) return shown;
    const rest =
      more === 1
        ? $localize`:@@pc.files.more-failures.one:E mais 1 não foi trocado.`
        : $localize`:@@pc.files.more-failures.many:E mais ${more}:count: não foram trocados.`;
    return [...shown, rest];
  });

  protected saveLabel(file: File): string {
    return $localize`:@@pc.files.save-label:Salvar no Celular: ${file.name}:name:`;
  }
}
