import { Injectable, computed, effect, inject } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PcScreenAccess } from './screen-access';

/** Per account on this device: the PC name and whether the Mouse | Tela switch exists. */
export const PC_LOOK_KEY = 'uniover.pc.look.v1';
/** Read by `boot-skeleton.js` before the app starts ('0' = no switch); no account or name in it. */
export const PC_BOOT_SWITCH_KEY = 'uniover.pc.switch';

interface PcLookValue {
  readonly name: string | null;
  readonly screen: boolean;
}

function readLook(accountId: string): PcLookValue | null {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(`${PC_LOOK_KEY}.${encodeURIComponent(accountId)}`) ?? 'null',
    );
    if (!raw || typeof raw !== 'object') return null;
    const { name, screen } = raw as Record<string, unknown>;
    return { name: typeof name === 'string' && name ? name : null, screen: screen === true };
  } catch {
    return null;
  }
}

/**
 * What the remote looked like last time, so the first frame already has the final layout: the name in the header and the
 * room of the Mouse | Tela switch. The first answer of the API always wins over it.
 */
@Injectable({ providedIn: 'root' })
export class PcLook {
  private readonly availability = inject(PcAvailability);
  private readonly access = inject(PcScreenAccess);
  private readonly choice = inject(PcChoice);
  private readonly session = inject(SessionState);

  private readonly remembered = computed(() => {
    const accountId = this.session.accountId();
    return accountId ? readLook(accountId) : null;
  });

  /** The name of the PC in use; `null` while nothing is known about it (the title then falls back to "PC"). */
  readonly name = computed(() => {
    const status = this.availability.status();
    if (status) return status.name ?? null;
    return this.choice.current()?.name ?? this.remembered()?.name ?? null;
  });
  /** Before the first answer: whether the switch will be there. Never seen before, the account permission decides. */
  readonly expectsSwitch = computed(
    () => this.access.accountCanView() && (this.remembered()?.screen ?? true),
  );

  constructor() {
    effect(() => {
      const status = this.availability.status();
      const accountId = this.session.accountId();
      // Without a connected PC the capabilities may be missing: only a connected one says what the remote looks like.
      if (!status?.online || !accountId) return;
      const screen = this.access.allowed();
      try {
        localStorage.setItem(
          `${PC_LOOK_KEY}.${encodeURIComponent(accountId)}`,
          JSON.stringify({ name: status.name ?? null, screen }),
        );
        localStorage.setItem(PC_BOOT_SWITCH_KEY, screen ? '1' : '0');
      } catch {
        // No storage: the next visit starts from the defaults.
      }
    });
  }
}
