import { HttpClient } from '@angular/common/http';
import {
  EnvironmentInjector,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { EMPTY, firstValueFrom, from, switchMap, type Observable } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { AUTH_CONFIG, AuthService } from '../../core/auth/auth.service';
import { APP_CONFIG } from '../../core/config/app-config';
import { SessionState } from '../../core/session/session-state';
import { failureText, stayedOnText } from './climate-labels';
import {
  fitTarget,
  isOn,
  limitsOf,
  withChange,
  type ClimateChange,
  type ClimateConnection,
  type ClimateOffAnswer,
  type ClimateUnit,
  type ClimateUnits,
} from './climate-types';

const BASE = `${APP_CONFIG.apiBase}/v1/climate`;
const FAMILY = `${APP_CONFIG.apiBase}/v1/identity/household`;

/** How long the degrees rest before they are sent: quick touches become one request with the last value. */
export const TARGET_DELAY_MS = 600;

/** The short line of the screen: what happened to the last command, or why the last request failed. */
export type ClimateNote =
  | { readonly kind: 'sending' | 'confirmed'; readonly unit: string }
  | {
      readonly kind: 'failed';
      readonly unit: string | null;
      readonly text: string;
      /** What was asked, by the id of the control. */
      readonly change?: ClimateChange;
    };

/** What waits to be sent to one unit. */
interface Line {
  pending: ClimateChange;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<string | null>;
}

const isEmpty = (change: ClimateChange) => Object.keys(change).length === 0;

/**
 * The units as the screen shows them: the last read state with what the person has just chosen on top. Each unit has one
 * request at a time; the answer of a command is the state read again, and a failure drops what was chosen.
 *
 * All of it is of one account. When another one comes in place, what waited is dropped without being sent and a late answer
 * says nothing. That is checked before every request and after every answer, because an effect may run later than a touch.
 */
@Injectable()
export class ClimateStore {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionState);
  private readonly environment = inject(EnvironmentInjector);
  private readonly minLeadMs = inject(AUTH_CONFIG).minLeadMs;
  private readonly read = signal<readonly ClimateUnit[]>([]);
  private readonly chosen = signal<Readonly<Record<string, ClimateChange>>>({});
  private readonly lines = new Map<string, Line>();
  /** Grows with every reading and command: a reading that left before the last one says nothing new. */
  private turn = 0;
  /** The account that everything here is of. */
  private owner = this.session.accountId();
  /** Grows when the account changes: an answer to the one before is not for this one. */
  private epoch = 0;

  /** The account in use. Who shows the units reads them again when it changes. */
  readonly account = this.session.accountId;

  /** `null` until the first reading. */
  readonly connection = signal<ClimateConnection | null>(null);
  /** The API answered 404: the module is off. */
  readonly gone = signal(false);
  readonly note = signal<ClimateNote | null>(null);
  /** The name of who shares each received unit, by the account: the units tell only its id. */
  readonly holders = signal<Readonly<Record<string, string>>>({});
  readonly units = computed(() =>
    this.read().map((unit) => withChange(unit, this.chosen()[unit.id] ?? {})),
  );

  constructor() {
    effect(() => {
      this.account();
      untracked(() => this.syncAccount());
    });
  }

  async refresh(): Promise<void> {
    this.syncAccount();
    // Signed out, there is nobody to read for.
    if (this.session.status() === 'anonymous') return;
    if ([...this.lines.values()].some((line) => line.running || line.timer)) return;
    const turn = ++this.turn;
    try {
      const { connection, units } = await firstValueFrom(
        this.http.get<ClimateUnits>(`${BASE}/units`),
      );
      this.syncAccount();
      if (turn !== this.turn) return;
      this.read.set(units);
      this.connection.set(connection);
      this.note.set(null);
      if (units.some(({ sharedBy }) => sharedBy && !this.holders()[sharedBy]))
        void this.readHolders();
    } catch (error) {
      this.syncAccount();
      if (turn !== this.turn) return;
      if (problemOf(error)?.status === 404) this.gone.set(true);
      else this.note.set({ kind: 'failed', unit: null, text: failureText(error) });
    }
  }

  /** Without the names the units work the same; the next reading asks again. */
  private async readHolders(): Promise<void> {
    const epoch = this.epoch;
    try {
      const { others } = await firstValueFrom(
        this.http.get<components['schemas']['HouseholdsResponse']>(FAMILY),
      );
      if (!this.live(epoch)) return;
      const holders = others.flatMap(({ members }) => members.filter(({ isOwner }) => isOwner));
      this.holders.set(
        Object.fromEntries(holders.map(({ userId, displayName }) => [userId, displayName])),
      );
    } catch {
      // The line under the name stays away.
    }
  }

  /** Shows the degrees under the finger, without sending; what waited to be sent waits for the finger too. */
  preview(id: string, target: number): void {
    if (!this.takesDegrees(id)) return;
    const line = this.line(id);
    clearTimeout(line.timer);
    line.timer = undefined;
    this.choose(id, { target });
  }

  /** Sends the degrees after a rest. */
  setTarget(id: string, target: number): void {
    if (this.takesDegrees(id)) this.changeAfterRest(id, { target });
  }

  /** Shows a number now and sends it after a rest: quick touches become one request. */
  changeAfterRest(id: string, change: ClimateChange): void {
    if (!this.has(id)) return;
    const line = this.line(id);
    clearTimeout(line.timer);
    line.pending = { ...line.pending, ...change };
    line.timer = setTimeout(() => void this.send(id), TARGET_DELAY_MS);
    this.choose(id, change);
    this.note.set({ kind: 'sending', unit: id });
  }

  /** Sends now, with the degrees that were waiting. Gives why it failed, or `null`. */
  change(id: string, change: ClimateChange): Promise<string | null> {
    if (!this.has(id)) return Promise.resolve(null);
    const line = this.line(id);
    line.pending = { ...line.pending, ...change };
    this.choose(id, change);
    this.note.set({ kind: 'sending', unit: id });
    return this.send(id);
  }

  /** The screen goes away: what was waiting leaves now. */
  flush(): void {
    this.syncAccount();
    for (const [id, line] of this.lines) if (line.timer) void this.send(id);
  }

  /** Turns the unit off in `minutes`, or cancels it with `null`. Gives why it failed, or `null`. */
  async schedule(id: string, minutes: number | null): Promise<string | null> {
    if (!this.has(id)) return null;
    const epoch = this.epoch;
    const url = `${this.url(id)}/off-timer`;
    this.note.set({ kind: 'sending', unit: id });
    const failure = await this.command(
      id,
      minutes === null
        ? this.http.delete<ClimateUnit>(url)
        : this.http.put<ClimateUnit>(url, { minutes }),
    );
    if (failure === null && this.live(epoch)) this.note.set({ kind: 'confirmed', unit: id });
    return failure;
  }

  /**
   * Turns every unit off with one request, never repeated. Gives why the whole request failed, or `null`; the units that did
   * not turn off are named in the note.
   */
  async turnAllOff(): Promise<string | null> {
    if (this.syncAccount()) return null;
    const epoch = this.epoch;
    // What still waited was for units that are on.
    for (const line of this.lines.values()) {
      clearTimeout(line.timer);
      line.timer = undefined;
      line.pending = {};
    }
    await Promise.all([...this.lines.values()].map((line) => line.running));
    if (!this.live(epoch)) return null;
    this.chosen.set({});
    this.turn++;
    const results = new Map<string, string>();
    try {
      const answer = await firstValueFrom(
        this.ofAccount(epoch, this.http.post<ClimateOffAnswer>(`${BASE}/units/off`, null)),
      );
      if (!this.live(epoch)) return null;
      for (const { id, result } of answer.units) results.set(id, result);
    } catch (error) {
      return this.live(epoch) ? failureText(error) : null;
    } finally {
      if (epoch === this.epoch) this.turn++;
    }
    const stayed = this.read().filter((unit) => {
      const result = results.get(unit.id);
      return result === 'failed' || (result === 'offline' && isOn(unit));
    });
    this.read.update((units) =>
      units.map((unit) =>
        ['off', 'already'].includes(results.get(unit.id) ?? '')
          ? withChange(unit, { power: false })
          : unit,
      ),
    );
    await this.refresh();
    if (stayed.length > 0 && this.live(epoch))
      this.note.set({ kind: 'failed', unit: null, text: stayedOnText(stayed) });
    return null;
  }

  /** Gives why it failed, or `null`. The token only passes through here. */
  async connect(token: string, country: string): Promise<string | null> {
    if (this.syncAccount()) return null;
    const epoch = this.epoch;
    try {
      await firstValueFrom(
        this.ofAccount(epoch, this.http.put(`${BASE}/connection`, { token, country })),
      );
    } catch (error) {
      return this.live(epoch) ? failureText(error) : null;
    }
    await this.refresh();
    return null;
  }

  private send(id: string): Promise<string | null> {
    const line = this.line(id);
    clearTimeout(line.timer);
    line.timer = undefined;
    line.running ??= this.run(id, line).finally(() => (line.running = undefined));
    return line.running;
  }

  private async run(id: string, line: Line): Promise<string | null> {
    const epoch = this.epoch;
    // Degrees still at rest (`timer`) wait for their own turn.
    while (!isEmpty(line.pending) && !line.timer) {
      const { target, ...rest } = line.pending;
      // The limits of a new mode only come with its answer: the degrees wait for it.
      const waits = rest.mode !== undefined && target !== undefined;
      const change = waits ? rest : line.pending;
      line.pending = waits ? { target } : {};
      const failure = await this.command(
        id,
        this.http.post<ClimateUnit>(`${this.url(id)}/state`, this.bodyOf(id, change)),
        change,
      );
      if (!this.live(epoch)) return null;
      if (failure !== null) {
        clearTimeout(line.timer);
        line.timer = undefined;
        line.pending = {};
        this.chosen.update((all) => ({ ...all, [id]: {} }));
        return failure;
      }
    }
    if (!line.timer) this.note.set({ kind: 'confirmed', unit: id });
    return null;
  }

  /** The answer of every command is the unit read again; `sent` is what it no longer has to show as chosen. */
  private async command(
    id: string,
    request: Observable<ClimateUnit>,
    sent: ClimateChange = {},
  ): Promise<string | null> {
    const epoch = this.epoch;
    this.turn++;
    try {
      const unit = await firstValueFrom(this.ofAccount(epoch, request));
      if (!this.live(epoch)) return null;
      this.replace(id, () => unit);
      this.keepLater(id, unit, sent);
      return null;
    } catch (error) {
      if (!this.live(epoch)) return null;
      const text = failureText(error);
      if (problemOf(error)?.kind === 'climate-unit-offline')
        this.replace(id, (unit) => ({ ...unit, online: false }));
      this.note.set({ kind: 'failed', unit: id, text, change: sent });
      return text;
    } finally {
      if (epoch === this.epoch) this.turn++;
    }
  }

  /**
   * A request that changes something, for the account of `epoch` only. A token about to end is renewed first, because the
   * renewal may bring the account that came in another tab: then nothing is sent.
   */
  private ofAccount<T>(epoch: number, request: Observable<T>): Observable<T> {
    const { session } = this;
    if (session.expiresAt() === null || session.bearer(Date.now() + this.minLeadMs) !== null)
      return request;
    return from(this.environment.get(AuthService).accessToken()).pipe(
      switchMap(() => (this.live(epoch) ? request : EMPTY)),
    );
  }

  /** The account is still the one of `epoch`. */
  private live(epoch: number): boolean {
    this.syncAccount();
    return epoch === this.epoch;
  }

  /** Forgets everything when the account is another one; tells whether it was. */
  private syncAccount(): boolean {
    const next = this.account();
    if (next === this.owner) return false;
    this.owner = next;
    this.epoch++;
    this.turn++;
    for (const line of this.lines.values()) {
      clearTimeout(line.timer);
      line.timer = undefined;
      line.pending = {};
    }
    this.lines.clear();
    this.read.set([]);
    this.chosen.set({});
    this.holders.set({});
    this.connection.set(null);
    this.note.set(null);
    this.gone.set(false);
    return true;
  }

  /** What was chosen meanwhile stays on top of the answer, with the degrees inside the limits it brought or without them. */
  private keepLater(id: string, unit: ClimateUnit, sent: ClimateChange): void {
    const limits = limitsOf(unit);
    const inside = ({ target, ...rest }: ClimateChange): ClimateChange =>
      target === undefined || !limits ? rest : { ...rest, target: fitTarget(target, limits) };
    const line = this.line(id);
    line.pending = inside(line.pending);
    if (isEmpty(line.pending)) {
      clearTimeout(line.timer);
      line.timer = undefined;
    }
    this.chosen.update((all) => {
      const later = Object.entries(all[id] ?? {}).filter(([key, value]) => sent[key] !== value);
      return { ...all, [id]: { ...inside(Object.fromEntries(later)), ...line.pending } };
    });
  }

  /** A unit described by its controls is changed by them; an older API knows only the four fields. */
  private bodyOf(id: string, change: ClimateChange): object {
    return this.read().some((unit) => unit.id === id && unit.controls) ? { set: change } : change;
  }

  /** The unit is one of the account in use. */
  private has(id: string): boolean {
    this.syncAccount();
    return this.read().some((unit) => unit.id === id);
  }

  private takesDegrees(id: string): boolean {
    this.syncAccount();
    return this.read().some((unit) => unit.id === id && limitsOf(unit) !== null);
  }

  private replace(id: string, next: (unit: ClimateUnit) => ClimateUnit): void {
    this.read.update((units) => units.map((unit) => (unit.id === id ? next(unit) : unit)));
  }

  private choose(id: string, change: ClimateChange): void {
    this.chosen.update((all) => ({ ...all, [id]: { ...all[id], ...change } }));
  }

  private line(id: string): Line {
    let line = this.lines.get(id);
    if (!line) this.lines.set(id, (line = { pending: {} }));
    return line;
  }

  private url(id: string): string {
    return `${BASE}/units/${encodeURIComponent(id)}`;
  }
}
