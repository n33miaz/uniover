import { ApiProblem, isPermissionDenied, problemOf } from '../../core/auth/api-problem';
import { describeWait } from '../../core/auth/countdown';
import type { TvPhase } from '../../shared/ui/status-phase';
import type { ClimateFan, ClimateMode, ClimateUnit } from './climate-types';

/** The modes in the order of the screen. */
export const MODES: readonly { readonly id: ClimateMode; readonly label: string }[] = [
  { id: 'cool', label: $localize`:@@climate.mode.cool:Frio` },
  { id: 'heat', label: $localize`:@@climate.mode.heat:Quente` },
  { id: 'dry', label: $localize`:@@climate.mode.dry:Seco` },
  { id: 'fan', label: $localize`:@@climate.mode.fan:Vento` },
  { id: 'auto', label: $localize`:@@climate.mode.auto:Auto` },
];

/** The winds in the order of the screen; `name` is what a screen reader says. */
export const WINDS: readonly {
  readonly id: ClimateFan;
  readonly label: string;
  readonly name: string;
}[] = [
  {
    id: 'auto',
    label: $localize`:@@climate.wind.auto:Auto`,
    name: $localize`:@@climate.wind.auto-name:Vento Auto`,
  },
  { id: 'low', label: '1', name: $localize`:@@climate.wind.low-name:Vento 1` },
  { id: 'medium', label: '2', name: $localize`:@@climate.wind.medium-name:Vento 2` },
  { id: 'high', label: '3', name: $localize`:@@climate.wind.high-name:Vento 3` },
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
