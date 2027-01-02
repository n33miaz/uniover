import { durationText, timedModuleName } from './usage-text';

describe('the words of the time of use', () => {
  it.each([
    [0, '0 min'],
    [45, '45 min'],
    [60, '1 h'],
    [90, '1 h 30 min'],
    [1439, '23 h 59 min'],
  ])('writes %i minutes as %s', (minutes, text) => {
    expect(durationText(minutes)).toBe(text);
  });

  it('names the modules that have a time', () => {
    expect(timedModuleName('module:tv')).toBe('TV');
    expect(timedModuleName('module:pc')).toBe('PC');
  });
});
