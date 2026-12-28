import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { APP_CONFIG } from '../../core/config/app-config';
import { PcHttp, pcUrl } from '../../core/direct/pc-http';
import { uuidV7 } from '../../core/offline-queue/uuid-v7';
import { SessionState } from '../../core/session/session-state';

type Schemas = components['schemas'];

/** What the owner of a PC gives besides the control. */
const OPTIONS = ['screen', 'power'] as const;
export type PcOption = (typeof OPTIONS)[number];
const optionsOf = (scopes: readonly string[]) =>
  OPTIONS.filter((option) => scopes.includes(option));

/**
 * Something that a person uses by the routes from before the family. `joined` is the list of that person, which this account
 * entered by an old link: its `id` is the operation of leaving, the same in every attempt.
 */
export interface OldUse {
  readonly kind: 'tv' | 'pc' | 'list' | 'joined';
  readonly id: string;
  readonly name: string;
  /** What a PC share allows besides the control. */
  readonly options?: readonly PcOption[];
}

/** An invite of the list, or a link of a PC, that nobody used yet. */
export interface OldLink {
  readonly id: string;
  /** Null for the invite of the list. */
  readonly pcId: string | null;
  readonly name: string;
  readonly expiresAt: string;
}

/** One row: a person, by the account, or the list that this account entered, by `JOINED`. */
export interface OldPerson {
  readonly id: string;
  readonly name: string;
  readonly uses: readonly OldUse[];
}

type Found = readonly { readonly userId: string; readonly name: string; readonly use: OldUse }[];

const API = `${APP_CONFIG.apiBase}/v1`;
export const JOINED = 'joined';
const LIST_NAME = $localize`:@@family.all.shopping:Lista de compras`;
const LIST: OldUse = { kind: 'list', id: 'list', name: LIST_NAME };

const tvMembers = (id: string) => `${API}/tv/tvs/${encodeURIComponent(id)}/members`;
const pcMembers = (id: string) => pcUrl(`pcs/${encodeURIComponent(id)}/members`);
const pcLinks = (id: string) => pcUrl(`pcs/${encodeURIComponent(id)}/share-links`);
const INVITES = `${API}/shopping/group/invites`;
const nobody = (): Found => [];

/** Who uses a TV, a PC or the list of this account without being in the family: only the old routes know, and take away. */
@Injectable({ providedIn: 'root' })
export class FamilyBeforeApi {
  private readonly http = inject(HttpClient);
  private readonly pcHttp = inject(PcHttp);
  private readonly me = inject(SessionState).accountId;

  /**
   * One entry for each person, and then the one of the list that this account entered. An old route that refuses, fails or is
   * gone says nobody of that kind.
   */
  async people(): Promise<OldPerson[]> {
    const [joined, ...found] = await Promise.all([
      this.joined().catch(() => []),
      this.tvs().catch(nobody),
      this.pcs().catch(nobody),
      this.list().catch(nobody),
    ]);
    const people = new Map<string, OldPerson>();
    for (const { userId, name, use } of found.flat()) {
      if (userId === this.me()) continue;
      const known = people.get(userId);
      people.set(userId, {
        id: userId,
        name: known?.name || name,
        uses: [...(known?.uses ?? []), use],
      });
    }
    return [...people.values(), ...joined];
  }

  /** What still waits for somebody; what cannot be read is left out. */
  async links(): Promise<OldLink[]> {
    const invites = async () =>
      (await this.get<Schemas['GroupInviteResponse'][]>(INVITES)).map(({ id, expiresAt }) => ({
        id,
        pcId: null,
        name: LIST_NAME,
        expiresAt,
      }));
    const pcs = async () =>
      this.each(await this.ownPcs(), async ({ agentId: pcId, name }) =>
        (await this.get<Schemas['PcShareLinkList']>(pcLinks(pcId))).items.map(
          ({ id, expiresAt }) => ({
            id,
            pcId,
            name,
            expiresAt,
          }),
        ),
      );
    const found = await Promise.all([invites().catch(() => []), pcs().catch(() => [])]);
    return found.flat();
  }

  /** Not being there any more is the same result. */
  async cancel({ id, pcId }: OldLink): Promise<void> {
    await this.unlessGone(async () => {
      const link = encodeURIComponent(id);
      await firstValueFrom(
        pcId
          ? this.http.delete(`${pcLinks(pcId)}/${link}`)
          : this.http.post(`${INVITES}/${link}/revoke`, {}),
      );
    });
  }

