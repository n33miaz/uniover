import { type AdbSheetPhase, PHONE_PHASES } from './tv-adb-permission-rules';
import type { TvFailure } from './tv-errors';
import { phoneErrorCode } from './transport/phone-errors';

/** The phase the sheet shows when a request through the server fails. */
export function failurePhase(failure: TvFailure): AdbSheetPhase {
  switch (failure.kind) {
    case 'adb-device-changed':
      return 'notfound';
    case 'agent-outdated':
      return 'outdated';
    case 'network':
    case 'agent-offline':
    case 'agent-reconnecting':
    case 'timeout':
      return 'noanswer';
    default:
      return failure.help === 'tv-off' ? 'unreachable' : 'failed';
  }
}

/** The phase the sheet shows when the phone's own request fails. */
export function phoneFailurePhase(error: unknown): AdbSheetPhase {
  return PHONE_PHASES.get(phoneErrorCode(error)) ?? 'failed';
}
