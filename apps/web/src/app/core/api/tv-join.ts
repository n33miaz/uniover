import { HttpErrorResponse } from '@angular/common/http';
import { problemOf } from '../auth/api-problem';

/** Sent when a TV is registered or listed: this app follows a TV record that was joined to another one. */
export const FOLLOWS_JOINED = { followsJoined: 'true' } as const;

/** `type` (suffix) of the 404 for a record that is now another TV, whose id comes in `tvId`. */
export const TV_JOINED_PROBLEM = 'tv-joined';

/** The TV that the record of a refused request became; `null` for any other failure. */
export function joinedInto(error: unknown): string | null {
  if (!(error instanceof HttpErrorResponse) || problemOf(error)?.kind !== TV_JOINED_PROBLEM) {
    return null;
  }
  const { tvId } = (error.error ?? {}) as { tvId?: unknown };
  return typeof tvId === 'string' ? tvId : null;
}
