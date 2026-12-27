/** The HTTP contract of `/api/v1/climate`, typed by hand. `null` in the state means that the unit does not tell it. */
export type ClimateMode = 'cool' | 'heat' | 'dry' | 'fan' | 'auto';
export type ClimateFan = 'auto' | 'low' | 'medium' | 'high';
export type ClimateConnection = 'none' | 'ok' | 'refused' | 'busy';

export interface ClimateState {
  readonly power: boolean;
  readonly mode: ClimateMode | null;
  readonly target: number | null;
  readonly current: number | null;
  readonly fan: ClimateFan | null;
  readonly offInMinutes: number | null;
  readonly readAt: string;
}

/** What the unit itself reports that it can do. */
export interface ClimateAbilities {
  readonly modes: readonly ClimateMode[];
  readonly fan: readonly ClimateFan[];
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly offTimer: boolean;
}

export interface ClimateUnit {
  /** Opaque and made by the API. */
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly state: ClimateState;
  readonly can: ClimateAbilities;
}

export interface ClimateUnits {
  readonly connection: ClimateConnection;
  readonly units: readonly ClimateUnit[];
}

/** What a command may change; only what is present is sent. */
export type ClimateChange = Partial<{
  power: boolean;
  mode: ClimateMode;
  target: number;
  fan: ClimateFan;
}>;

/** When the timer turns the unit off, or `null` without one still to come. */
export function offAt({ state }: ClimateUnit, now: number): Date | null {
  if (state.offInMinutes === null) return null;
  const at = Date.parse(state.readAt) + state.offInMinutes * 60_000;
  return at > now ? new Date(at) : null;
}

/** Nearest value the unit accepts: inside its limits and on its step. */
export function fitTarget(value: number, { min, max, step }: ClimateAbilities): number {
  const steps = step > 0 ? Math.round((value - min) / step) * step : value - min;
  return Math.min(max, Math.max(min, Math.round((min + steps) * 100) / 100));
}

/** Where a change of the degrees starts from; a unit that does not tell its target starts from the air of the room. */
export function baseTarget({ state, can }: ClimateUnit): number {
  return state.target ?? fitTarget(state.current ?? can.min, can);
}

/** One degree up or down, on the step of the unit. */
export function nudgedTarget(unit: ClimateUnit, direction: 1 | -1): number {
  return fitTarget(baseTarget(unit) + direction * Math.max(1, unit.can.step), unit.can);
}
