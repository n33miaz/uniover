import type { BrowserContext, Route } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import { type PcMock, type PcStatusBody, READY } from './pc-mock';

export interface SharedMember {
  scopes: string[];
  /** The first instant without the access; `null`: it has no end. */
  until: string | null;
}

export interface SharedLink {
  readonly pcId: string;
  readonly secret: string;
  readonly scopes: string[];
}

/** A step as the trail keeps it: who acted and, when there is one, the person it was about. */
export interface SharedStep {
  readonly pcId: string;
  readonly action: string;
  readonly userId: string;
  readonly memberId: string | null;
}

export interface SharedPc {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
}

/** What the server knows about the sharing of computers: one object for every account of a test. */
export class PcShareHub {
  readonly pcs: SharedPc[] = [];
  readonly links: SharedLink[] = [];
  /** By computer, then by account. */
  readonly members = new Map<string, Map<string, SharedMember>>();
  readonly names: Record<string, string> = {};
  /** The oldest first. */
  readonly steps: SharedStep[] = [];
  /** `false`: a server from before the sharing, where its routes do not exist. */
  exists = true;

  addLink(pcId: string, secret: string, scopes: string[]): void {
    this.links.push({ pcId, secret, scopes });
  }

  note(pcId: string, action: string, userId: string, memberId: string | null = null): void {
    this.steps.push({ pcId, action, userId, memberId });
  }

  addMember(pcId: string, userId: string, scopes: string[], until: string | null = null): void {
    const members = this.members.get(pcId) ?? new Map<string, SharedMember>();
    members.set(userId, { scopes, until });
    this.members.set(pcId, members);
  }

  /** The computers an account can use, its own first. */
  of(userId: string): (SharedPc & SharedMember & { shared: boolean })[] {
    const all = this.pcs.flatMap((pc) => {
      if (pc.ownerId === userId) {
        return [{ ...pc, shared: false, scopes: ['control', 'screen', 'power'], until: null }];
      }
      const member = this.members.get(pc.id)?.get(userId);
      return member ? [{ ...pc, shared: true, ...member }] : [];
    });
    return all.sort((a, b) => Number(a.shared) - Number(b.shared));
  }
}

function problem(route: Route, status: number, kind: string, extra: object = {}) {
  return route.fulfill({
    status,
    headers: { 'content-type': 'application/problem+json' },
    json: { type: `https://uniover.app/problems/${kind}`, title: kind, status, ...extra },
  });
}

/** The state of a computer as the API gives it to an account: `null` when it does not have that computer. */
function statusFor(
  hub: PcShareHub,
  userId: string,
  id: string | null,
  capabilities: string[],
): PcStatusBody | null {
  const pcs = hub.of(userId);
  const target = id === null ? pcs.at(0) : pcs.find((pc) => pc.id === id);
  if (!target) return id === null ? { ...READY, available: false, online: false, apps: [] } : null;
  return {
    ...READY,
    capabilities,
    agentId: target.id,
    name: target.name,
    pcs: pcs.map((pc) => ({
      agentId: pc.id,
      name: pc.name,
      online: true,
      current: pc.id === target.id,
      shared: pc.shared,
      ...(pc.shared ? { ownerName: hub.names[pc.ownerId] } : {}),
      scopes: pc.scopes,
      until: pc.until,
    })),
  };
}

/**
 * The sharing of computers as in the contract, on top of the fakes of the PC control of this account: links that work once,
 * the history of each computer, and the computers of the account in the state of the PC. Call it after `mockPcApi`.
 */
export async function mockPcShareApi(
  context: BrowserContext,
  identity: IdentityMock,
  pc: PcMock,
  hub: PcShareHub,
  userId: string,
  capabilities: string[],
): Promise<void> {
  const answer = (id: string | null) => statusFor(hub, userId, id, capabilities);
  pc.statusOf = answer;
  Object.defineProperty(pc, 'status', { get: () => answer(null) });

  const handle = async (route: Route) => {
    const request = route.request();
    const headers = request.headers();
    const path = new URL(request.url()).pathname.replace('/api/v1/pc', '');
    const call = `${request.method()} ${path}`;
    const bearer = headers['authorization']?.replace(/^Bearer /, '');
    if (!bearer || !identity.issuedTokens.includes(bearer)) {
      return problem(route, 401, 'unauthenticated');
    }
    const guest = identity.guests.at(-1);
    if (!guest?.permissions?.includes('module:pc')) return problem(route, 403, 'forbidden');
    if (!hub.exists) return problem(route, 404, 'not-found');
    const body = request.postDataJSON() as { secret?: string } | null;

    if (call === 'POST /share-links/accept') {
      const link = hub.links.find((item) => item.secret === body?.secret);
      const shared = hub.pcs.find((item) => item.id === link?.pcId);
      if (!link || !shared) return problem(route, 410, 'pc-share-link-invalid');
      hub.links.splice(hub.links.indexOf(link), 1);
      hub.addMember(shared.id, userId, link.scopes);
      hub.note(shared.id, 'pc_share_accepted', userId);
      return route.fulfill({
        json: { pcId: shared.id, name: shared.name, scopes: link.scopes },
      });
    }

    const [, id, what] = /^\/pcs\/([^/]+)\/(share-links|membership|history)$/.exec(path) ?? [];
    const target = hub.pcs.find((entry) => entry.id === id);
    if (what === 'membership' && request.method() === 'DELETE') {
      const left = target && hub.members.get(target.id)?.delete(userId);
      return left ? route.fulfill({ status: 204 }) : problem(route, 404, 'not-found');
    }
    if (!target || target.ownerId !== userId) return problem(route, 404, 'not-found');
    switch (`${request.method()} ${what}`) {
      case 'GET share-links':
        return route.fulfill({ json: { items: [] } });
      case 'GET history':
        return route.fulfill({
          json: {
            items: hub.steps
              .filter((step) => step.pcId === id)
              .reverse()
              .map(({ action, userId: actor, memberId }) => ({
                at: '2026-12-25T12:00:00Z',
                action,
                outcome: 'success',
                userId: actor,
                displayName: hub.names[actor],
                memberId,
                memberName: memberId && hub.names[memberId],
              })),
          },
        });
      default:
        return problem(route, 405, 'method-not-allowed');
    }
  };
  await context.route('**/api/v1/pc/pcs/**', handle);
  await context.route('**/api/v1/pc/share-links/**', handle);
}
