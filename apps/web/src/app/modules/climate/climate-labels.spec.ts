import { ApiProblem } from '../../core/auth/api-problem';
import {
  NO_TIME,
  controlLabel,
  degrees,
  duration,
  failureText,
  minutesLeft,
  optionsOf,
  phaseOf,
  stateLabel,
  stayedOnText,
  unitNames,
  valueText,
} from './climate-labels';
import type { ClimateControl, ClimateUnit } from './climate-types';

const NOW = Date.parse('2026-01-01T12:00:00Z');

function makeUnit(overrides: Partial<ClimateUnit> = {}): ClimateUnit {
  return {
    id: 'room',
    name: 'Sala',
    online: true,
    state: {
      power: true,
      mode: 'cool',
      target: 22,
      current: 24,
      fan: 'auto',
      offInMinutes: null,
      readAt: new Date(NOW).toISOString(),
    },
    can: { modes: ['cool'], fan: ['auto'], min: 16, max: 30, step: 1, offTimer: true },
    ...overrides,
  };
}

function makeControl(overrides: Partial<ClimateControl> = {}): ClimateControl {
  return {
    id: 'temperature',
    kind: 'range',
    place: 'air',
    label: 'Temperatura',
    value: 20,
    ...overrides,
  };
}

describe('climate labels', () => {
  it.each([
    [1, '1 min'],
    [59, '59 min'],
    [60, '1 h'],
    [120, '2 h'],
    [61, '1 h 1 min'],
    [150, '2 h 30 min'],
  ])('formats %i minutes as %s', (minutes, text) => {
    expect(duration(minutes)).toBe(text);
  });

  it('rounds minutes left and clamps future timers to at least one minute', () => {
    expect(minutesLeft(new Date(NOW + 10_000), NOW)).toBe(1);
    expect(minutesLeft(new Date(NOW + 89_000), NOW)).toBe(1);
    expect(minutesLeft(new Date(NOW + 90_000), NOW)).toBe(2);
  });

  it('formats timer values with and without a future target', () => {
    const unit = makeUnit();
    expect(valueText(makeControl({ id: 'offTimer', kind: 'timer', value: 90 }), unit, NOW)).toBe(
      '1 h 30 min',
    );
    expect(valueText(makeControl({ id: 'offTimer', kind: 'timer', value: 2 }), unit, NOW)).toBe(
      '2 min',
    );
    expect(valueText(makeControl({ id: 'offTimer', kind: 'timer', value: 0 }), unit, NOW)).toBe(
      NO_TIME,
    );
    expect(valueText(makeControl({ id: 'offTimer', kind: 'timer', value: null }), unit, NOW)).toBe(
      NO_TIME,
    );
  });

  it.each([
    [30_000, '3 min'],
    [30_001, '2 min'],
    [179_999, '1 min'],
    [180_000, NO_TIME],
    [180_001, NO_TIME],
  ])('labels a 3 minute timer %i ms after the reading as %s', (elapsed, text) => {
    const timer = makeControl({ id: 'offTimer', kind: 'timer', value: 3 });
    expect(valueText(timer, makeUnit(), NOW + elapsed)).toBe(text);
  });

  it('formats null, choices, numbers, strings, and booleans', () => {
    const unit = makeUnit();
    expect(valueText(makeControl({ value: null }), unit, NOW)).toBe('--');
    const choice = makeControl({
      kind: 'choice',
      value: 'breeze',
      options: [{ id: 'breeze', label: 'Level 1' }],
    });
    expect(valueText(choice, unit, NOW)).toBe('Level 1');
    expect(valueText({ ...choice, value: 'missing' }, unit, NOW)).toBe('--');
    expect(valueText(makeControl({ value: 21.5, unit: 'C' }), unit, NOW)).toBe('21,5°');
    expect(valueText(makeControl({ value: 50, unit: '%' }), unit, NOW)).toBe('50%');
    expect(valueText(makeControl({ value: 3, unit: 'steps' }), unit, NOW)).toBe('3 steps');
    expect(valueText(makeControl({ value: 3 }), unit, NOW)).toBe('3');
    expect(valueText(makeControl({ value: 'ready' }), unit, NOW)).toBe('ready');
    expect(valueText(makeControl({ value: true }), unit, NOW)).toBe('Sim');
    expect(valueText(makeControl({ id: 'fault', value: false }), unit, NOW)).toBe('Nenhum');
    expect(valueText(makeControl({ id: 'power', value: false }), unit, NOW)).toBe('Não');
  });

  it('joins unit names and uses singular or plural stayed-on wording', () => {
    const sala = makeUnit();
    const quarto = makeUnit({ id: 'bedroom', name: 'Quarto' });
    expect(unitNames([])).toBe('');
    expect(unitNames([sala])).toBe('Sala');
    expect(unitNames([sala, quarto])).toBe('Sala e Quarto');
    expect(stayedOnText([sala])).toBe('Não desligou: Sala.');
    expect(stayedOnText([sala, quarto])).toBe('Não desligaram: Sala e Quarto.');
  });

  it.each([
    [new ApiProblem(0, 'network', 'offline'), 'Sem resposta do servidor. Confira a internet.'],
    [
      new ApiProblem(429, 'rate-limited', 'busy'),
      'Muitos pedidos seguidos. Espere um pouco e tente de novo.',
    ],
    [
      new ApiProblem(429, 'rate-limited', 'busy', null, null, 40),
      'Muitos pedidos seguidos. Tente de novo em 40 segundos.',
    ],
    [new ApiProblem(403, 'forbidden', 'denied'), 'Sua conta não pode fazer isso.'],
    [new ApiProblem(409, 'climate-unit-offline', 'offline'), 'Este ar está sem conexão.'],
    [
      new ApiProblem(422, 'climate-not-supported', 'unsupported'),
      'Este ar não aceita esse ajuste.',
    ],
    [
      new ApiProblem(502, 'climate-maker-failed', 'maker'),
      'A marca do ar não respondeu. Tente de novo.',
    ],
    [
      new ApiProblem(401, 'climate-token-refused', 'token'),
      'A marca recusou este token. Confira se copiou tudo ou crie outro.',
    ],
    [
      new ApiProblem(422, 'climate-terms-pending', 'terms'),
      'Falta aceitar os termos no aplicativo da marca. Aceite e tente de novo.',
    ],
    [new ApiProblem(500, 'other', 'other'), 'Não deu certo. Tente de novo.'],
    [new Error('unknown'), 'Não deu certo. Tente de novo.'],
  ])('explains failure %s', (error, text) => {
    expect(failureText(error)).toBe(text);
  });

  it('labels degrees, state, phase, controls, and options', () => {
    expect(degrees(21.5)).toBe('21,5');
    expect(stateLabel(makeUnit())).toBe('Frio');
    expect(stateLabel(makeUnit({ online: false }))).toBe('Sem conexão');
    expect(stateLabel(makeUnit({ state: { ...makeUnit().state, power: false } }))).toBe(
      'Desligado',
    );
    expect(stateLabel(makeUnit({ state: { ...makeUnit().state, mode: null } }))).toBe('');
    expect(phaseOf(makeUnit())).toBe('connected');
    expect(phaseOf(makeUnit({ online: false }))).toBe('offline');
    expect(phaseOf(makeUnit({ state: { ...makeUnit().state, power: false } }))).toBe('sleeping');
    expect(controlLabel(makeControl({ id: 'fan', label: 'Fan speed' }))).toBe('Vento');
    expect(controlLabel(makeControl({ id: 'custom', label: 'Custom' }))).toBe('Custom');
    const fan = makeControl({
      id: 'fan',
      options: [
        { id: 'auto', label: 'Automatic' },
        { id: 'low', label: 'Low' },
        { id: 'breeze', label: 'Breeze' },
      ],
    });
    expect(optionsOf(fan)).toEqual([
      { id: 'auto', label: 'Auto' },
      { id: 'low', label: 'Low' },
      { id: 'breeze', label: 'Leve' },
    ]);
    expect(optionsOf(makeControl({ options: undefined }))).toEqual([]);
  });
});
