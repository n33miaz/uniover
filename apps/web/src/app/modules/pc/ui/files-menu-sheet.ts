import { ChangeDetectionStrategy, Component, input, output, viewChild } from '@angular/core';
import { PcIcon, type PcIconName } from './pc-icon';
import { PcSheet } from './pc-sheet';

export interface PcFilesAction {
  readonly id: string;
  readonly icon: PcIconName;
  readonly label: string;
  readonly disabled?: boolean;
}

/** What can be done with a file, or in the open folder: one line for each, in the shared sheet. */
@Component({
  selector: 'app-pc-files-menu-sheet',
  imports: [PcIcon, PcSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-pc-sheet #sheet [heading]="heading()" [showHeading]="true" (closed)="closed.emit()">
      @if (about(); as text) {
        <p>{{ text }}</p>
      }
      <ul class="ui-plain">
        @for (action of actions(); track action.id) {
          <li>
            <button
              type="button"
              [attr.data-action]="action.id"
              [disabled]="action.disabled"
              (click)="choose(action.id)"
            >
              <app-pc-icon [name]="action.icon" />
              <span>{{ action.label }}</span>
            </button>
          </li>
        }
      </ul>
    </app-pc-sheet>
  `,
  styles: `
    /* The title is the name of a file, which may have no space to break at. */
    :host {
      overflow-wrap: anywhere;
    }
    p {
      margin: calc(-1 * var(--space-2)) 0 var(--space-3);
      color: var(--a-ink2);
      font-size: var(--fs-small);
      text-align: center;
    }
    ul {
      display: grid;
      gap: var(--space-1);
    }
    button {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      width: 100%;
      min-height: var(--tap);
      padding: var(--space-2) var(--space-3);
      border: 0;
      border-radius: var(--radius);
      background: transparent;
      color: var(--a-ink);
      font: inherit;
      font-weight: 600;
      text-align: left;
      cursor: pointer;
    }
    button:active:not(:disabled) {
      background: var(--a-accent-soft);
    }
    button:disabled {
      opacity: 0.55;
      cursor: default;
    }
    app-pc-icon {
      color: var(--a-ink2);
    }
  `,
})
export class PcFilesMenuSheet {
  readonly heading = input.required<string>();
  readonly about = input('');
  readonly actions = input.required<readonly PcFilesAction[]>();
  readonly chosen = output<string>();
  readonly closed = output<void>();
  private readonly sheet = viewChild.required<PcSheet>('sheet');

  /** Closed first, in the same tap: the picker of files, or another sheet, comes next. */
  protected choose(id: string): void {
    this.sheet().closeNow();
    this.chosen.emit(id);
  }
}
