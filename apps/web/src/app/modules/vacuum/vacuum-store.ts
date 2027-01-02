import { DOCUMENT, Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import {
  readUniOverVacuum,
  type UniOverVacuumControl,
  type UniOverVacuumFound,
  type UniOverVacuumPlugin,
  type UniOverVacuumRef,
  type UniOverVacuumRegion,
} from '../../core/native/native-plugins';
import { canUseModule } from '../../core/auth/guest-home';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { SessionState } from '../../core/session/session-state';
import { VacuumApi, outOfReach, type VacuumRobot } from './vacuum-api';
import { failureText, isLost, vacuumErrorCode } from './vacuum-errors';
import {
  named,
  withCommand,
  type VacuumCommand,
  type VacuumUnit,
  type VacuumWay,
} from './vacuum-types';

/** The short line of the page: what happened to the last command. */
export type VacuumNote =
  | { readonly kind: 'sending' | 'reading' | 'confirmed'; readonly unit: string }
  | {
      readonly kind: 'failed';
      readonly unit: string;
      readonly control: string;
      readonly code: string;
      readonly text: string;
    };

type Reading = Pick<VacuumUnit, 'controls' | 'failure' | 'way'>;

const UNREAD: Reading = { controls: null, failure: null };

/** The codes of the app after which nothing was sent and another way may work. */
const PHONE_SENT_NOTHING = ['busy', 'rate_limited'];

const isReceived = (robot: VacuumRobot | undefined) => robot?.owned === false;

/** To who received a robot, one out of reach is the end of the access. */
const codeOf = (error: unknown, robot: VacuumRobot | undefined) =>
  isReceived(robot) && outOfReach(error) ? 'ended' : vacuumErrorCode(error);

/** What connects a robot: its key, or the project of the person, which the app reads once. */
export type VacuumAccess =
  | { readonly key: string }
  | {
      readonly accessId: string;
      readonly accessSecret: string;
      readonly region: UniOverVacuumRegion;
    };

/** How a connection ended: the id of the robot, or the code of the refusal. */
export type VacuumConnected = { readonly id: string } | { readonly code: string };

/**
 * The robots this phone connected, as the app tells them, and the ones of the account, which a PC commands. The app and the PC
 * keep the keys, and nothing is kept here. What goes by the phone never waits for the API. Each robot has one request at a time. A command is sent once: its answer is the state read again, and a failure drops what was shown and what
 * waited behind it. The store outlives the page, because a search and a reading do too.
 */
@Injectable({ providedIn: 'root' })
export class VacuumStore {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly api = inject(VacuumApi);
  private readonly session = inject(SessionState);
  private readonly availability = inject(VacuumAvailability);
  private readonly refs = signal<readonly UniOverVacuumRef[] | null>(null);
  /** The robots of the account; `null` until the API tells them. Another account starts without any. */
  private readonly robots = linkedSignal<string | null, readonly VacuumRobot[] | null>({
    source: () => this.session.accountId(),
    computation: () => null,
  });
  /** The name of who shares each received robot, by the account. */
  readonly holders = linkedSignal<string | null, Readonly<Record<string, string>>>({
    source: () => this.session.accountId(),
    computation: () => ({}),
  });
  /** What the app calculated for each robot of this phone in this account, by its id in the phone. */
  private readonly hashes = linkedSignal<string | null, Readonly<Record<string, string>>>({
    source: () => this.session.accountId(),
    computation: () => ({}),
  });
  /** One line for each robot: the ones of this phone first, each with its robot of the account when the hash is the same. */
  private readonly lines = computed(() => {
    const [refs, robots, hashes] = [this.refs(), this.robots(), this.hashes()];
    if (!refs && !robots) return null;
    const phone = (refs ?? []).map(({ id, name }) => {
      const robot = robots?.find(({ hash }) => !!hash && hash === hashes[id]);
      return { id, name, phone: true, robot };
    });
    const joined = new Set(phone.map(({ robot }) => robot?.id));
    const others = (robots ?? []).filter(({ id }) => !joined.has(id));
    return [
      ...phone,
      ...others.map((robot) => ({ id: robot.id, name: robot.name, phone: false, robot })),
    ];
  });
  /** The way of the next request to each robot, by the last reading or failure. */
  private readonly ways = new Map<string, VacuumWay>();
  /** The reading of the robots of the account that is on its way. */
  private account: Promise<void> = Promise.resolve();
  /** Ends when the robots of this phone are known in the account. */
  private joined: Promise<void> = Promise.resolve();
  private readonly readings = signal<Readonly<Record<string, Reading>>>({});
  /** What was asked of each robot and has no answer yet; the first one is on its way. */
  private readonly asked = signal<Readonly<Record<string, readonly VacuumCommand[]>>>({});
  private readonly reads = new Map<string, Promise<void>>();
  /** What the PC is asked because the phone did not reach the robot; only who needs the PC waits for it. */
  private readonly rescues = new Map<string, Promise<void>>();
  /** The readings by a PC on their way, by the id in the account: the PC refuses a second one. */
  private readonly pcReads = new Map<string, ReturnType<VacuumApi['state']>>();
  private searching: Promise<readonly UniOverVacuumFound[]> | null = null;

  /** Why the app did not tell its robots. */
  readonly failure = signal<string | null>(null);
  readonly note = signal<VacuumNote | null>(null);
  /** Android asks the person at the next search. */
  readonly needsPermission = signal(false);
  /** `null` until the app tells them. */
  readonly units = computed<readonly VacuumUnit[] | null>(() => {
    const lines = this.lines();
    if (!lines) return null;
    return named(lines, $localize`:@@vacuum.nameless:Robô`).map(({ id, name, phone, robot }) => {
      const { controls, ...reading } = this.readings()[id] ?? UNREAD;
      const asked = this.asked()[id] ?? [];
      const shown = controls && asked.reduce(withCommand, controls);
      const { sharedBy, until } = robot ?? {};
      const received = isReceived(robot);
      return { id, name, phone, received, sharedBy, until, ...reading, controls: shown };
    });
  });

  /** The app is here to look for robots and to connect them. */
  get byPhone(): boolean {
    return this.app() !== null;
  }

  /** This version of the app fetches the key by the project of the person. */
  get readsProjects(): boolean {
    return typeof this.plugin().connectByProject === 'function';
  }

  /** The page opened: what it showed before may be old. */
  async open(): Promise<void> {
    this.readings.set({});
    this.note.set(null);
    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.account = this.listAccount();
    await this.list();
    const mine = (this.refs() ?? []).map(({ id }) => this.read(id));
    await this.account;
    await this.joined;
    const others = (this.lines() ?? []).filter(({ phone }) => !phone);
    await Promise.all([...mine, ...others.map(({ id }) => this.read(id))]);
    await Promise.all(this.rescues.values());
  }

  /** The robots of the account. Without them, the ones of this phone go on as they are. */
  private async listAccount(): Promise<void> {
    const { session } = this;
    const account = session.accountId();
    if (!account) return;
    if (!canUseModule(session.role(), session.knownPermissions(), 'vacuum')) {
      this.dropReceived();
      return;
    }
    try {
      const robots = await this.api.robots();
      if (session.accountId() !== account) return;
      this.robots.set(robots);
      this.availability.tell(robots.length > 0);
      if (!this.app()) this.failure.set(null);
      if (robots.some(({ sharedBy }) => sharedBy && !this.holders()[sharedBy]))
        void this.readHolders();
    } catch (error) {
      if (session.accountId() !== account) return;
      const code = vacuumErrorCode(error);
      // The module is off in the API: the account has no robot there.
      if (code === 'unknown_robot') {
        this.robots.set([]);
        this.availability.tell(false);
      }
      const over = code === 'unknown_robot' || (outOfReach(error) && this.dropReceived());
      if (!this.app()) this.failure.set(over ? null : code);
    }
  }

  /** The account has nothing of the module any more. Tells whether that left it without a robot. */
  private dropReceived(): boolean {
    const robots = this.robots() ?? [];
    const own = robots.filter((robot) => !isReceived(robot));
    if (own.length === robots.length) return false;
    this.robots.set(own);
    this.availability.tell(own.length > 0);
    return own.length === 0;
  }

  /** Without the names the robots work the same; the next reading asks again. */
  private async readHolders(): Promise<void> {
    const account = this.session.accountId();
    const holders = await this.api.holders().catch(() => null);
    if (holders && this.session.accountId() === account) this.holders.set(holders);
  }

  /** Which robots of this phone are the ones of the account. */
  private async join(refs: readonly UniOverVacuumRef[]): Promise<void> {
    await this.account;
    const account = this.session.accountId();
    const plugin = this.app();
    if (!account || !plugin?.accountHash || !this.robots()?.length) return;
    for (const { id } of refs) {
      if (this.hashes()[id]) continue;
      const hash = await plugin.accountHash({ id, account }).then(
        (answer) => answer.hash,
        () => null,
      );
      if (hash && this.session.accountId() === account)
        this.hashes.update((all) => ({ ...all, [id]: hash }));
    }
  }

  private async list(): Promise<void> {
    if (!this.app() && this.session.accountId()) return;
    try {
      const [{ units }, { needsPermission }] = await Promise.all([
        this.plugin().list(),
        this.plugin().info(),
      ]);
      this.refs.set(units);
      this.availability.tellPhone(units.length > 0);
      this.joined = this.join(units);
      this.needsPermission.set(needsPermission);
      this.failure.set(null);
    } catch (error) {
      this.failure.set(vacuumErrorCode(error));
    }
  }

  /** The person asked: a page without a state waits for it, and one with a state keeps it meanwhile. */
  again(id?: string): Promise<void> {
    this.failure.set(null);
    if (id) {
      this.readings.update((all) => ({ ...all, [id]: { ...(all[id] ?? UNREAD), failure: null } }));
      this.note.set({ kind: 'reading', unit: id });
    }
    return this.refresh();
  }

  /** The state of a robot. One that is answering a command tells it in the answer. */
  read(id: string): Promise<void> {
    if (this.asked()[id]?.length) return Promise.resolve();
    let reading = this.reads.get(id);
    if (!reading) {
      reading = this.ask(id).finally(() => this.reads.delete(id));
      this.reads.set(id, reading);
    }
    return reading;
  }

  private async ask(id: string): Promise<void> {
    const line = this.lineOf(id);
    const way = line?.phone ? 'phone' : 'pc';
    try {
      const controls =
        way === 'phone' ? (await this.plugin().state({ id })).controls : await this.askPc(id);
      this.tell(id, controls, way);
      this.ways.set(id, way);
    } catch (error) {
      this.lose(id, codeOf(error, line?.robot), way);
      if (way === 'phone') this.rescue(id);
    }
    // What was asked meanwhile has a line of its own.
    if (!this.asked()[id]?.length) this.note.update((note) => (note?.unit === id ? null : note));
  }

  /** The phone did not reach it: a PC with the key may. Its answer counts while nothing newer is known of the robot. */
  private rescue(id: string): void {
    const lost = this.readings()[id];
    const isLast = () => this.readings()[id] === lost;
    const rescue = this.joined
      .then(async () => {
        if (!isLast() || !this.hasPc(id)) return;
        const controls = await this.askPc(id);
        if (!isLast()) return;
        this.tell(id, controls, 'pc');
        this.ways.set(id, 'pc');
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.rescues.get(id) === rescue) this.rescues.delete(id);
      });
    this.rescues.set(id, rescue);
  }

  private async askPc(id: string): ReturnType<VacuumApi['state']> {
    const robot = this.lineOf(id)?.robot;
    if (!robot || !this.hasPc(id)) {
      const changed = robot?.carriers?.some(({ state }) => state === 'key_changed');
      throw Object.assign(new Error(), { code: changed ? 'not_paired' : 'no_pc' });
    }
    let reading = this.pcReads.get(robot.id);
    if (!reading) {
      reading = this.api.state(robot.id).finally(() => this.pcReads.delete(robot.id));
      this.pcReads.set(robot.id, reading);
    }
    return reading;
  }

  private lineOf(id: string) {
    return this.lines()?.find((line) => line.id === id);
  }

  /** A PC has the key of this robot. Of a received one only the API knows: it chooses the PC of the holder. */
  private hasPc(id: string): boolean {
    const robot = this.lineOf(id)?.robot;
    return isReceived(robot) || !!robot?.carriers?.some(({ state }) => state === 'ready');
  }

  private wayOf(id: string): VacuumWay {
    const line = this.lineOf(id);
    if (line && !line.phone) return 'pc';
    return this.ways.get(id) === 'pc' && this.hasPc(id) ? 'pc' : 'phone';
  }

  /** The other way takes the next press when this failure sent nothing. Tells whether there is one. */
  private changeWay(id: string, from: VacuumWay, code: string): boolean {
    const nothingSent =
      from === 'pc' ? code !== 'uncertain' : isLost(code) || PHONE_SENT_NOTHING.includes(code);
    const other = from === 'pc' ? !!this.lineOf(id)?.phone : this.hasPc(id);
    if (!nothingSent || !other) return false;
    this.ways.set(id, from === 'pc' ? 'phone' : 'pc');
    return true;
  }

  command(id: string, command: VacuumCommand): void {
    const waiting = this.asked()[id] ?? [];
    this.asked.update((all) => ({ ...all, [id]: [...waiting, command] }));
    this.note.set({ kind: 'sending', unit: id });
    if (waiting.length === 0) void this.send(id);
  }

  private async send(id: string): Promise<void> {
    // The app takes one request for a robot at a time, and refuses the second.
    await this.reads.get(id);
    if (this.wayOf(id) === 'pc') await this.rescues.get(id);
    for (let next; (next = this.asked()[id]?.[0]);) {
      const way = this.wayOf(id);
      const robot = this.lineOf(id)?.robot;
      try {
        const controls =
          way === 'pc'
            ? await this.api.command(robot!.id, next)
            : (await this.plugin().command({ id, ...next })).controls;
        this.tell(id, controls, way);
        this.asked.update((all) => ({ ...all, [id]: all[id].slice(1) }));
      } catch (error) {
        const code = codeOf(error, robot);
        this.asked.update((all) => ({ ...all, [id]: [] }));
        this.note.set({
          kind: 'failed',
          unit: id,
          control: next.control,
          code,
          text: failureText(code, way, isReceived(robot)),
        });
        if (!this.changeWay(id, way, code) && isLost(code, way)) this.lose(id, code, way);
        return;
      }
    }
    this.note.set({ kind: 'confirmed', unit: id });
  }

  /** The search of the app cannot be stopped: who asks again while it runs gets the same one. */
  search(): Promise<readonly UniOverVacuumFound[]> {
    this.searching ??= this.plugin()
      .discover()
      .then(({ units }) => units)
      .finally(() => (this.searching = null));
    return this.searching;
  }

  /** `found`: the id of a search. The access only passes through here. */
  async connect(found: string, access: VacuumAccess): Promise<VacuumConnected> {
    const plugin = this.plugin();
    try {
      const { unit } =
        'key' in access
          ? await plugin.connect({ id: found, ...access })
          : await plugin.connectByProject!({ id: found, ...access });
      await this.list();
      // Its state comes by itself: another robot, which may be off, does not hold the answer.
      void this.read(unit.id);
      return { id: unit.id };
    } catch (error) {
      return { code: vacuumErrorCode(error) };
    }
  }

  /** Gives why it failed, or `null`. */
  async forget(id: string): Promise<string | null> {
    try {
      await this.reads.get(id);
      await this.plugin().forget({ id });
    } catch (error) {
      const code = vacuumErrorCode(error);
      if (code !== 'unknown_unit') return failureText(code);
    }
    const robot = this.lineOf(id)?.robot;
    this.refs.update((refs) => refs?.filter((ref) => ref.id !== id) ?? null);
    this.availability.tellPhone(!!this.refs()?.length);
    // It is still of the account, where nobody has read it yet.
    if (robot) void this.read(robot.id);
    return null;
  }

  private tell(id: string, controls: readonly UniOverVacuumControl[], way: VacuumWay): void {
    this.readings.update((all) => ({ ...all, [id]: { controls, failure: null, way } }));
  }

  private lose(id: string, failure: string, way: VacuumWay): void {
    this.readings.update((all) => ({ ...all, [id]: { controls: null, failure, way } }));
  }

  private app(): UniOverVacuumPlugin | null {
    return this.win && readUniOverVacuum(this.win);
  }

  private plugin(): UniOverVacuumPlugin {
    const plugin = this.app();
    if (!plugin) throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
    return plugin;
  }
}
