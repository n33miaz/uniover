import {
  WEEK,
  dayRuleText,
  draftOf,
  durationText,
  limitsOf,
  limitsProblem,
  limitsText,
  sameEveryDay,
  withMinutes,
} from './usage-limits';

const everyDay = (rule: object) => WEEK.map((day) => ({ day, ...rule }));

describe('usage limits', () => {
  it.each([
    [0, '0 min'],
    [45, '45 min'],
    [60, '1 h'],
    [90, '1 h 30 min'],
    [120, '2 h'],
  ])('writes %i minutes as %s', (minutes, text) => {
    expect(durationText(minutes)).toBe(text);
  });

  it('says in one line what is in force', () => {
    expect(limitsText([])).toBe('Sem limite');
    expect(limitsText(everyDay({ minutes: 120, hours: [] }))).toBe('2 h por dia');
    expect(limitsText(everyDay({ minutes: 120, hours: [{ from: '08:00', to: '22:00' }] }))).toBe(
      '2 h por dia, das 8h às 22h',
    );
    expect(
      limitsText(
        everyDay({
          minutes: null,
          hours: [
            { from: '08:00', to: '11:30' },
            { from: '14:00', to: '24:00' },
          ],
        }),
      ),
    ).toBe('Das 8h às 11h30 e das 14h às 24h');
    expect(limitsText(everyDay({ minutes: 0, hours: [] }))).toBe('Fechado');
  });

  it('joins the days that have the same rule', () => {
    const limits = WEEK.map((day) => ({
      day,
      minutes: day === 'saturday' || day === 'sunday' ? 180 : 60,
    }));
    expect(limitsText(limits)).toBe('Seg a sex: 1 h. Sáb e dom: 3 h');
    expect(
      limitsText([
        { day: 'monday', minutes: 60 },
        { day: 'wednesday', minutes: 60 },
      ]),
    ).toBe('Seg e qua: 1 h. Ter e qui a dom: sem limite');
  });

  it('reads the numbers of the contract even when they come as text', () => {
    expect(draftOf([{ day: 'monday', minutes: '30' }])['monday'].minutes).toBe(30);
  });

  it('goes to the form and back without losing anything, leaving out the days with no limit', () => {
    const limits = [
      { day: 'monday', minutes: 60, hours: [{ from: '08:00', to: '24:00' }] },
      { day: 'friday', minutes: null, hours: [{ from: '09:00', to: '10:00' }] },
    ];
    expect(limitsOf(draftOf(limits))).toEqual(limits);
    expect(limitsOf(draftOf([]))).toEqual([]);
  });

  it('knows when every day has the same rule', () => {
    expect(sameEveryDay(draftOf([]))).toBe(true);
    expect(sameEveryDay(draftOf(everyDay({ minutes: 60 })))).toBe(true);
    expect(sameEveryDay(draftOf([{ day: 'monday', minutes: 60 }]))).toBe(false);
  });

  it('a ready choice changes the minutes of every day and keeps the hours', () => {
    const draft = draftOf([{ day: 'monday', hours: [{ from: '08:00', to: '12:00' }] }]);
    const next = withMinutes(draft, 60);
    expect(WEEK.every((day) => next[day].minutes === 60)).toBe(true);
    expect(next['monday'].hours).toHaveLength(1);
  });

  it('finds what the server would refuse', () => {
    const withDay = (rule: object) => draftOf([{ day: 'monday', ...rule }]);
    expect(limitsProblem(withDay({ minutes: 60 }))).toBeNull();
    expect(limitsProblem(withDay({ minutes: 1441 }))).toContain('1440');
    expect(limitsProblem(withDay({ minutes: 1.5 }))).toContain('1440');
    const hours = (...list: [string, string][]) =>
      withDay({ hours: list.map(([from, to]) => ({ from, to })) });
    expect(limitsProblem(hours(['08:00', '24:00']))).toBeNull();
    expect(limitsProblem(hours(['22:00', '08:00']))).toContain('termina');
    expect(limitsProblem(hours(['', '08:00']))).toContain('Preencha');
    expect(limitsProblem(hours(['08:00', '12:00'], ['11:00', '13:00']))).toContain('cruzam');
  });

  it('accepts a range that starts when the previous one ends', () => {
    const draft = draftOf([
      {
        day: 'monday',
        hours: [
          { from: '08:00', to: '12:00' },
          { from: '12:00', to: '13:00' },
        ],
      },
    ]);
    expect(limitsProblem(draft)).toBeNull();
  });

  it('describes one day', () => {
    expect(dayRuleText({ minutes: null, hours: [] })).toBe('sem limite');
    expect(dayRuleText({ minutes: 30, hours: [{ from: '18:00', to: '20:00' }] })).toBe(
      '30 min, das 18h às 20h',
    );
  });
});
