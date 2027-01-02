import { HttpErrorResponse } from '@angular/common/http';

/** The code the app rejected with; anything else is a plain failure. */
export function phoneErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'failed';
}

/** The answers that prove nothing left the phone: only after these may another way carry the command. */
const NOTHING_SENT: ReadonlySet<string> = new Set([
  'origin',
  'unreachable',
  'no_address',
  'no_network',
  'not_paired',
  'permission',
  'unsupported',
  'unknown_tv',
  'adb_unauthorized',
  'adb_unreachable',
]);

export function nothingSent(code: string): boolean {
  return NOTHING_SENT.has(code);
}

/** What the app rejects a wake with when it never started it. For a command the same codes may mean something else. */
export function wakeNeverStarted(code: string): boolean {
  return code === 'busy' || code === 'expired';
}

const refused = (agentError: string) =>
  new HttpErrorResponse({ status: 502, error: { agentError } });

/** The failure of a command in the shape of the API answers, which the screens already explain. */
export function phoneCommandFailure(code: string): HttpErrorResponse {
  switch (code) {
    case 'uncertain':
      return new HttpErrorResponse({ status: 504 });
    case 'busy':
    case 'rate_limited':
      return new HttpErrorResponse({ status: 429 });
    case 'expired':
    case 'hidden':
      return refused('expired');
    case 'text_changed':
      return refused('text_field_closed');
    case 'unsupported':
    case 'invalid':
      return refused('unsupported');
    case 'failed':
    case 'adb_unauthorized':
    case 'adb_unreachable':
      return refused(code);
    default:
      return refused(nothingSent(code) ? 'TV_UNREACHABLE' : 'failed');
  }
}

const ANOTHER_TV = 'another_tv';

/** The app found out, before any question, that the TV is not the one whose pairing is renewed. */
export function isAnotherTv(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.error?.agentError === ANOTHER_TV;
}

/** The same for a search or a pairing, with the codes the pairing screens read (`pairFailureOf`). */
export function phonePairFailure(code: string): HttpErrorResponse {
  switch (code) {
    case 'busy':
    case 'rate_limited':
      return new HttpErrorResponse({ status: 429 });
    case 'wrong_code':
      return refused('invalid_code');
    case 'pair_closed':
    case 'cancelled':
    case 'not_found':
      return refused('pair_closed');
    case 'unreachable':
    case 'no_network':
    case 'permission':
      return refused('tv_unreachable');
    case ANOTHER_TV:
    case 'tv_off':
      return refused(code);
    default:
      return refused('failed');
  }
}
