import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { SessionState } from '../../../core/session/session-state';
import { PcStartupWait } from '../data/pc-bitlocker';
import { PcSharing } from '../data/pc-sharing';
import { PcWakeApi, type WakeOutcome, type WakePc } from '../data/pc-wake';

/**
 * Wakes the PC in use, which is off, through another PC of the account that is connected. Each connected PC has its own
 * button: only the person knows which one is on the same network. Shows nothing without one, or to a guest.
 */
@Component({
  selector: 'app-pc-wake',
  imports: [AdminMark],
  host: { '[hidden]': 'empty()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (target(); as pc) {
      @if (helpers().length > 0) {
        <p>
          <ng-container i18n="@@pc.wake.text"
            >Um PC ligado na mesma rede pode ligar este.</ng-container
          >&ngsp;<app-admin-mark />
        </p>
        @for (helper of helpers(); track helper.id) {
          <button
            type="button"
            class="ui-btn secondary"
            [disabled]="sending()"
            (click)="wake(pc, helper)"
            i18n="@@pc.wake.button"
          >
            Ligar Usando {{ helper.name }}
          </button>
        }
      }
      <div role="status">
        @if (outcome(); as result) {
          <p class="ui-notice" [class.ok]="result.ok" [class.bad]="!result.ok">
            {{ result.message }}
          </p>
        }
      </div>
    }
  `,
  styleUrl: './pc-wake.css',
})
export class PcWake {
  private readonly api = inject(PcWakeApi);
  private readonly availability = inject(PcAvailability);
  private readonly session = inject(SessionState);
  private readonly sharing = inject(PcSharing);
  private readonly startup = inject(PcStartupWait);

  /** A computer of somebody else is neither woken nor asked to wake another one. */
  private readonly targetId = computed(() =>
    this.session.isAuthenticated() &&
    this.session.role() === 'owner' &&
    this.sharing.inUse() === null
      ? this.availability.inUse()
      : null,
  );
  protected readonly target = computed<WakePc | null>(() => {
    const id = this.targetId();
    const status = this.availability.status();
    if (id === null || !status || status.online) return null;
    return { id, name: status.name ?? $localize`:@@pc.header.title:PC` };
  });
  protected readonly helpers = computed<readonly WakePc[]>(() =>
    (this.availability.status()?.pcs ?? []).flatMap(({ id, name, online }) =>
      online && id !== undefined && id !== this.targetId() && this.sharing.find(id) === null
        ? [{ id, name }]
        : [],
    ),
  );
  /** Both belong to one PC: another one in use starts clean. */
  protected readonly sending = linkedSignal({ source: this.targetId, computation: () => false });
  protected readonly outcome = linkedSignal<string | null, WakeOutcome | null>({
    source: this.targetId,
    computation: () => null,
  });
  protected readonly empty = computed(
    () => this.target() === null || (this.helpers().length === 0 && this.outcome() === null),
  );

  protected async wake(pc: WakePc, helper: WakePc): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    this.outcome.set(null);
    const protector = this.availability.status()?.startupProtector;
    const outcome = await this.api.wake(pc, helper);
    if (outcome.ok) this.startup.begin(pc.id, protector);
    if (this.targetId() !== pc.id) return;
    this.sending.set(false);
    this.outcome.set(outcome);
    // A refusal may mean that the list on the screen is old: one of the two PCs changed state.
    if (!outcome.ok) void this.availability.refresh();
  }
}
