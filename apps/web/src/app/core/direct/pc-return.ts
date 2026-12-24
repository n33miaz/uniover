import { Injectable } from '@angular/core';
import { QUIET_DROP_MS } from '../status/quiet-drop';

type Body = Readonly<Record<string, unknown>>;

interface Seen {
  /** The last answer with the PC connected. */
  readonly body: Body;
  /** When a later answer first said something else; `null` while it is connected. */
  since: number | null;
}

function bodyOf(value: unknown): Body | null {
  return value !== null && typeof value === 'object' ? (value as Body) : null;
}

function declares(body: Body): boolean {
  return Array.isArray(body['capabilities']) && body['capabilities'].length > 0;
}

/** The account's list has other PCs and not the one it named: it switched that one off, or picked it on another server. */
function leftOut(key: string, now: Body): boolean {
  return !key.endsWith(':') && Array.isArray(now['pcs']) && now['pcs'].length > 0;
}

/** With no PC named the API answers with the first one connected, while the one in use may still be on its way. */
function anotherPc(now: Body, before: Body): boolean {
  if (before['agentId'] === undefined || now['agentId'] === undefined) return false;
  if (now['agentId'] === before['agentId']) return false;
  const pcs = Array.isArray(now['pcs']) ? now['pcs'].map(bodyOf) : [];
  return !pcs.some((pc) => pc?.['agentId'] === before['agentId'] && pc?.['online'] === true);
}

/**
 * A server that has just started does not know the PCs of the previous one until each of them reaches it: for a moment it
 * answers that there is no PC, or that it is connected with nothing declared. None of that says the PC is gone. So a PC
 * seen connected stays as it was for {@link QUIET_DROP_MS} after the first such answer, and the pages, the screen and the
 * direct channel go on; if it does not come back in that time, the answer stands.
 *
 * "There is a PC and it is off" comes only from a server that knew it, and is taken at once.
 */
@Injectable({ providedIn: 'root' })
export class PcReturn {
  private readonly seen = new Map<string, Seen>();

  /** An answer is being held now: it is worth asking again soon. */
  get waiting(): boolean {
    return [...this.seen.values()].some(({ since }) => since !== null && this.inTime(since));
  }

  /** The state to use for this answer: itself, or the previous one while the PC may be on its way back. */
  settle(key: string, value: unknown): unknown {
    const body = bodyOf(value);
    if (body === null || typeof body['online'] !== 'boolean') return value;
    const entry = this.seen.get(key);
    if (entry !== undefined && this.unknownYet(body, entry.body)) {
      entry.since ??= Date.now();
      if (this.inTime(entry.since)) return leftOut(key, body) ? value : entry.body;
    }
    if (body['online']) this.seen.set(key, { body, since: null });
    else this.seen.delete(key);
    return value;
  }

  /** A definite answer about the PC arrived by another way (a removed PC, a revoked access): nothing is held any more. */
  giveUp(): void {
    this.seen.clear();
  }

  private unknownYet(now: Body, before: Body): boolean {
    if (now['online'] !== true) return now['available'] !== true;
    return (declares(before) && !declares(now)) || anotherPc(now, before);
  }

  private inTime(since: number): boolean {
    return Date.now() - since < QUIET_DROP_MS;
  }
}
