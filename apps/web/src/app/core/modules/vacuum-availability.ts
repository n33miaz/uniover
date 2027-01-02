import { Injectable, effect, untracked } from '@angular/core';
import { canUseModule } from '../auth/guest-home';
import { readUniOverVacuum } from '../native/native-plugins';
import { DailyAnswer } from './daily-answer';

/** Whether the account has a robot that a PC may command. It asks by itself, and only where the app is not there to do it. */
@Injectable({ providedIn: 'root' })
export class VacuumAvailability extends DailyAnswer<{ readonly robots?: readonly unknown[] }> {
  protected readonly prefix = 'uniover.vacuum.v1.';
  protected readonly path = 'vacuum/robots';

  constructor() {
    super();
    effect(() => {
      const { session, win } = this;
      if (!session.accountId() || !session.isAuthenticated()) return;
      if (!canUseModule(session.role(), session.knownPermissions(), 'vacuum')) return;
      if (!win || readUniOverVacuum(win) === null) untracked(() => void this.ask());
    });
  }

  protected isOn(body: { readonly robots?: readonly unknown[] } | null): boolean {
    return (body?.robots?.length ?? 0) > 0;
  }
}
