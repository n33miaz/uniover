import { ApiProblem, isPermissionDenied, problemOf } from '../../core/auth/api-problem';
import { describeWait } from '../../core/auth/countdown';
import type { TvPhase } from '../../shared/ui/status-phase';
import {
  controlOf,
  limitsOf,
  timerAt,
  type ClimateControl,
  type ClimateFan,
  type ClimateMode,
  type ClimateOption,
  type ClimateQuickControl,
  type ClimateQuickId,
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

/** A unit in the row of all of them, for the screen reader: its name, what it does and the degrees the row shows. */
export function unitLabel(unit: ClimateUnit, target: number | null): string {
  const told =
    target === null ? '' : $localize`:@@climate.dial.value:${degrees(target)}:degrees: graus`;
  return [unit.name, stateLabel(unit), told].filter(Boolean).join(', ');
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

/** The hours a timer offers: whole ones, which every unit takes. */
const HOURS = [1, 2, 4, 6, 8, 12, 24];
/** The option that clears a timer. */
export const CLEAR = '';

/** The minutes of a timer as options, after the one that clears it. */
export function hoursOf({ max = 1440 }: ClimateControl): readonly ClimateOption[] {
  return [
    { id: CLEAR, label: NO_TIME },
    ...HOURS.map((hours) => hours * 60)
      .filter((minutes) => minutes <= max)
      .map((minutes) => ({ id: String(minutes), label: duration(minutes) })),
  ];
}

/** The short word of a quick key, always a part of its whole name, which the screen reader says. */
const QUICK_WORDS: Readonly<Record<ClimateQuickId, string>> = {
  swingVertical: $localize`:@@climate.quick.swing-vertical:Sobe`,
  swingHorizontal: $localize`:@@climate.quick.swing-horizontal:Lado`,
  energySaving: $localize`:@@climate.quick.energy-saving:Eco`,
  sleep: $localize`:@@climate.quick.sleep:Dormir`,
  offTimer: $localize`:@@climate.quick.off-timer:Timer`,
  displayLight: $localize`:@@climate.quick.display-light:Visor`,
};

/** The whole names that are not the ones of the rows, so the word of the key is in them. */
const QUICK_NAMES: Readonly<Partial<Record<ClimateQuickId, string>>> = {
  energySaving: $localize`:@@climate.quick.energy-saving.name:Econômico, modo Eco`,
  offTimer: $localize`:@@climate.quick.off-timer.name:Timer para desligar`,
};

/** The word of a quick key and its whole name; a timer that is set shows the time left, in the shortest way. */
export function quickTexts(control: ClimateQuickControl, unit: ClimateUnit, now: number) {
  const name = QUICK_NAMES[control.id] ?? controlLabel(control);
  const at = control.kind === 'timer' ? timerAt(unit, control.value, now) : null;
  if (!at) return { word: QUICK_WORDS[control.id], name, set: false };
  const minutes = minutesLeft(at, now);
  const rest = minutes % 60;
  const word =
    minutes < 60 || rest === 0
      ? duration(minutes)
      : $localize`:@@climate.quick.time:${Math.floor(minutes / 60)}:hours:h${String(rest).padStart(2, '0')}:minutes:`;
  return { word, name: `${name} ${word}`, set: true };
}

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

/** The air of the room in one line: only what the unit tells and the ring does not show. Empty with nothing to say. */
export function roomText(unit: ClimateUnit, now: number): string {
  const { current, target } = unit.state;
  const parts: string[] = [];
  if (current !== null && (target !== null || limitsOf(unit)))
    parts.push($localize`:@@climate.room.degrees:Ambiente ${degrees(current)}:degrees:°`);
  for (const id of ['humidity', 'filterLeft']) {
    const control = controlOf(unit, id);
    if (typeof control?.value === 'number')
      parts.push(`${controlLabel(control)} ${valueText(control, unit, now)}`);
  }
  return parts.join(' · ');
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
    case 'climate-terms-pending':
      return $localize`:@@climate.fail.terms:Falta aceitar os termos no aplicativo da marca. Aceite e tente de novo.`;
    default:
      return $localize`:@@climate.fail.other:Não deu certo. Tente de novo.`;
  }
}
