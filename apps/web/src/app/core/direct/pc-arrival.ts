import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_CONFIG } from '../config/app-config';
import { SessionState } from '../session/session-state';
import { StreamService, type StreamEvent } from '../sse/stream.service';
import { PC_RTC_CAPABILITY, parse } from './direct-messages';

/** The live connection with the presence of the PCs. */
export const PRESENCE_PATH = `${APP_CONFIG.apiBase}/v1/devices/events`;
const AGENTS_PATH = `${APP_CONFIG.apiBase}/v1/devices/agents`;
/** Every PC, as the connection opens. */
export const PRESENCE_SNAPSHOT = 'agent.presence.snapshot';
/** The PC that changed. */
export const PRESENCE_CHANGE = 'agent.presence';

interface Presence {
  readonly slug: string;
  /** Since when it is connected and able to open a channel; `null` while it is not. */
  readonly readySince: string | null;
}

function presencesOf(data: string): readonly Presence[] {
  const agents = parse(data)?.['agents'];
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((item: unknown): Presence[] => {
    const agent = (item ?? {}) as Record<string, unknown>;
    const { agentId, connected, connectedSince, capabilities } = agent;
    if (typeof agentId !== 'string') return [];
    const ready =
      connected === true &&
      typeof connectedSince === 'string' &&
      Array.isArray(capabilities) &&
      capabilities.includes(PC_RTC_CAPABILITY);
    return [{ slug: agentId, readySince: ready ? connectedSince : null }];
  });
}

/**
 * Hears from the server that a PC came back. The server counts a PC that left as connected for a while, so the state says
 * nothing about a restart: what tells it is a new `connectedSince`. It only counts with the capabilities the PC declares right
 * after it connects, since without them the server refuses the offer.
 *
 * The server only opens this connection to an account that manages the house: for a guest nothing is heard, and the usual waits apply.
 */
@Injectable({ providedIn: 'root' })
export class PcArrival {
  private readonly injector = inject(Injector);
  private readonly session = inject(SessionState);
  /** The id of each PC by the name the live connection gives it. */
  private ids: ReadonlyMap<string, string> = new Map();

  /** Calls `back` once for each return of the PC in use, until the function it answers is called. */
  watch(inUse: () => string | null, back: () => void): () => void {
    if (this.session.role?.() !== 'owner') return () => undefined;
    const seen = new Map<string, string | null>();
    let watching = true;
    const hear = async (event: StreamEvent) => {
      for (const { slug, readySince } of presencesOf(event.data)) {
        const before = seen.get(slug);
        // The first snapshot is where it starts from; a PC that was not in it has just arrived.
        const first = before === undefined && event.type === PRESENCE_SNAPSHOT;
        seen.set(slug, readySince);
        if (first || readySince === null || readySince === before) continue;
        if ((await this.isInUse(slug, inUse)) && watching) back();
      }
    };
    // Asked for only now: most pages never wait for a PC.
    const heard = this.injector
      .get(StreamService)
      .open(PRESENCE_PATH, [PRESENCE_SNAPSHOT, PRESENCE_CHANGE])
      .subscribe((event) => void hear(event));
    return () => {
      watching = false;
      heard.unsubscribe();
    };
  }

  /** The presence names a PC by its slug and the state by its id: only the list of PCs has both. */
  private async isInUse(slug: string, inUse: () => string | null): Promise<boolean> {
    if (inUse() === null) return true;
    if (!this.ids.has(slug)) {
      try {
        const list = await firstValueFrom(
          this.injector.get(HttpClient).get<readonly { id: string; slug: string }[]>(AGENTS_PATH),
        );
        this.ids = new Map(list.map((agent) => [agent.slug, agent.id]));
      } catch {
        return false;
      }
    }
    return this.ids.get(slug) === inUse();
  }
}
