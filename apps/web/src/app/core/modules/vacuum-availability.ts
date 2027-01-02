import { Injectable, computed, effect, linkedSignal, signal, untracked } from '@angular/core';
import { canUseModule } from '../auth/guest-home';
import { readUniOverVacuum } from '../native/native-plugins';
import { DailyAnswer } from './daily-answer';

/** Kept by this device, for any account: the robots are of the phone. */
const PHONE_KEY = 'uniover.vacuum-phone.v1';

/**
 * Whether there is a robot to command: one that this phone connected, or one of the account, its own or received. `available`
 * is only about the account. What was found out is kept, so the card neither blinks nor waits at the next start.
 */
@Injectable({ providedIn: 'root' })
export class VacuumAvailability extends DailyAnswer<{ readonly robots?: readonly unknown[] }> {
  protected readonly prefix = 'uniover.vacuum.v1.';
  protected readonly path = 'vacuum/robots';
  private readonly onPhone = signal(this.app() !== null && this.readPhone());
  /** The phone and the API were both asked about this account, whatever came of it. */
  private readonly asked = linkedSignal<string | null, boolean>({
    source: () => this.session.accountId(),
    computation: () => false,
  });

  readonly hasRobot = computed(() => this.onPhone() || this.available());

  /** This app connects robots and there is none yet. `false` while that is not known. */
  readonly canConnect = computed(() => this.asked() && !this.hasRobot() && this.app() !== null);

  constructor() {
    super();
    effect(() => {
      const { session } = this;
      const account = session.accountId();
      if (!account || !session.isAuthenticated()) return;
      if (!canUseModule(session.role(), session.knownPermissions(), 'vacuum')) return;
      untracked(() => void this.look(account));
    });
  }

  /** This phone has a robot or not, as the app has just said. */
  tellPhone(on: boolean): void {
    this.onPhone.set(on);
    try {
      if (on) this.win?.localStorage.setItem(PHONE_KEY, '1');
      else this.win?.localStorage.removeItem(PHONE_KEY);
    } catch {
      // No storage: the answer lasts until the page is reloaded.
    }
  }

  protected isOn(body: { readonly robots?: readonly unknown[] } | null): boolean {
    return (body?.robots?.length ?? 0) > 0;
  }

  private async look(account: string): Promise<void> {
    await Promise.all([this.askPhone(), this.ask()]);
    if (this.session.accountId() === account) this.asked.set(true);
  }

  private async askPhone(): Promise<void> {
    const app = this.app();
    if (!app) return;
    try {
      this.tellPhone((await app.list()).units.length > 0);
    } catch {
      // The app did not tell: what was known stays.
    }
  }

  private app() {
    return this.win && readUniOverVacuum(this.win);
  }

  private readPhone(): boolean {
    try {
      return this.win?.localStorage.getItem(PHONE_KEY) === '1';
    } catch {
      return false;
    }
  }
}
