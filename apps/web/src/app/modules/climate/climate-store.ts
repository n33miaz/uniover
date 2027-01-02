import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { APP_CONFIG } from '../../core/config/app-config';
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

/** Why the account did not connect: the kind tells which step solves it. */
export interface ClimateFailure {
  readonly kind: string;
  readonly text: string;
}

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
 */
@Injectable()
export class ClimateStore {
  private readonly http = inject(HttpClient);
  private readonly read = signal<readonly ClimateUnit[]>([]);
  private readonly chosen = signal<Readonly<Record<string, ClimateChange>>>({});
  private readonly lines = new Map<string, Line>();
  /** Grows with every reading and command: a reading that left before the last one says nothing new. */
  private turn = 0;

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

  async refresh(): Promise<void> {
    if ([...this.lines.values()].some((line) => line.running || line.timer)) return;
    const turn = ++this.turn;
    try {
      const { connection, units } = await firstValueFrom(
        this.http.get<ClimateUnits>(`${BASE}/units`),
      );
      if (turn !== this.turn) return;
      this.read.set(units);
      this.connection.set(connection);
      this.note.set(null);
      if (units.some(({ sharedBy }) => sharedBy && !this.holders()[sharedBy]))
        void this.readHolders();
    } catch (error) {
      if (turn !== this.turn) return;
      if (problemOf(error)?.status === 404) this.gone.set(true);
      else this.note.set({ kind: 'failed', unit: null, text: failureText(error) });
    }
  }

  /** Without the names the units work the same; the next reading asks again. */
  private async readHolders(): Promise<void> {
    try {
      const { others } = await firstValueFrom(
        this.http.get<components['schemas']['HouseholdsResponse']>(FAMILY),
      );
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
    const line = this.line(id);
    clearTimeout(line.timer);
    line.pending = { ...line.pending, ...change };
    line.timer = setTimeout(() => void this.send(id), TARGET_DELAY_MS);
    this.choose(id, change);
    this.note.set({ kind: 'sending', unit: id });
  }

  /** Sends now, with the degrees that were waiting. Gives why it failed, or `null`. */
  change(id: string, change: ClimateChange): Promise<string | null> {
    const line = this.line(id);
    line.pending = { ...line.pending, ...change };
    this.choose(id, change);
    this.note.set({ kind: 'sending', unit: id });
    return this.send(id);
  }

  /** The screen goes away: what was waiting leaves now. */
  flush(): void {
    for (const [id, line] of this.lines) if (line.timer) void this.send(id);
  }

  /** Turns the unit off in `minutes`, or cancels it with `null`. Gives why it failed, or `null`. */
  async schedule(id: string, minutes: number | null): Promise<string | null> {
    const url = `${this.url(id)}/off-timer`;
    this.note.set({ kind: 'sending', unit: id });
    const failure = await this.command(
      id,
      minutes === null
        ? this.http.delete<ClimateUnit>(url)
        : this.http.put<ClimateUnit>(url, { minutes }),
    );
    if (failure === null) this.note.set({ kind: 'confirmed', unit: id });
    return failure;
  }

  /**
   * Turns every unit off with one request, never repeated. Gives why the whole request failed, or `null`; the units that did
   * not turn off are named in the note.
   */
  async turnAllOff(): Promise<string | null> {
    // What still waited was for units that are on.
    for (const line of this.lines.values()) {
      clearTimeout(line.timer);
      line.timer = undefined;
      line.pending = {};
    }
    await Promise.all([...this.lines.values()].map((line) => line.running));
    this.chosen.set({});
    this.turn++;
    const results = new Map<string, string>();
    try {
      const answer = await firstValueFrom(
        this.http.post<ClimateOffAnswer>(`${BASE}/units/off`, null),
      );
      for (const { id, result } of answer.units) results.set(id, result);
    } catch (error) {
      return failureText(error);
    } finally {
      this.turn++;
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
    if (stayed.length > 0)
      this.note.set({ kind: 'failed', unit: null, text: stayedOnText(stayed) });
    return null;
  }

  /** Gives why it failed, or `null`. The token only passes through here. */
  async connect(token: string): Promise<ClimateFailure | null> {
    try {
      await firstValueFrom(this.http.put(`${BASE}/connection`, { token }));
    } catch (error) {
      return { kind: problemOf(error)?.kind ?? '', text: failureText(error) };
    }
    await this.refresh();
    const note = this.note();
    return note?.kind === 'failed' ? { kind: '', text: note.text } : null;
  }

  private send(id: string): Promise<string | null> {
    const line = this.line(id);
    clearTimeout(line.timer);
    line.timer = undefined;
    line.running ??= this.run(id, line).finally(() => (line.running = undefined));
    return line.running;
  }

  private async run(id: string, line: Line): Promise<string | null> {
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
    this.turn++;
    try {
      const unit = await firstValueFrom(request);
      this.replace(id, () => unit);
      this.keepLater(id, unit, sent);
      return null;
    } catch (error) {
      const text = failureText(error);
      if (problemOf(error)?.kind === 'climate-unit-offline')
        this.replace(id, (unit) => ({ ...unit, online: false }));
      this.note.set({ kind: 'failed', unit: id, text, change: sent });
      return text;
    } finally {
      this.turn++;
    }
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

  private takesDegrees(id: string): boolean {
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