  /** Takes one option away from a PC share. What it allows is read again: sending an old one would give it back. */
  async withdraw(userId: string, pcId: string, option: PcOption): Promise<void> {
    await this.unlessGone(async () => {
      const { items } = await this.get<Schemas['PcMemberList']>(pcMembers(pcId));
      const options = optionsOf(items.find((other) => other.userId === userId)?.scopes ?? []);
      if (!options.includes(option)) return;
      const scopes = ['control', ...options.filter((other) => other !== option)];
      const person = encodeURIComponent(userId);
      await firstValueFrom(this.http.put(`${pcMembers(pcId)}/${person}`, { scopes }));
    });
  }

  /** Not being there any more is the same result. */
  async remove(userId: string, use: OldUse): Promise<void> {
    await this.unlessGone(() => this.take(userId, use));
  }

  private async unlessGone(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (problemOf(error)?.status !== 404) throw error;
    }
  }

  private async take(userId: string, { kind, id }: OldUse): Promise<void> {
    const person = encodeURIComponent(userId);
    if (kind === 'pc') {
      await firstValueFrom(this.http.delete(`${pcMembers(id)}/${person}`));
    } else if (kind === 'list') {
      const body: Schemas['MemberRequest'] = { operationId: uuidV7(), deleted: true };
      await firstValueFrom(this.http.put(`${API}/shopping/group/members/${person}`, body));
    } else if (kind === 'joined') {
      const body: Schemas['MemberRequest'] = { operationId: id, deleted: false };
      await firstValueFrom(this.http.post(`${API}/shopping/group/leave`, body));
    } else {
      // The route takes the whole list: the one of now, or who entered meanwhile would go out too.
      const { userIds } = await this.get<Schemas['TvMembersResponse']>(tvMembers(id));
      if (!userIds.includes(userId)) return;
      const body: Schemas['UpdateTvMembersRequest'] = {
        userIds: userIds.filter((other) => other !== userId),
      };
      await firstValueFrom(this.http.put(tvMembers(id), body));
    }
  }

  private async tvs(): Promise<Found> {
    const { items } = await this.get<Schemas['TvListResponse']>(`${API}/tv/tvs`);
    return this.each(
      items.filter(({ isOwner }) => isOwner),
      async ({ id, name }) => {
        const { userIds, members } = await this.get<Schemas['TvMembersResponse']>(tvMembers(id));
        return userIds.map((userId) => ({
          userId,
          name: members.find((member) => member.userId === userId)?.displayName ?? '',
          use: { kind: 'tv', id, name },
        }));
      },
    );
  }

  private async ownPcs() {
    // Names no PC: the list is of the account, whatever PC is chosen.
    const status = await firstValueFrom(
      this.pcHttp.get<Schemas['PcStatusResponse'] | null>('status', { pc: null }),
    );
    return (status?.pcs ?? []).filter(({ shared }) => !shared);
  }

  private async pcs(): Promise<Found> {
    return this.each(await this.ownPcs(), async ({ agentId: id, name }) => {
      const { items } = await this.get<Schemas['PcMemberList']>(pcMembers(id));
      return items.map(({ userId, displayName, scopes }) => ({
        userId,
        name: displayName,
        use: { kind: 'pc', id, name, options: optionsOf(scopes) },
      }));
    });
  }

  private async list(): Promise<Found> {
    const people = await this.get<Schemas['PersonResponse'][]>(
      `${API}/shopping/group/people?own=true`,
    );
    if (!people.some(({ userId, isOwner }) => isOwner && userId === this.me())) return [];
    return people
      .filter(({ isMember }) => isMember)
      .map(({ userId, name }) => ({ userId, name, use: LIST }));
  }

  /** Who received the open list by the family is not among its members, and leaves it in the family. */
  private async joined(): Promise<OldPerson[]> {
    const members = await this.get<Schemas['MemberResponse'][]>(`${API}/shopping/group/members`);
    const mine = members.find(({ userId }) => userId === this.me());
    if (!mine || mine.deleted || mine.isOwner) return [];
    const people = await this.get<Schemas['PersonResponse'][]>(`${API}/shopping/group/people`);
    const holder = people.find(({ isOwner }) => isOwner);
    if (!holder) return [];
    const use: OldUse = { kind: 'joined', id: uuidV7(), name: LIST_NAME };
    return [{ id: JOINED, name: holder.name, uses: [use] }];
  }

  /** The people of each thing; one that cannot be read does not hide the others. */
  private async each<T, R>(
    things: readonly T[],
    read: (thing: T) => Promise<readonly R[]>,
  ): Promise<R[]> {
    return (await Promise.all(things.map((thing) => read(thing).catch((): R[] => [])))).flat();
  }

  private get<T>(url: string): Promise<T> {
    return firstValueFrom(this.http.get<T>(url));
  }
}
