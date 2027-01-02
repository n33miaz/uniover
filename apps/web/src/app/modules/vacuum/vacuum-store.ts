import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';
import {
  readUniOverVacuum,
  type UniOverVacuumControl,
  type UniOverVacuumFound,
  type UniOverVacuumPlugin,
  type UniOverVacuumRef,
  type UniOverVacuumRegion,
} from '../../core/native/native-plugins';
import { failureText, isLost, vacuumErrorCode } from './vacuum-errors';
import { named, withCommand, type VacuumCommand, type VacuumUnit } from './vacuum-types';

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

type Reading = Pick<VacuumUnit, 'controls' | 'failure'>;

const UNREAD: Reading = { controls: null, failure: null };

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
 * The robots this phone connected, as the app tells them; it keeps the keys, and nothing is kept here. Each robot has one
 * request at a time. A command is sent once: its answer is the state read again, and a failure drops what was shown and what
 * waited behind it. The store outlives the page, because a search and a reading do too.
 */
@Injectable({ providedIn: 'root' })
export class VacuumStore {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly refs = signal<readonly UniOverVacuumRef[] | null>(null);
  private readonly readings = signal<Readonly<Record<string, Reading>>>({});
  /** What was asked of each robot and has no answer yet; the first one is on its way. */
  private readonly asked = signal<Readonly<Record<string, readonly VacuumCommand[]>>>({});
  private readonly reads = new Map<string, Promise<void>>();
  private searching: Promise<readonly UniOverVacuumFound[]> | null = null;

  /** Why the app did not tell its robots. */
  readonly failure = signal<string | null>(null);
  readonly note = signal<VacuumNote | null>(null);
  /** Android asks the person at the next search. */
  readonly needsPermission = signal(false);
  /** `null` until the app tells them. */
  readonly units = computed<readonly VacuumUnit[] | null>(() => {
    const refs = this.refs();
    if (!refs) return null;
    return named(refs, $localize`:@@vacuum.nameless:Robô`).map(({ id, name }) => {
      const { controls, failure } = this.readings()[id] ?? UNREAD;
      const asked = this.asked()[id] ?? [];
      return { id, name, failure, controls: controls && asked.reduce(withCommand, controls) };
    });
  });

  /** This version of the app fetches the key by the project of the person. */
  get readsProjects(): boolean {
    return typeof this.plugin().connectByProject === 'function';
  }

  /**
   * The page opened: what it showed before may be old. A robot with a command on its way keeps its state and its line,
   * because it is not read again until it answers.
   */
  async open(wanted?: () => boolean): Promise<void> {
    const busy = (id: string) => !!this.asked()[id]?.length;
    this.readings.update((all) =>
      Object.fromEntries(Object.entries(all).filter(([id]) => busy(id))),
    );
    this.note.update((note) => (note && busy(note.unit) ? note : null));
    await this.refresh(wanted);
  }

  /** `wanted`: who asked still shows the robots when the list arrives; if not, none is read. */
  async refresh(wanted: () => boolean = () => true): Promise<void> {
    await this.list();
    if (!wanted()) return;
    await Promise.all((this.refs() ?? []).map(({ id }) => this.read(id)));
  }

  private async list(): Promise<void> {
    try {
      const [{ units }, { needsPermission }] = await Promise.all([
        this.plugin().list(),
        this.plugin().info(),
      ]);
      this.refs.set(units);
      this.needsPermission.set(needsPermission);
      this.failure.set(null);
    } catch (error) {
      this.failure.set(vacuumErrorCode(error));
    }
  }

  /** The person asked: a page without a state waits for it, and one with a state keeps it meanwhile. */
  again(id?: string, wanted?: () => boolean): Promise<void> {
    this.failure.set(null);
    if (id) {
      this.readings.update((all) => ({ ...all, [id]: { ...(all[id] ?? UNREAD), failure: null } }));
      this.note.set({ kind: 'reading', unit: id });
    }
    return this.refresh(wanted);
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
    try {
      this.tell(id, (await this.plugin().state({ id })).controls);
    } catch (error) {
      this.lose(id, vacuumErrorCode(error));
    }
    // What was asked meanwhile has a line of its own.
    if (!this.asked()[id]?.length) this.note.update((note) => (note?.unit === id ? null : note));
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
    for (let next; (next = this.asked()[id]?.[0]);) {
      try {
        const { controls } = await this.plugin().command({ id, ...next });
        this.tell(id, controls);
        this.asked.update((all) => ({ ...all, [id]: all[id].slice(1) }));
      } catch (error) {
        const code = vacuumErrorCode(error);
        this.asked.update((all) => ({ ...all, [id]: [] }));
        this.note.set({
          kind: 'failed',
          unit: id,
          control: next.control,
          code,
          text: failureText(code),
        });
        if (isLost(code)) this.lose(id, code);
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
    this.refs.update((refs) => refs?.filter((ref) => ref.id !== id) ?? null);
    return null;
  }

  private tell(id: string, controls: readonly UniOverVacuumControl[]): void {
    this.readings.update((all) => ({ ...all, [id]: { controls, failure: null } }));
  }

  private lose(id: string, failure: string): void {
    this.readings.update((all) => ({ ...all, [id]: { controls: null, failure } }));
  }

  private plugin(): UniOverVacuumPlugin {
    const plugin = this.win && readUniOverVacuum(this.win);
    if (!plugin) throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
    return plugin;
  }
}
