import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import type { TvPhase } from '../../shared/ui/status-phase';

/** Who takes a request to the robot: the app of this phone, or a PC of the account. */
export type VacuumWay = 'phone' | 'pc';

export interface VacuumUnit {
  readonly id: string;
  readonly name: string;
  /** What the robot said last, with what was asked and not answered yet on top; `null` until the first answer. */
  readonly controls: readonly UniOverVacuumControl[] | null;
  /** Why there is no state to show: a code of the app. */
  readonly failure: string | null;
  /** This phone has the robot; the others are only of the account. */
  readonly phone?: boolean;
  /** Who brought the state, or the failure, that is shown; absent until the first answer. */
  readonly way?: VacuumWay;
  /** Another account shares it: only a PC of the holder commands it, and nothing of the holder is offered. */
  readonly received?: boolean;
  /** The account that shares a received robot. */
  readonly sharedBy?: string | null;
  /** The first instant without the access to a received robot; absent when it has no end. */
  readonly until?: string | null;
}

/** One thing asked of a robot; an action has no `value`. */
export interface VacuumCommand {
  readonly control: string;
  readonly value?: boolean | string;
}

export function controlOf(
  unit: VacuumUnit | undefined,
  id: string,
): UniOverVacuumControl | undefined {
  return unit?.controls?.find((control) => control.id === id);
}

/** The state that a command leads to, among the ones the robot has. */
function leadsTo({ control, value }: VacuumCommand): string | null {
  if (control === 'dock') return 'returning';
  if (control !== 'cleaning') return null;
  return value ? 'cleaning' : 'paused';
}

/** The controls as the command should leave them. */
export function withCommand(
  controls: readonly UniOverVacuumControl[],
  command: VacuumCommand,
): readonly UniOverVacuumControl[] {
  const state = leadsTo(command);
  return controls.map((control) => {
    if (control.id === command.control && command.value !== undefined)
      return { ...control, value: command.value };
    if (control.id === 'cleaning' && command.control === 'dock')
      return { ...control, value: false };
    return control.id === 'state' && control.options?.some(({ id }) => id === state)
      ? { ...control, value: state }
      : control;
  });
}

/** What the page draws in places of its own: the ring, the main keys and the notice. */
const DRAWN = ['cleaning', 'dock', 'state', 'battery', 'error'];
const KINDS = ['switch', 'choice', 'info', 'action'];

function rest(unit: VacuumUnit | undefined): readonly UniOverVacuumControl[] {
  return (unit?.controls ?? []).filter(
    ({ id, kind }) => !DRAWN.includes(id) && KINDS.includes(kind),
  );
}

/** Suction and water, below the main keys. */
export const controlsInSight = (unit: VacuumUnit | undefined) =>
  rest(unit).filter(({ place }) => place === 'comfort');

/** The ones of the sheet "Mais". */
export const controlsInMore = (unit: VacuumUnit | undefined) =>
  rest(unit).filter(({ place }) => place !== 'comfort');

const NUMBER = new Intl.NumberFormat('pt-BR');

/** What a control is worth now, in words. */
export function valueText({ value, options, unit }: UniOverVacuumControl): string {
  if (options?.length) return options.find(({ id }) => id === value)?.label ?? '--';
  if (typeof value === 'number')
    return NUMBER.format(value) + (unit === '%' ? unit : unit ? ` ${unit}` : '');
  if (typeof value === 'boolean')
    return value ? $localize`:@@vacuum.value.yes:Sim` : $localize`:@@vacuum.value.no:Não`;
  return value ?? '--';
}

export function stateText(unit: VacuumUnit): string {
  if (unit.failure) return $localize`:@@vacuum.state.offline:Sem conexão`;
  const state = controlOf(unit, 'state');
  return state?.value == null
    ? $localize`:@@vacuum.state.unknown:Estado Não Informado`
    : valueText(state);
}

/** From 0 to 100; `null` when the robot does not tell it. */
export function batteryOf(unit: VacuumUnit): number | null {
  const value = controlOf(unit, 'battery')?.value;
  return typeof value === 'number' ? Math.min(100, Math.max(0, value)) : null;
}

/** The error of the robot in words, or `null` without one. */
export function errorOf(unit: VacuumUnit | undefined): string | null {
  const error = controlOf(unit, 'error');
  return error?.value == null || error.value === 'none' ? null : valueText(error);
}

export function phaseOf(unit: VacuumUnit): TvPhase {
  if (unit.failure) return 'offline';
  if (!unit.controls) return 'connecting';
  return errorOf(unit) ? 'attention' : 'connected';
}

/** The robots with a name each: the app names them by the model, and two may be the same. */
export function named<T extends { readonly name?: string | null }>(
  refs: readonly T[],
  nameless: string,
): readonly (T & { readonly name: string })[] {
  const seen = new Map<string, number>();
  return refs.map((ref) => {
    if (!ref.name) return { ...ref, name: nameless };
    const count = (seen.get(ref.name) ?? 0) + 1;
    seen.set(ref.name, count);
    return { ...ref, name: count === 1 ? ref.name : `${ref.name} (${count})` };
  });
}
