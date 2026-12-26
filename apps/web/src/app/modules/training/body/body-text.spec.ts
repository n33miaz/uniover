import {
  formatBytes,
  formatCm,
  formatFactor,
  formatFullDate,
  formatKcalNumber,
  formatMm,
  formatPercent,
  formatWeight,
  parseDecimal,
  toFieldText,
} from './body-text';

const NBSP = String.fromCharCode(0xa0);
const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

/** O dia curto e a variação com sinal são os de progress-text.ts e estão em progress-text.spec.ts. */
describe('números do corpo (pt-BR)', () => {
  it.each([
    [formatWeight, 'kg'],
    [formatPercent, '%'],
    [formatCm, 'cm'],
    [formatMm, 'mm'],
  ])('escreve sempre uma casa, com a unidade presa ao número (%#)', (format, unit) => {
    expect(format(86)).toBe(`86,0${NBSP}${unit}`);
    expect(format(16.94)).toBe(`16,9${NBSP}${unit}`);
    expect(format(16.96)).toBe(`17,0${NBSP}${unit}`);
  });

  it('escreve quilocalorias sem casa decimal e com o ponto do milhar', () => {
    expect(formatKcalNumber(2399.6)).toBe('2.400');
  });

  it('escreve o fator de atividade com duas a três casas', () => {
    expect([1.5, 1.55, 1.375, 1.37549].map(formatFactor)).toEqual([
      '1,50',
      '1,55',
      '1,375',
      '1,375',
    ]);
  });

  it('o texto do campo volta a ser o mesmo número', () => {
    expect(toFieldText(82)).toBe('82,0');
    expect(parseDecimal(toFieldText(82.4))).toBe(82.4);
  });
});

describe('datas do corpo', () => {
  it('escreve a data completa sem trocar de dia', () => {
    expect(formatFullDate('2026-01-01')).toBe('01/01/2026');
    expect(formatFullDate('2026-12-31')).toBe('31/12/2026');
    expect(formatFullDate('2028-02-29')).toBe('29/02/2028');
  });
});

describe('formatBytes', () => {
  it.each([
    [0, `1${NBSP}KB`],
    [1.5 * KB, `2${NBSP}KB`],
    [1000 * KB, `1.000${NBSP}KB`],
    [MB, `1${NBSP}MB`],
    [2.44 * MB, `2,4${NBSP}MB`],
    [GB, `1${NBSP}GB`],
    [1.25 * GB, `1,3${NBSP}GB`],
  ])('%d bytes', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });
});

describe('parseDecimal', () => {
  it.each([
    ['82,4', 82.4],
    ['82.4', 82.4],
    [' 82 , 4 ', 82.4],
    ['0', 0],
    ['007', 7],
  ])('lê "%s"', (text, expected) => {
    expect(parseDecimal(text)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    'abc',
    '82kg',
    '1.234,5',
    '1,2,3',
    ',5',
    '5,',
    '-3',
    '+3',
    '1e3',
    '9'.repeat(400),
  ])('recusa "%s"', (text) => {
    expect(parseDecimal(text)).toBeNull();
  });
});
