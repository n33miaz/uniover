import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { PcAvailability, type PcSummary } from '../../../core/modules/pc-availability';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { PcOptions, hasOtherPc } from './pc-options';
import { PcSheet } from './pc-sheet';

/**
 * The sheet the name in the header opens: the PCs of the person, which one the remote uses now and whether each is on.
 * With another PC to pick, the rows are options and touching one chooses it. An API that does not identify the PCs keeps
 * the plain list and the rule it follows (the connected one, then the oldest).
 */
@Component({
  selector: 'app-pc-list-sheet',
  imports: [PcOptions, PcSheet, StatusDot, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-pc-sheet #sheet [heading]="heading" (closed)="leave()">
      @if (choosing()) {
        <app-pc-options (chosen)="sheet.closeNow()" />
      } @else {
        <ul>
          @for (pc of pcs(); track $index) {
            <li [attr.aria-current]="pc.current ? 'true' : null">
              <app-status-dot [phase]="pc.online ? 'connected' : 'pc-off'" />
              <span class="who"
                ><b>{{ pc.name }}</b
                ><small>{{ pc.online ? onLabel : offLabel }}</small></span
              >
              @if (pc.current) {
                <app-tv-icon name="check" />
              }
            </li>
          }
        </ul>
        @if (pcs().length > 1) {
          <p i18n="@@pc.list.rule">O controle usa o PC que está conectado.</p>
        }
      }
      <button type="button" class="ui-btn secondary" (click)="connect()" i18n="@@pc.list.connect">
        Conectar Outro PC
      </button>
    </app-pc-sheet>
  `,
  styles: `
    ul {
      display: grid;
      gap: var(--space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      min-height: 56px;
      padding: var(--space-2) var(--space-3);
      border-radius: var(--radius);
    }
    li[aria-current] {
      background: var(--a-accent-soft);
    }
    .who {
      display: grid;
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    small,
    p {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
    p {
      margin: var(--space-2) 0 0;
      text-align: center;
    }
    .ui-btn {
      width: 100%;
      margin-top: var(--space-3);
    }
  `,
})
export class PcListSheet {
  private readonly availability = inject(PcAvailability);
  private readonly router = inject(Router);
  private readonly sheet = viewChild.required<PcSheet>('sheet');
  private connecting = false;

  /** The name in the header: the only line while the API does not list the PCs. */
  readonly title = input.required<string>();
  readonly closed = output<void>();

  protected readonly heading = $localize`:@@pc.list.title:Seus PCs`;
  protected readonly onLabel = $localize`:@@pc.list.on:Conectado`;
  protected readonly offLabel = $localize`:@@pc.list.off:Sem Conexão`;
  protected readonly pcs = computed<readonly PcSummary[]>(() => {
    const status = this.availability.status();
    if (!status?.available) return [];
    if (status.pcs?.length) return status.pcs;
    return [{ name: this.title(), online: status.online, current: true }];
  });

  protected readonly choosing = computed(() => hasOtherPc(this.pcs(), this.availability.inUse()));

  protected connect(): void {
    this.connecting = true;
    this.sheet().close();
  }

  protected leave(): void {
    this.closed.emit();
    if (this.connecting) void this.router.navigateByUrl('/conectar');
  }
}
