import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { PowerRow, PowerWindow } from '../../shared/ui/power-window';
import { TvIcon } from '../../shared/ui/tv-icon';
import { VacuumStore } from './vacuum-store';
import type { VacuumUnit } from './vacuum-types';

/** "Esquecer o robô?": the window that "Ar" and the TV ask with. A failure stays inside it. */
@Component({
  selector: 'app-vacuum-forget',
  imports: [PowerRow, PowerWindow, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-power-window [label]="title" [error]="error()" [busy]="busy()" (closed)="closed.emit()">
      <app-power-row
        name="forget"
        [heading]="action()"
        [hint]="hint"
        [disabled]="busy()"
        [working]="busy()"
        (chosen)="forget()"
      >
        <app-tv-icon name="close" />
      </app-power-row>
    </app-power-window>
  `,
})
export class VacuumForget {
  readonly unit = input.required<VacuumUnit>();
  readonly closed = output<void>();

  private readonly store = inject(VacuumStore);
  private readonly window = viewChild.required(PowerWindow);
  protected readonly title = $localize`:@@vacuum.forget.title:Esquecer o robô?`;
  protected readonly action = computed(
    () => $localize`:@@vacuum.forget.action:Esquecer ${this.unit().name}:name:`,
  );
  protected readonly hint = $localize`:@@vacuum.forget.hint:Para usar de novo, será preciso conectar outra vez.`;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async forget(): Promise<void> {
    if (this.busy() || this.window().leaving) return;
    this.busy.set(true);
    this.error.set(null);
    this.error.set(await this.store.forget(this.unit().id));
    this.busy.set(false);
    if (this.error() === null) this.window().leave();
  }
}
