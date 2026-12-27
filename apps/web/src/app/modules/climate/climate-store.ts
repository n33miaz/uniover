import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import { problemOf } from '../../core/auth/api-problem';
import { APP_CONFIG } from '../../core/config/app-config';
import { failureText } from './climate-labels';
import {
  fitTarget,
  limitsOf,
  type ClimateChange,
  type ClimateConnection,
  type ClimateUnit,
  type ClimateUnits,
} from './climate-types';

const BASE = `${APP_CONFIG.apiBase}/v1/climate`;

/** How long the degrees rest before they are sent: quick touches become one request with the last value. */
export const TARGET_DELAY_MS = 600;

/** The short line of the screen: what happened to the last command, or why the last request failed. */
export type ClimateNote =
  | { readonly kind: 'sending' | 'confirmed'; readonly unit: string }
  | { readonly kind: 'failed'; readonly unit: string | null; readonly text: string };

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
  readonly units = computed(() =>
    this.read().map((unit) => ({ ...unit, state: { ...unit.state, ...this.chosen()[unit.id] } })),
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
    } catch (error) {
      if (turn !== this.turn) return;
      if (problemOf(error)?.status === 404) this.gone.set(true);
      else this.note.set({ kind: 'failed', unit: null, text: failureText(error) });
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
    if (!this.takesDegrees(id)) return;
    this.preview(id, target);
    const line = this.line(id);
    line.pending = { ...line.pending, target };
    line.timer = setTimeout(() => void this.send(id), TARGET_DELAY_MS);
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

  /** Gives why it failed, or `null`. The token only passes through here. */
  async connect(token: string, country: string): Promise<string | null> {
    try {
      await firstValueFrom(this.http.put(`${BASE}/connection`, { token, country }));
    } catch (error) {
      return failureText(error);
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
    // Degrees still at rest (`timer`) wait for their own turn.
    while (!isEmpty(line.pending) && !line.timer) {
      const { target, ...rest } = line.pending;
      // The limits of a new mode only come with its answer: the degrees wait for it.
      const waits = rest.mode !== undefined && target !== undefined;
      const change = waits ? rest : line.pending;
      line.pending = waits ? { target } : {};
      const failure = await this.command(
        id,
        this.http.post<ClimateUnit>(`${this.url(id)}/state`, change),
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
      this.note.set({ kind: 'failed', unit: id, text });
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
      const later = Object.entries(all[id] ?? {}).filter(
        ([key, value]) => sent[key as keyof ClimateChange] !== value,
      );
      return { ...all, [id]: { ...inside(Object.fromEntries(later)), ...line.pending } };
    });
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
