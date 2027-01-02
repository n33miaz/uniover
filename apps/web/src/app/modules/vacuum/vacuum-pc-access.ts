import { DOCUMENT, Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { givesVacuumKey, readUniOverVacuum } from '../../core/native/native-plugins';
import { SessionState } from '../../core/session/session-state';
import { VacuumApi, type VacuumOffer, type VacuumRobot } from './vacuum-api';
import { vacuumErrorCode } from './vacuum-errors';
import type { VacuumUnit } from './vacuum-types';

/** How long the PC keeps a delivery, and its code on the screen. */
const DELIVERY_MS = 5 * 60_000;
/** A PC that is on erases a key in an instant: it is read again a few times. */
const ERASING_MS = 3000;
const ERASING_READS = 5;
const NAME_MAX = 60;

export interface VacuumPc {
  readonly slug: string;
  readonly name: string;
  readonly connected: boolean;
  /** What it has of the robot; a delivery that did not end is `none`. */
  readonly state: 'none' | 'ready' | 'key_changed' | 'removing';
  readonly since: string | null;
}

export interface VacuumPcList {
  readonly pcs: readonly VacuumPc[];
  /** `update`: this version of the app cannot give the key. `phone`: only the phone that connected the robot can. */
  readonly give: 'here' | 'update' | 'phone';
  /** The account does not have the PC control. */
  readonly forbidden: boolean;
}

/** What is under way with one PC. */
export interface VacuumPcTask {
  readonly slug: string;
  readonly step: 'asking' | 'typing' | 'sending' | 'taking';
}

/** `slug`: the PC it is about; `null` when the lists did not come. */
export interface VacuumPcFailure {
  readonly slug: string | null;
  readonly code: string;
}

type Unit = Pick<VacuumUnit, 'id' | 'name'>;
interface Phone {
  readonly give: VacuumPcList['give'];
  readonly hash: string | null;
}

const STATES = ['ready', 'key_changed', 'removing'] as const;
/** After these the PC goes on with the same delivery. */
const STILL_OPEN = ['cancelled', 'hidden', 'agent_stalled', 'left'];

const rejection = (code: string) => Object.assign(new Error(code), { code });

/** One opening of the sheet. */
class Visit {
  readonly list = signal<VacuumPcList | null>(null);
  readonly failure = signal<VacuumPcFailure | null>(null);
  hash: string | null = null;
  robotId: string | null = null;
  reads = 0;
  erasing = 0;

  constructor(
    readonly account: string,
    readonly unit: Unit,
  ) {}
}

/**
 * The PCs of the account and the key of one robot in each: gives it, one delivery at a time, and takes it away. What a sheet
 * that closed left under way starts nothing else. The sealed text is only in the variable of the delivery that sends it.
 */
@Injectable({ providedIn: 'root' })
export class VacuumPcAccess {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly api = inject(VacuumApi);
  private readonly session = inject(SessionState);

  /** Another account starts with nothing on the screen. */
  private readonly visit = linkedSignal<string | null, Visit | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  /** `null` until both lists come. */
  readonly list = computed(() => this.visit()?.list() ?? null);
  readonly failure = computed(() => this.visit()?.failure() ?? null);
  readonly task = signal<VacuumPcTask | null>(null);
  /** The deliveries that a PC may still have open, without anything secret. */
  private readonly offers = new Map<string, VacuumOffer & { readonly until: number }>();

  async open(unit: Unit): Promise<void> {
    const account = this.session.accountId();
    if (!account) return;
    this.visit.set(new Visit(account, unit));
    await this.read();
  }

  leave(): void {
    this.visit.set(null);
  }

  /** Reads the lists; only the last reading counts. */
  async read(): Promise<void> {
    const visit = this.visit();
    if (!visit) return;
    const run = ++visit.reads;
    if (!visit.list()) visit.failure.set(null);
    try {
      const [robots, own, phone] = await Promise.all([
        this.api.robots(),
        this.api.pcs().catch((error: unknown) => {
          if (vacuumErrorCode(error) === 'forbidden') return null;
          throw error;
        }),
        this.phone(visit),
      ]);
      if (run !== visit.reads) return;
      const robot = robots.find(({ id, hash }) =>
        phone.hash ? hash === phone.hash : id === visit.unit.id,
      );
      visit.hash = phone.hash;
      visit.robotId = robot?.id ?? null;
      const pcs = withKeys(own ?? [], robot);
      visit.list.set({ pcs, give: phone.give, forbidden: !own });
      const erasing = pcs.some(({ state, connected }) => state === 'removing' && connected);
      if (erasing && visit.erasing++ < ERASING_READS)
        setTimeout(() => this.visit() === visit && !this.task() && void this.read(), ERASING_MS);
    } catch (error) {
      if (run !== visit.reads) return;
      visit.list.set(null);
      visit.failure.set({ slug: null, code: vacuumErrorCode(error) });
    }
  }

  /** What this phone knows of the robot, and whether it can give its key. */
  private async phone({ account, unit }: Visit): Promise<Phone> {
    const plugin = this.win && readUniOverVacuum(this.win);
    if (!plugin || !(await plugin.list()).units.some(({ id }) => id === unit.id))
      return { give: 'phone', hash: null };
    const { version } = await plugin.info();
    const hash = (await plugin.accountHash?.({ id: unit.id, account }))?.hash ?? null;
    return { give: givesVacuumKey(plugin, version) ? 'here' : 'update', hash };
  }

  /** From the tap to the key in the PC. */
  async give(slug: string): Promise<void> {
    const before = this.list()?.pcs.find((pc) => pc.slug === slug);
    if (this.list()?.give !== 'here') return;
    await this.run(slug, 'asking', async (visit) => {
      try {
        await this.deliver(visit, slug);
      } catch (error) {
        await this.read();
        // The answer was lost, and the list has a key that was not there before.
        const now = visit.list()?.pcs.find((pc) => pc.slug === slug);
        const kept = now?.state === 'ready' && now.since !== before?.since;
        if (!kept || vacuumErrorCode(error) !== 'uncertain') throw error;
        return;
      }
      await this.read();
    });
  }

  async take(slug: string): Promise<void> {
    await this.run(slug, 'taking', async (visit) => {
      if (!visit.robotId) return;
      this.offers.delete(keyOf(visit, slug));
      visit.erasing = 0;
      await this.api.takeKey(visit.robotId, slug).catch((error: unknown) => {
        // The PC no longer has it, as the list will say.
        if (vacuumErrorCode(error) !== 'unknown_robot') throw error;
      });
      await this.read();
    });
  }

  /** One thing at a time, with any PC. */
  private async run(
    slug: string,
    step: VacuumPcTask['step'],
    work: (visit: Visit) => Promise<void>,
  ): Promise<void> {
    const visit = this.visit();
    if (!visit || this.task()) return;
    visit.failure.set(null);
    this.task.set({ slug, step });
    try {
      await work(visit);
    } catch (error) {
      // Lists that did not come already say why.
      if (visit.list()) visit.failure.set({ slug, code: vacuumErrorCode(error) });
    } finally {
      this.task.set(null);
    }
  }

  private async deliver(visit: Visit, slug: string): Promise<void> {
    const plugin = readUniOverVacuum(this.win!)!;
    const { account, unit, hash } = visit;
    const robot = await this.api.add(unit.name.slice(0, NAME_MAX).trim(), hash!);
    const key = keyOf(visit, slug);
    const { until, transferId, publicKey } = await this.begin(robot.id, slug, key);
    try {
      this.still(visit);
      this.task.set({ slug, step: 'typing' });
      const { sealed } = await plugin.giveKey!({
        id: unit.id,
        robotId: robot.id,
        agentId: slug,
        transferId,
        publicKey,
      });
      this.still(visit);
      this.task.set({ slug, step: 'sending' });
      await this.api.putKey(robot.id, slug, transferId, sealed);
      this.offers.delete(key);
    } catch (error) {
      const code = vacuumErrorCode(error);
      const late = Date.now() >= until;
      if (late || !STILL_OPEN.includes(code)) this.offers.delete(key);
      // The app also closes the window when the time of the code ends.
      throw late && code === 'cancelled' ? rejection('expired') : error;
    } finally {
      if (this.session.accountId() !== account) this.offers.clear();
    }
  }

  /** A PC that is busy with the delivery that this phone did not finish still shows its code. */
  private async begin(robotId: string, slug: string, key: string) {
    try {
      const offer = {
        ...(await this.api.beginKey(robotId, slug)),
        until: Date.now() + DELIVERY_MS,
      };
      this.offers.set(key, offer);
      return offer;
    } catch (error) {
      const open = this.offers.get(key);
      if (vacuumErrorCode(error) !== 'busy' || !open || Date.now() >= open.until) throw error;
      return open;
    }
  }

  /** The sheet is open, in the same account. */
  private still(visit: Visit): void {
    if (this.visit() !== visit) throw rejection('left');
  }
}

const keyOf = ({ account, unit }: Visit, slug: string) => `${account} ${unit.id} ${slug}`;

/** The PCs of the account, and the ones with the key that the list of PCs does not have. */
function withKeys(
  own: readonly Pick<VacuumPc, 'slug' | 'name' | 'connected'>[],
  robot: VacuumRobot | undefined,
): readonly VacuumPc[] {
  const carriers = robot?.carriers ?? [];
  const others = carriers
    .filter(({ agentId }) => !own.some(({ slug }) => slug === agentId))
    .map(({ agentId, name }) => ({ slug: agentId, name, connected: true }));
  return [...own, ...others].map(({ slug, name, connected }) => {
    const carrier = carriers.find(({ agentId }) => agentId === slug);
    const state = STATES.find((known) => known === carrier?.state) ?? 'none';
    return { slug, name, connected, state, since: carrier?.since ?? null };
  });
}
