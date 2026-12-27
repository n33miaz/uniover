import { AddFoundTv, AddPc, AddTvKind, PHONE_PC, TvAddApi } from './tv-add-api';
import { withDeadline } from './tv-add-flow-switch';
import { PhoneTvs, phoneTvId } from './transport/phone-tvs';
import type { TvStore } from './tv-store';

/** Tells which TVs of a search are already connected by the chosen way, in the "Conectar nova TV" flow. */
export class TvAddConnected {
  /**
   * `limits` is read when each request is made, so the flow may pass itself. `pending` tells whether the TV was created or
   * switched to in this flow.
   */
  constructor(
    private readonly api: Pick<TvAddApi, 'permissionNeeded' | 'notPaired'>,
    private readonly store: Pick<TvStore, 'tvs' | 'refreshTvs'>,
    private readonly phones: Pick<PhoneTvs, 'find' | 'linkedTo'>,
    private readonly limits: { readonly waitMs: number },
    private readonly pending: (slug: string, tvId: string) => boolean,
  ) {}

  /** This phone already paired the TV, which did not forget it. */
  onPhone(id: string): boolean {
    const own = this.phones.find(this.phones.linkedTo(id) ?? phoneTvId(id));
    return own !== null && !own.status.needsPairing;
  }

  /** The TVs still to connect, in the order of the search. */
  async without(pc: AddPc, items: readonly AddFoundTv[]): Promise<AddFoundTv[]> {
    // The setup guide opens this flow before anyone reads the TVs of the account.
    if (this.store.tvs() === null && !pc.tvId && items.some((tv) => tv.controlled)) {
      await this.within(this.store.refreshTvs()).catch(() => undefined);
    }
    const connected = await Promise.all(items.map((tv) => this.isConnected(pc, tv)));
    return items.filter((_, at) => !connected[at]);
  }

  /** The TV of the account this PC controls. A shared PC has none to give: its TV is always created. */
  tvOf(pc: AddPc): string | undefined {
    if (pc.shared) return undefined;
    return pc.tvId ?? this.store.tvs()?.find((item) => item.agentSlug === pc.slug)?.id;
  }

  /** The TV needs the person again; `null` when the API does not list it. A Roku has nothing to forget. */
  async forgot(id: string, kind: AddTvKind): Promise<boolean | null> {
    if (kind === 'roku') return false;
    return this.within(kind === 'samsung' ? this.api.permissionNeeded(id) : this.api.notPaired(id));
  }

  /**
   * The account has this TV by the chosen way and it asks nothing of the person. Only a proof counts, never the name: a TV
   * nobody can tell, or whose pairing could not be read, is not connected.
   */
  private async isConnected(pc: AddPc, tv: AddFoundTv): Promise<boolean> {
    if (pc.slug === PHONE_PC) return this.onPhone(tv.id);
    const id = this.tvOf(pc);
    // One created or switched to in this flow still waits for the accept, whatever the API says.
    if (!tv.controlled || !id || this.pending(pc.slug, tv.id)) return false;
    return (await this.forgot(id, tv.kind).catch(() => null)) === false;
  }

  private within<T>(request: Promise<T>): Promise<T> {
    return withDeadline(request, this.limits.waitMs);
  }
}
