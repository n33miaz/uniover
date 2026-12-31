import {
  Injectable,
  InjectionToken,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  PcAvailability,
  type PcStartupProtector,
  type PcStatus,
} from '../../../core/modules/pc-availability';
import { AccountScope } from '../../../core/session/account-scope';

/** How long a PC that was asked to start may stay away before the app says what it may be waiting for. */
export const PC_STARTUP_WAIT_MS = new InjectionToken<number>('PC_STARTUP_WAIT_MS', {
  providedIn: 'root',
  factory: () => 90_000,
});

interface Start {
  /** Who asked: another account never inherits the wait. */
  readonly account: string | null;
  readonly protector: PcStartupProtector;
  readonly late: boolean;
}

/**
 * The PCs this app asked to turn on or restart and that ask for a BitLocker secret before Windows. Nothing on the PC can
 * tell that it is stopped there: the app only knows that it did not come back. Kept in memory, one entry for each PC.
 */
@Injectable({ providedIn: 'root' })
export class PcStartupWait {
  private readonly availability = inject(PcAvailability);
  private readonly account = inject(AccountScope).id;
  private readonly waitMs = inject(PC_STARTUP_WAIT_MS);
  private readonly starts = signal<ReadonlyMap<string, Start>>(new Map());
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The PCs already seen off since the request: connected again, they are back. */
  private readonly away = new Set<string>();

  /** What the PC in use, which is off, may be waiting for; `null` when there is nothing to say. */
  readonly waitingFor = computed<PcStartupProtector | null>(() => {
    const pc = this.availability.inUse();
    const start = pc === null ? undefined : this.starts().get(pc);
    return start?.late && this.availability.status()?.online === false ? start.protector : null;
  });

  constructor() {
    effect(() => {
      const starts = this.starts();
      if (starts.size === 0) return;
      const account = this.account();
      untracked(() => {
        for (const [pc, start] of starts) if (start.account !== account) this.forget(pc);
      });
    });
    effect(() => {
      const status = this.availability.status();
      const selected = this.availability.inUse();
      if (!status) return;
      untracked(() => {
        for (const [pc, start] of this.starts()) {
          const online = this.onlineNow(pc, status, selected);
          if (online === false) this.away.add(pc);
          else if (online && (start.late || this.away.has(pc))) this.forget(pc);
        }
      });
    });
  }

  /** The request to turn on or restart left. A PC that asks for nothing is not followed. */
  begin(pc: string | null, protector: PcStartupProtector | undefined): void {
    if (pc === null) return;
    this.forget(pc);
    if (protector === undefined) return;
    if (this.availability.status()?.online === false) this.away.add(pc);
    const start: Start = { account: untracked(this.account), protector, late: false };
    this.put(pc, start);
    this.timers.set(
      pc,
      setTimeout(() => void this.expire(pc, start), this.waitMs),
    );
  }

  /** The PC is back, or it is not going to restart. */
  forget(pc: string | null): void {
    if (pc === null) return;
    clearTimeout(this.timers.get(pc));
    this.timers.delete(pc);
    this.away.delete(pc);
    if (!this.starts().has(pc)) return;
    this.starts.update((starts) => new Map([...starts].filter(([id]) => id !== pc)));
  }

  /**
   * The wait is over. A PC that is still online and was never seen off did not restart: a later shutdown is not this one.
   * The state is read again first, because the one held may be older than the request (an app left in the background).
   */
  private async expire(pc: string, start: Start): Promise<void> {
    const answered = await this.availability.refresh();
    if (this.starts().get(pc) !== start) return;
    const status = this.availability.status();
    const online =
      status !== null && this.onlineNow(pc, status, this.availability.inUse()) === true;
    if (answered && online && !this.away.has(pc)) this.forget(pc);
    else this.put(pc, { ...start, late: true });
  }

  /** Whether that PC is connected, selected or not; `undefined` when this reading does not say. */
  private onlineNow(pc: string, status: PcStatus, selected: string | null): boolean | undefined {
    return pc === selected ? status.online : status.pcs?.find(({ id }) => id === pc)?.online;
  }

  private put(pc: string, start: Start): void {
    this.starts.update((starts) => new Map(starts).set(pc, start));
  }
}

/** For the settings of the PC: what it asks for each time it turns on. */
export function startupText(protector: PcStartupProtector): string {
  switch (protector) {
    case 'pin':
      return $localize`:@@pc.bitlocker.pin:Este PC pede o PIN do BitLocker ao ligar. Digite o PIN no próprio PC. Depois, você controla por aqui.`;
    case 'password':
      return $localize`:@@pc.bitlocker.password:Este PC pede a senha do BitLocker ao ligar. Digite a senha no próprio PC. Depois, você controla por aqui.`;
    case 'usb':
      return $localize`:@@pc.bitlocker.usb:Este PC pede o pendrive do BitLocker ao ligar. Conecte o pendrive no próprio PC. Depois, você controla por aqui.`;
  }
}

/** For a PC that did not come back: a possibility, never a statement. */
export function waitingText(protector: PcStartupProtector): string {
  switch (protector) {
    case 'pin':
      return $localize`:@@pc.bitlocker.waiting-pin:O PC pode estar esperando o PIN do BitLocker. Digite o PIN no próprio PC.`;
    case 'password':
      return $localize`:@@pc.bitlocker.waiting-password:O PC pode estar esperando a senha do BitLocker. Digite a senha no próprio PC.`;
    case 'usb':
      return $localize`:@@pc.bitlocker.waiting-usb:O PC pode estar esperando o pendrive do BitLocker. Conecte o pendrive no próprio PC.`;
  }
}

/** For the question before a restart: somebody has to be there. */
export function restartText(protector: PcStartupProtector): string {
  switch (protector) {
    case 'pin':
      return $localize`:@@pc.bitlocker.restart-pin:Alguém precisa estar no PC para digitar o PIN do BitLocker.`;
    case 'password':
      return $localize`:@@pc.bitlocker.restart-password:Alguém precisa estar no PC para digitar a senha do BitLocker.`;
    case 'usb':
      return $localize`:@@pc.bitlocker.restart-usb:Alguém precisa estar no PC para conectar o pendrive do BitLocker.`;
  }
}
