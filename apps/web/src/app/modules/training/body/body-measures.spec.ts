import { fatMethodLabel, readMeasures } from './body-measures';
import { formatCm, formatMm } from './body-text';

describe('body measures', () => {
  it('keeps the record sheet order and leaves never measured fields empty', () => {
    const measures = readMeasures({});

    expect(measures.map((measure) => measure.key).slice(0, 3)).toEqual([
      'waistCm',
      'chestCm',
      'abdomenCm',
    ]);
    expect(measures).toHaveLength(18);
    expect(measures.every((measure) => measure.value === null && measure.date === '')).toBe(true);
  });

  it('formats circumferences in cm and skinfolds in mm with their dates', () => {
    const measures = readMeasures({
      chestCm: { value: 98, measuredOn: '2026-10-01' },
      thighSkinfoldMm: { value: 8, measuredOn: '2026-10-02' },
    });

    expect(measures.filter((measure) => measure.value !== null)).toEqual([
      { key: 'chestCm', label: 'Tórax', value: formatCm(98), date: '2026-10-01' },
      { key: 'thighSkinfoldMm', label: 'Dobra da Coxa', value: formatMm(8), date: '2026-10-02' },
    ]);
  });

  it('names the body fat method and falls back to the informed one', () => {
    expect(fatMethodLabel('navy')).toBe('Marinha');
    expect(fatMethodLabel('bioimpedance')).toBe('Bioimpedância');
    expect(fatMethodLabel('manual')).toBe('Informado por você');
    expect(fatMethodLabel(null)).toBe('Informado por você');
  });
});
