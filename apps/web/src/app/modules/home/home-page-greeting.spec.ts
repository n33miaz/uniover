import { dayPartFor, firstNameOf, greetingFor } from './home-page';

describe('firstNameOf', () => {
  it.each([
    ['Neemias Cormino Manso', 'Neemias'],
    ['  Ana   Paula ', 'Ana'],
    ['Raphael', 'Raphael'],
    ['', null],
    ['   ', null],
    [null, null],
  ])('%j gives %j', (name, expected) => expect(firstNameOf(name)).toBe(expected));
});

describe('greetingFor', () => {
  it.each([
    [5, 'Bom dia'],
    [11, 'Bom dia'],
    [12, 'Boa tarde'],
    [17, 'Boa tarde'],
    [18, 'Boa noite'],
    [3, 'Boa noite'],
  ])('at %i o clock says %s', (hour, expected) => expect(greetingFor(hour)).toBe(expected));
});

describe('dayPartFor', () => {
  it.each([
    [4, 'evening'],
    [5, 'morning'],
    [11, 'morning'],
    [12, 'afternoon'],
    [17, 'afternoon'],
    [18, 'evening'],
  ])('at %i o clock is %s', (hour, expected) => expect(dayPartFor(hour)).toBe(expected));
});
