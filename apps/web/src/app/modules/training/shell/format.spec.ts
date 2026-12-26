import { formatDayMonth, formatDuration, formatKg } from './format';

describe('training shell format', () => {
  it('writes a whole load without decimals', () => {
    expect(formatKg(40)).toBe('40 kg');
  });

  it('rounds a fractional load to two decimals with a decimal comma', () => {
    expect(formatKg(42.556)).toBe('42,56 kg');
  });

  it('writes the local day and month with two digits each', () => {
    expect(formatDayMonth(new Date(2026, 2, 7).getTime())).toBe('07/03');
  });

  it('clamps a negative duration to zero', () => {
    expect(formatDuration(-5)).toBe('0 s');
  });

  it('rounds to whole seconds before splitting minutes', () => {
    expect(formatDuration(59.4)).toBe('59 s');
    expect(formatDuration(59.5)).toBe('1 min');
  });

  it('writes exact and mixed minutes', () => {
    expect(formatDuration(120)).toBe('2 min');
    expect(formatDuration(90)).toBe('1 min 30 s');
  });
});
