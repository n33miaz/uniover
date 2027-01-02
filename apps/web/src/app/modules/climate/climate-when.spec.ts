import { dayField, fitMinutes, leftText, pickDay, pickHours, whenText } from './climate-when';

/** A Saturday, 20:30 in the time zone of the device. */
const NOW = new Date(2027, 0, 2, 20, 30).getTime();
const DAY = { max: 1440, step: 1 };
const WHOLE = { max: 720, step: 60 };
const plain = (text: string | undefined) => text?.replaceAll('\u00a0', ' ');

describe('climate times', () => {
  it.each([
    [new Date(2027, 0, 2, 23, 30), 'hoje às 23:30'],
    [new Date(2027, 0, 3, 1, 0), 'amanhã à 1:00'],
    [new Date(2027, 0, 3, 0, 1), 'amanhã às 0:01'],
    [new Date(2027, 0, 3, 0, 0), 'à meia-noite de hoje para amanhã'],
    [new Date(2027, 0, 4, 7, 5), 'segunda, 4 de janeiro, às 7:05'],
    [new Date(2027, 0, 9, 7, 0), 'sábado, 9 de janeiro, às 7:00'],
    [new Date(2027, 0, 9, 0, 0), 'à meia-noite de sexta para sábado, 9 de janeiro'],
  ])('says %s as "%s"', (at, words) => {
    expect(plain(whenText(at, NOW))).toBe(words);
  });

  it('says how long is left', () => {
    expect(leftText(new Date(NOW + 90 * 60_000), NOW)).toBe('em 1 h 30 min');
  });

  it.each(['0', '-1', '1.5', '', ' ', 'x', '25'])('refuses "%s" hours', (text) => {
    expect(pickHours(text, NOW, DAY)).toEqual({ problem: 'Use de 1 a 24 horas.' });
  });

  it('counts the hours inside the limit of the unit', () => {
    expect(pickHours('24', NOW, DAY).at).toEqual(new Date(2027, 0, 3, 20, 30));
    expect(pickHours('13', NOW, WHOLE).problem).toBe('Use de 1 a 12 horas.');
  });

  it.each([
    ['2027-01-02', '20:29', 'Essa hora já passou. Escolha outra.'],
    ['2027-01-02', '20:30', 'Essa hora já passou. Escolha outra.'],
    ['', '20:40', 'Escolha o dia e a hora.'],
    ['2027-01-03', '', 'Escolha o dia e a hora.'],
    ['2027-01-03', '20:31', 'Este ar aceita até amanhã às 20:30.'],
  ])('refuses %s %s', (day, time, problem) => {
    expect(plain(pickDay(day, time, NOW, DAY).problem)).toBe(problem);
  });

  it('reads the day and the hour in the time zone of the device', () => {
    expect(pickDay('2027-01-03', '00:00', NOW, DAY).at).toEqual(new Date(2027, 0, 3));
    expect(dayField(NOW)).toBe('2027-01-02');
  });

  it('tells the real time of a unit that only counts whole hours', () => {
    expect(pickDay('2027-01-03', '00:00', NOW, WHOLE).at).toEqual(new Date(2027, 0, 3, 0, 30));
    expect([10, 89, 91, 800].map((minutes) => fitMinutes(minutes, WHOLE))).toEqual([
      60, 60, 120, 720,
    ]);
  });
});
