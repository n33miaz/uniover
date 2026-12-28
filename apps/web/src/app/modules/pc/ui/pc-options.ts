import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  output,
  signal,
  viewChildren,
} from '@angular/core';
import { PcAvailability, type PcSummary } from '../../../core/modules/pc-availability';
import { PcSharing } from '../data/pc-sharing';
import { ReceivedFrom } from '../../../shared/ui/received-from';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TvIcon } from '../../../shared/ui/tv-icon';

type PickablePc = PcSummary & { readonly id: string };

function pickable(pcs: readonly PcSummary[]): readonly PickablePc[] {
  return pcs.filter((pc): pc is PickablePc => pc.id !== undefined);
}

/** There is a PC to change to: one the API identifies and that is not the one in use. */
export function hasOtherPc(pcs: readonly PcSummary[], inUse: string | null): boolean {
  return pickable(pcs).some((pc) => pc.id !== inUse);
}

/**
 * The PCs of the person as a group of options, the one in use checked. The arrows only move the focus: a change of PC
 * interrupts what is open, so it takes a tap, Enter or Space.
 */
@Component({
  selector: 'app-pc-options',
  imports: [ReceivedFrom, StatusDot, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="options" role="radiogroup" [attr.aria-label]="groupLabel">
      @for (pc of pcs(); track pc.id; let index = $index) {
        <button
          #option
          type="button"
          role="radio"
          [attr.aria-checked]="pc.id === inUse()"
          [attr.tabindex]="index === tabStop() ? 0 : -1"
          (focus)="focused.set(pc.id)"
          (keydown)="move($event, index)"
          (click)="choose(pc)"
        >
          <app-status-dot [phase]="pc.online ? 'connected' : 'pc-off'" />
          <span class="who"
            ><b>{{ pc.name }}</b>
            @if (sharing.find(pc.id); as received) {
              <app-received-from [owner]="received.ownerName" [until]="received.until" />
            }
            <small>{{ pc.online ? onLabel : offLabel }}</small></span
          >
          @if (pc.id === inUse()) {
            <small i18n="@@pc.options.in-use">Em Uso</small>
            <app-tv-icon name="check" />
          }
        </button>
      }
    </div>
  `,
  styles: `
    .options {
      display: grid;
      gap: var(--space-1);
    }
    button {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      width: 100%;
      min-height: 56px;
      padding: var(--space-2) var(--space-3);
      border: 0;
      border-radius: var(--radius);
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    button[aria-checked='true'] {
      background: var(--a-accent-soft);
    }
    .who {
      display: grid;
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    small {
      color: var(--a-ink2);
      font-size: var(--fs-small);
    }
  `,
})
export class PcOptions {
  private readonly availability = inject(PcAvailability);
  protected readonly sharing = inject(PcSharing);
  private readonly options = viewChildren<ElementRef<HTMLButtonElement>>('option');
  readonly chosen = output<void>();

  protected readonly groupLabel = $localize`:@@pc.options.label:PC que o controle usa`;
  protected readonly onLabel = $localize`:@@pc.list.on:Conectado`;
  protected readonly offLabel = $localize`:@@pc.list.off:Sem Conexão`;
  protected readonly inUse = this.availability.inUse;
  protected readonly pcs = computed(() => pickable(this.availability.status()?.pcs ?? []));
  protected readonly focused = signal<string | null>(null);
  /** One stop for the Tab key: where the focus was, else the PC in use, else the first. */
  protected readonly tabStop = computed(() => {
    const at = (id: string | null) => this.pcs().findIndex((pc) => pc.id === id);
    const last = at(this.focused());
    return Math.max(0, last >= 0 ? last : at(this.inUse()));
  });

  protected move(event: KeyboardEvent, from: number): void {
    // A modified arrow is a browser or system shortcut, such as Alt+Left to go back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const count = this.pcs().length;
    const targets: Partial<Record<string, number>> = {
      ArrowDown: (from + 1) % count,
      ArrowRight: (from + 1) % count,
      ArrowUp: (from + count - 1) % count,
      ArrowLeft: (from + count - 1) % count,
      Home: 0,
      End: count - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.options()[target]?.nativeElement.focus();
  }

  protected choose(pc: PickablePc): void {
    void this.availability.use({ id: pc.id, name: pc.name });
    this.chosen.emit();
  }
}
