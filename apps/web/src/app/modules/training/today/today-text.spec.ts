import type { LoadSuggestion } from '../domain/progress/suggest-load';
import type { SetIssueCode } from '../domain/session/session-model';
import {
  ageLabel,
  awaitingSetsText,
  clockText,
  liveRoutineName,
  repsRangeText,
  routineSummary,
  setIssueText,
  setText,
  setsText,
  shortDayLabel,
  suggestionReasonText,
  suggestionText,
  weekRangeLabel,
} from './today-text';

const HOUR = 3_600_000;

const set = (weightKg: number | null, reps: number | null, durationS: number | null = null) => ({
  weightKg,
  reps,
  durationS,
});

const suggestion = (weightKg: number | null, repsFrom: number, repsTo: number) =>
  ({ weightKg, repsFrom, repsTo }) as LoadSuggestion;

describe('repsRangeText', () => {
  it('writes one number when the range has a single value, both ends otherwise', () => {
    expect(repsRangeText(10, 10)).toBe('10');
    expect(repsRangeText(6, 10)).toBe('6–10');
  });
});

describe('clockText', () => {
  it('shows zero for no time left or time already past', () => {
    expect(clockText(0)).toBe('0:00');
    expect(clockText(-5_000)).toBe('0:00');
  });

  it('rounds the remaining time up to the next second and pads the seconds', () => {
    expect(clockText(1)).toBe('0:01');
    expect(clockText(59_001)).toBe('1:00');
    expect(clockText(72_000)).toBe('1:12');
  });
});

describe('setText', () => {
  it('shows a dash when the set has nothing to read', () => {
    expect(setText(set(null, null), 'weight_reps')).toBe('—');
    expect(setText(set(null, null), 'reps_only')).toBe('—');
    expect(setText(set(null, null), 'time')).toBe('—');
  });

  it('writes load and repetitions, or the half that exists', () => {
    expect(setText(set(42.5, 8), 'weight_reps')).toBe('42,5 kg × 8');
    expect(setText(set(40, null), 'weight_reps')).toBe('40 kg');
    expect(setText(set(null, 8), 'weight_reps')).toBe('— × 8');
  });

  it('writes only what the record type measures', () => {
    expect(setText(set(20, 12), 'reps_only')).toBe('× 12');
    expect(setText(set(null, null, 45), 'time')).toBe('45 s');
    expect(setText(set(null, null, 90), 'time')).toBe('1 min 30 s');
  });

  it('keeps at most two decimals of the load', () => {
    expect(setText(set(12.346, 1), 'weight_reps')).toBe('12,35 kg × 1');
  });
});

describe('suggestionText', () => {
  it('is empty without a load', () => {
    expect(suggestionText(suggestion(null, 6, 8))).toBe('');
  });

  it('joins the load with the repetitions range', () => {
    expect(suggestionText(suggestion(42.5, 6, 8))).toBe('42,5 kg × 6–8');
    expect(suggestionText(suggestion(40, 10, 10))).toBe('40 kg × 10');
  });
});

describe('suggestionReasonText', () => {
  it('has no sentence without history', () => {
    expect(suggestionReasonText('no-history')).toBe('');
  });

  it.each([
    ['top-of-range', 'Fechou o topo da faixa: sobe um degrau de carga.'],
    ['rir-too-high', 'Fechou o topo, mas o esforço foi leve: a carga fica.'],
    ['within-range', 'Dentro da faixa, sem fechar o topo: a carga fica.'],
    ['below-floor', 'Abaixo da faixa: a carga fica até as repetições voltarem.'],
  ] as const)('explains %s', (reason, text) => {
    expect(suggestionReasonText(reason)).toBe(text);
  });
});

describe('setIssueText', () => {
  it.each([
    ['weight-required', 'Informe a carga para concluir a série.'],
    ['reps-required', 'Informe as repetições para concluir a série.'],
    ['duration-required', 'Informe a duração para concluir a série.'],
    ['weight-range', 'A carga precisa estar entre 0 e 99.999 kg, com até duas casas.'],
    ['reps-range', 'As repetições precisam estar entre 0 e 999.'],
    ['duration-range', 'A duração precisa ter no máximo 24 horas.'],
    ['note-length', 'A anotação passa de 300 caracteres.'],
  ] as const)('explains %s', (code, text) => {
    expect(setIssueText(code)).toBe(text);
  });

  it('falls back to a general sentence for a code without its own', () => {
    expect(setIssueText('unknown' as SetIssueCode)).toBe('Confira os valores da série.');
  });
});

describe('day labels', () => {
  it('writes the short day without dots and with a capital letter', () => {
    expect(shortDayLabel(new Date(2026, 9, 20, 12).getTime())).toBe('Ter, 20 de out');
  });

  it('names the month once when the week stays in it', () => {
    expect(weekRangeLabel('2026-10-19', '2026-10-25')).toBe('19 a 25 de outubro');
  });

  it('names both months when the week crosses them', () => {
    expect(weekRangeLabel('2026-09-28', '2026-10-04')).toBe('28 de setembro a 4 de outubro');
  });
});

describe('routineSummary', () => {
  it('uses the plural for an empty routine and leaves out an unknown duration', () => {
    expect(routineSummary({ exercises: 0, sets: 0, minutes: null })).toBe(
      '0 exercícios · 0 séries',
    );
  });

  it('uses the singular for one exercise and one set', () => {
    expect(routineSummary({ exercises: 1, sets: 1, minutes: 5 })).toBe(
      '1 exercício · 1 série · cerca de 5\u00a0min',
    );
  });

  it('uses the plural for several', () => {
    expect(routineSummary({ exercises: 5, sets: 16, minutes: 55 })).toBe(
      '5 exercícios · 16 séries · cerca de 55\u00a0min',
    );
  });
});

describe('liveRoutineName', () => {
  it('keeps a name without detail, the empty one included', () => {
    expect(liveRoutineName('')).toBe('');
    expect(liveRoutineName('Treino A')).toBe('Treino A');
  });

  it('shortens the detail after the separator', () => {
    expect(liveRoutineName('Treino A · Peito e Tríceps')).toBe('Treino A - peito tríceps');
  });
});

describe('counts of sets', () => {
  it('says nothing when no set awaits to be sent', () => {
    expect(awaitingSetsText(0)).toBeNull();
  });

  it('uses the singular for one set', () => {
    expect(awaitingSetsText(1)).toBe('1 série aguardando envio');
    expect(setsText(1)).toBe('1 série');
  });

  it('uses the plural for none or several', () => {
    expect(awaitingSetsText(3)).toBe('3 séries aguardando envio');
    expect(setsText(0)).toBe('0 séries');
    expect(setsText(3)).toBe('3 séries');
  });
});

describe('ageLabel', () => {
  it('does not count less than a whole hour', () => {
    expect(ageLabel(0)).toBe('há menos de 1 h');
    expect(ageLabel(HOUR - 1)).toBe('há menos de 1 h');
  });

  it('rounds hours down', () => {
    expect(ageLabel(HOUR)).toBe('há 1 h');
    expect(ageLabel(48 * HOUR - 1)).toBe('há 47 h');
  });

  it('counts whole days from two days on', () => {
    expect(ageLabel(48 * HOUR)).toBe('há 2 dias');
    expect(ageLabel(72 * HOUR - 1)).toBe('há 2 dias');
  });
});
