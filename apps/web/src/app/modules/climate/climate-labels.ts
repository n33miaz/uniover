import { ApiProblem, isPermissionDenied, problemOf } from '../../core/auth/api-problem';
import { describeWait } from '../../core/auth/countdown';
import type { TvPhase } from '../../shared/ui/status-phase';
import {
  timerAt,
  type ClimateControl,
  type ClimateFan,
  type ClimateMode,
  type ClimateOption,
  type ClimateUnit,
} from './climate-types';

/** The modes in the order of the screen. */
export const MODES: readonly { readonly id: ClimateMode; readonly label: string }[] = [
  { id: 'cool', label: $localize`:@@climate.mode.cool:Frio` },
  { id: 'heat', label: $localize`:@@climate.mode.heat:Quente` },
  { id: 'dry', label: $localize`:@@climate.mode.dry:Seco` },
  { id: 'fan', label: $localize`:@@climate.mode.fan:Vento` },
  { id: 'auto', label: $localize`:@@climate.mode.auto:Auto` },
];

/** The four winds of the fixed fields, in the order of the screen. */
export const WINDS: readonly { readonly id: ClimateFan; readonly label: string }[] = [
  { id: 'auto', label: $localize`:@@climate.wind.auto:Auto` },
  { id: 'low', label: '1' },
  { id: 'medium', label: '2' },
  { id: 'high', label: '3' },
];

/** What a unit does now, in a word. Empty when it is on and does not tell its mode. */
export function stateLabel({ online, state }: ClimateUnit): string {
  if (!online) return $localize`:@@climate.state.offline:Sem conexão`;
  if (!state.power) return $localize`:@@climate.state.off:Desligado`;
  return MODES.find(({ id }) => id === state.mode)?.label ?? '';
}

/** The state dot of a unit. */
export function phaseOf({ online, state }: ClimateUnit): TvPhase {
  if (!online) return 'offline';
  return state.power ? 'connected' : 'sleeping';
}

const DEGREES = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

export function degrees(value: number): string {
  return DEGREES.format(value);
}

/** The words of the screen for the controls it knows; the others keep the one of the API. */
const CONTROLS: Readonly<Record<string, string>> = {
  fan: $localize`:@@climate.control.fan:Vento`,
  swingVertical: $localize`:@@climate.control.swing-vertical:Sobe e Desce`,
  swingHorizontal: $localize`:@@climate.control.swing-horizontal:De Lado a Lado`,
  energySaving: $localize`:@@climate.control.energy-saving:Econômico`,
  displayLight: $localize`:@@climate.control.display-light:Luz do Visor`,
  onTimer: $localize`:@@climate.control.on-timer:Ligar em`,
  offTimer: $localize`:@@climate.control.off-timer:Desligar em`,
  sleep: $localize`:@@climate.control.sleep:Dormir`,
};
/** The winds with a word; the others are numbers, which the API counts. */
const WIND_WORDS: Readonly<Record<string, string>> = {
  auto: $localize`:@@climate.wind.auto:Auto`,
  breeze: $localize`:@@climate.wind.breeze:Leve`,
};
export const NO_TIME = $localize`:@@climate.timer.none:Sem hora`;

export function controlLabel({ id, label }: ClimateControl): string {
  return CONTROLS[id] ?? label;
}

export function optionsOf({ id, options = [] }: ClimateControl): readonly ClimateOption[] {
  if (id !== 'fan') return options;
  return options.map((option) => ({ ...option, label: WIND_WORDS[option.id] ?? option.label }));
}

/** "30 min", "2 h", "1 h 30 min". */
export function duration(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) return $localize`:@@climate.duration.minutes:${rest}:minutes: min`;
  return rest === 0
    ? $localize`:@@climate.duration.hours:${hours}:hours: h`
    : $localize`:@@climate.duration.both:${hours}:hours: h ${rest}:minutes: min`;
}

/** The minutes left until `at`, never less than one. */
export function minutesLeft(at: Date, now: number): number {
  return Math.max(1, Math.round((at.getTime() - now) / 60_000));
}

const UNITS: Readonly<Record<string, string>> = { C: '°', '%': '%' };

/** What a control is worth now, in words. */
export function valueText(control: ClimateControl, unit: ClimateUnit, now: number): string {
  const { id, kind, value } = control;
  if (kind === 'timer') {
    const at = timerAt(unit, value, now);
    return at ? duration(minutesLeft(at, now)) : NO_TIME;
  }
  if (value === null) return '--';
  if (kind === 'choice')
    return optionsOf(control).find((option) => option.id === value)?.label ?? '--';
  if (typeof value === 'number')
    return degrees(value) + (control.unit ? (UNITS[control.unit] ?? ` ${control.unit}`) : '');
  if (typeof value === 'string') return value;
  if (value) return $localize`:@@climate.value.yes:Sim`;
  return id === 'fault'
    ? $localize`:@@climate.value.none:Nenhum`
    : $localize`:@@climate.value.no:Não`;
}

const NAMES = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

export function unitNames(units: readonly ClimateUnit[]): string {
  return NAMES.format(units.map(({ name }) => name));
}

/** The units that did not turn off, by name. */
export function stayedOnText(units: readonly ClimateUnit[]): string {
  const names = unitNames(units);
  return units.length === 1
    ? $localize`:@@climate.off.stayed-one:Não desligou: ${names}:names:.`
    : $localize`:@@climate.off.stayed-many:Não desligaram: ${names}:names:.`;
}

/** Why a request failed, in one sentence. */
export function failureText(error: unknown): string {
  const problem = problemOf(error) ?? new ApiProblem(-1, '', '');
  if (problem.isNetwork)
    return $localize`:@@climate.fail.network:Sem resposta do servidor. Confira a internet.`;
  if (problem.status === 429) {
    return problem.retryAfterSeconds === null
      ? $localize`:@@climate.fail.busy:Muitos pedidos seguidos. Espere um pouco e tente de novo.`
      : $localize`:@@climate.fail.busy-wait:Muitos pedidos seguidos. Tente de novo em ${describeWait(problem.retryAfterSeconds)}:wait:.`;
  }
  if (isPermissionDenied(problem))
    return $localize`:@@climate.fail.forbidden:Sua conta não pode fazer isso.`;
  switch (problem.kind) {
    case 'climate-unit-offline':
      return $localize`:@@climate.fail.offline:Este ar está sem conexão.`;
    case 'climate-not-supported':
      return $localize`:@@climate.fail.not-supported:Este ar não aceita esse ajuste.`;
    case 'climate-maker-failed':
      return $localize`:@@climate.fail.maker:A marca do ar não respondeu. Tente de novo.`;
    case 'climate-token-refused':
      return $localize`:@@climate.fail.token:A marca recusou este token. Confira se copiou tudo ou crie outro.`;
    default:
      return $localize`:@@climate.fail.other:Não deu certo. Tente de novo.`;
  }
}
