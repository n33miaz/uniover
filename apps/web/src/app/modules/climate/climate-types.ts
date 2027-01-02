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
  /** The three limits are `null` when the unit accepts no temperature in the present mode. */
  readonly min: number | null;
  readonly max: number | null;
  readonly step: number | null;
  readonly offTimer: boolean;
}

export interface ClimateLimits {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** What a control may be worth: on or off, the id of an option, a number, or `null` when the unit does not tell it. */
export type ClimateValue = boolean | string | number | null;

export interface ClimateOption {
  readonly id: string;
  readonly label: string;
}

/** One function of the unit, as the API describes it. */
export interface ClimateControl {
  readonly id: string;
  /** `switch`, `choice`, `range`, `timer` (minutes) or `info` (only read); the screen ignores any other. */
  readonly kind: string;
  /** `main`, `air`, `comfort`, `time` or `info`: where a control that the screen does not know is drawn. */
  readonly place: string;
  readonly label: string;
  readonly value: ClimateValue;
  readonly options?: readonly ClimateOption[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  /** The short reason why the unit does not accept it now. */
  readonly blocked?: string;
}

export interface ClimateUnit {
  /** Opaque and made by the API. */
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly state: ClimateState;
  readonly can: ClimateAbilities;
  /** Absent in the answer of an older API: then the page has only what `state` and `can` say. */
  readonly controls?: readonly ClimateControl[];
  /** The account that shares a received unit; absent in one's own. */
  readonly sharedBy?: string;
  /** The first instant without the access to a received unit; absent when it has no end. */
  readonly until?: string;
}

export interface ClimateUnits {
  readonly connection: ClimateConnection;
  readonly units: readonly ClimateUnit[];
}

/** The answer of turning everything off: what happened to each unit. */
export interface ClimateOffAnswer {
  readonly units: readonly {
    readonly id: string;
    readonly result: 'off' | 'already' | 'offline' | 'failed';
  }[];
}

/** What a command may change, by the id of the control; only what is present is sent. */
export interface ClimateChange {
  readonly [id: string]: ClimateValue | undefined;
  readonly target?: number;
  readonly mode?: ClimateMode;
}

/** The unit with what was chosen on top of what it told. */
export function withChange(unit: ClimateUnit, change: ClimateChange): ClimateUnit {
  return {
    ...unit,
    state: { ...unit.state, ...change },
    controls: unit.controls?.map((control) => {
      const value = change[control.id];
      return value === undefined ? control : { ...control, value };
    }),
  };
}

export const isOn = ({ online, state }: ClimateUnit) => online && state.power;

/** When a timer of `minutes` comes, or `null` without one still to come. */
export function timerAt(
  { state }: ClimateUnit,
  minutes: ClimateValue | undefined,
  now: number,
): Date | null {
  if (typeof minutes !== 'number') return null;
  const at = Date.parse(state.readAt) + minutes * 60_000;
  return at > now ? new Date(at) : null;
}

/** When the timer turns the unit off, or `null` without one still to come. */
export function offAt(unit: ClimateUnit, now: number): Date | null {
  return timerAt(unit, unit.state.offInMinutes, now);
}

export interface ClimateTimerLimits {
  /** In minutes, as `step`: a unit that only counts whole hours has a step of 60. */
  readonly max: number;
  readonly step: number;
}

/** What the timer of the unit accepts; without its control, what every timer does. */
export function timerLimits(unit: ClimateUnit): ClimateTimerLimits {
  const { max = 1440, step = 1 } = controlOf(unit, 'offTimer') ?? {};
  return { max, step };
}

export function controlOf(unit: ClimateUnit | undefined, id: string): ClimateControl | undefined {
  return unit?.controls?.find((control) => control.id === id);
}

const KINDS = ['switch', 'choice', 'range', 'timer', 'info'];
/** What the page already draws: the ring, the modes, the pill, the power button and the wind. */
const DRAWN = ['power', 'mode', 'target', 'fan'];
/** The places that stay in sight; the groups of the sheet "Mais" are the others, in this order. */
const IN_SIGHT = ['main', 'air'];
const PLACES = ['comfort', 'time', 'info'];

/** The functions with a quick key on the page, in the order of the row. */
const QUICK = [
  'swingVertical',
  'swingHorizontal',
  'energySaving',
  'sleep',
  'offTimer',
  'displayLight',
] as const;
export type ClimateQuickId = (typeof QUICK)[number];
export type ClimateQuickControl = ClimateControl & { readonly id: ClimateQuickId };
const hasKey = (control: ClimateControl): control is ClimateQuickControl =>
  QUICK.includes(control.id as ClimateQuickId) && ['switch', 'timer'].includes(control.kind);

/** Only what the unit has, whether it takes it now or not. */
export function quickControls({ controls = [] }: ClimateUnit): readonly ClimateQuickControl[] {
  return controls.filter(hasKey).sort((a, b) => QUICK.indexOf(a.id) - QUICK.indexOf(b.id));
}

/** The controls that have no place of their own yet, below the wind. */
export function controlsInSight({ controls = [] }: ClimateUnit): readonly ClimateControl[] {
  return controls.filter(
    (control) =>
      IN_SIGHT.includes(control.place) &&
      KINDS.includes(control.kind) &&
      !DRAWN.includes(control.id) &&
      !hasKey(control),
  );
}

/** The groups of the sheet "Mais"; none when the unit has nothing to put in it. */
export function controlsInMore({
  controls = [],
}: ClimateUnit): readonly (readonly ClimateControl[])[] {
  const rest = controls.filter(
    (control) =>
      !IN_SIGHT.includes(control.place) && KINDS.includes(control.kind) && !hasKey(control),
  );
  return [
    ...PLACES.map((name) => rest.filter(({ place }) => place === name)),
    rest.filter(({ place }) => !PLACES.includes(place)),
  ].filter((group) => group.length > 0);
}

/** The narrowest place of a sliding switch, in a sheet of a phone with 360 px. */
const SLIDE_WIDTH = 246;

/** Whether the options stand side by side in one line, each one a target for the finger with its word whole. */
export function fitsOneLine(options: readonly ClimateOption[]): boolean {
  const longest = Math.max(0, ...options.map(({ label }) => label.length));
  return options.length * Math.max(44, longest * 9 + 8) <= SLIDE_WIDTH;
}

/** The limits of the degrees in the present mode, or `null` when it accepts no temperature. */
export function limitsOf({ can: { min, max, step } }: ClimateUnit): ClimateLimits | null {
  return min === null || max === null || step === null ? null : { min, max, step };
}

/** Nearest value the unit accepts: inside its limits and on its step. */
export function fitTarget(value: number, { min, max, step }: ClimateLimits): number {
  const steps = step > 0 ? Math.round((value - min) / step) * step : value - min;
  return Math.min(max, Math.max(min, Math.round((min + steps) * 100) / 100));
}

/** Where a change of the degrees starts from; a unit that does not tell its target starts from the air of the room. */
export function baseTarget({ state }: ClimateUnit, limits: ClimateLimits): number {
  return state.target ?? fitTarget(state.current ?? limits.min, limits);
}

/** One degree up or down, on the step of the unit. */
export function nudgedTarget(unit: ClimateUnit, limits: ClimateLimits, direction: 1 | -1): number {
  return fitTarget(baseTarget(unit, limits) + direction * Math.max(1, limits.step), limits);
}
