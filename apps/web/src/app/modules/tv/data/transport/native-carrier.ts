import { Injectable, inject } from '@angular/core';
import { parsePowerOffOutcome, type TvPowerOffOutcome } from '../tv-types';
import { nothingSent, phoneCommandFailure, phoneErrorCode } from './phone-errors';
import { type PhoneTv, PhoneTvs, isPhoneTv } from './phone-tvs';
import { type TvCarrier, type TvCommand, type TvCommandKind, TvNotSent } from './tv-carrier';
import { androidAppLink, storeLink } from './tv-app-links';

const FEATURES: Readonly<Record<TvCommandKind, string>> = {
  key: 'key',
  text: 'text',
  launch: 'launch',
  settings: 'settings',
  'power-off': 'powerOff',
};

/** The refusals of an app id that prove that the TV opened nothing. */
const OPEN_BY_LINK: ReadonlySet<string> = new Set([
  'adb_unauthorized',
  'adb_unreachable',
  'invalid',
]);

/** The app talks to the TV on the same network. */
@Injectable({ providedIn: 'root' })
export class NativeCarrier implements TvCarrier {
  private readonly phones = inject(PhoneTvs);

  /** A TV of the account goes by the phone only while the phone reaches it; one only of the phone has no other way. */
  carries(kind: TvCommandKind, tvId: string | null): boolean {
    const tv = this.phones.find(tvId);
    return (
      tv !== null &&
      tv.features.includes(FEATURES[kind]) &&
      (tv.status.reachable || isPhoneTv(tv.tvId))
    );
  }

  /** The phone is the one that controls this TV and has this command, even when it does not reach the TV now. */
  owns(kind: TvCommandKind, tvId: string | null): boolean {
    return (
      this.phones.controls(tvId) && !!this.phones.find(tvId)?.features.includes(FEATURES[kind])
    );
  }

  async send(command: TvCommand, tvId: string | null): Promise<TvPowerOffOutcome | null> {
    const tv = this.phones.find(tvId);
    if (!tv) throw new TvNotSent(phoneCommandFailure('unknown_tv'));
    try {
      return await this.deliver(command, tv);
    } catch (error) {
      const code = phoneErrorCode(error);
      const failure = phoneCommandFailure(code);
      throw nothingSent(code) ? new TvNotSent(failure) : failure;
    }
  }

  private async deliver(command: TvCommand, tv: PhoneTv): Promise<TvPowerOffOutcome | null> {
    const plugin = this.phones.plugin()!;
    const id = tv.nativeId;
    switch (command.kind) {
      case 'key':
        await plugin.key({ id, key: command.key });
        return null;
      case 'text':
        await plugin.text({ id, text: command.text });
        return null;
      case 'launch': {
        const app = command.package ?? command.id;
        const link = tv.kind === 'android' ? androidAppLink(app) : storeLink(app);
        try {
          await plugin.launch(tv.features.includes('apps') ? { id, app } : { id, link });
        } catch (error) {
          // The debugging port did not open it: by link, as in a TV that did not accept this phone.
          if (tv.status.adb !== 'granted' || !OPEN_BY_LINK.has(phoneErrorCode(error))) throw error;
          await plugin.launch({ id, link });
        }
        return null;
      }
      case 'settings':
        await plugin.openSettings({ id, screen: command.screen });
        return null;
      case 'power-off':
        return parsePowerOffOutcome(await plugin.powerOff({ id }));
    }
  }
}
