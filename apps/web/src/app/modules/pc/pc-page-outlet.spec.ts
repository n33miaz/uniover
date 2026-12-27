import { signal } from '@angular/core';
import { PcPageOutlet } from './pc-page-outlet';

describe('PcPageOutlet', () => {
  const read = (outlet: PcPageOutlet) => ({
    fill: outlet.fill(),
    toast: outlet.toast(),
    tellsFailures: outlet.tellsFailures(),
    needsSwitch: outlet.needsSwitch(),
    typing: outlet.typing(),
  });
  const NOTHING = {
    fill: false,
    toast: false,
    tellsFailures: false,
    needsSwitch: false,
    typing: false,
  };

  it('asks for nothing before a page opens', () => {
    expect(read(new PcPageOutlet())).toEqual(NOTHING);
  });

  it('asks for nothing with a page that declares nothing', () => {
    const outlet = new PcPageOutlet();
    outlet.activate({});
    expect(read(outlet)).toEqual(NOTHING);
  });

  it('takes the fixed answers of the page only when they are exactly true', () => {
    const outlet = new PcPageOutlet();
    outlet.activate({ fillsScreen: true, tellsFailures: true });
    expect(read(outlet)).toEqual({ ...NOTHING, fill: true, tellsFailures: true });
    outlet.activate({ fillsScreen: 'yes', tellsFailures: 1 });
    expect(read(outlet)).toEqual(NOTHING);
  });

  it.each([
    ['toastShown', 'toast'],
    ['needsSwitch', 'needsSwitch'],
    ['typing', 'typing'],
  ] as const)('follows %s of the page while it is open', (member, answer) => {
    const outlet = new PcPageOutlet();
    const value = signal(false);
    outlet.activate({ [member]: value });
    expect(read(outlet)).toEqual(NOTHING);
    value.set(true);
    expect(read(outlet)).toEqual({ ...NOTHING, [answer]: true });
    value.set(false);
    expect(read(outlet)).toEqual(NOTHING);
  });

  it('ignores a member that is not a function', () => {
    const outlet = new PcPageOutlet();
    outlet.activate({ toastShown: true, needsSwitch: true, typing: true });
    expect(read(outlet)).toEqual(NOTHING);
  });

  const ASKS_ALL = {
    fillsScreen: true,
    tellsFailures: true,
    toastShown: () => true,
    needsSwitch: () => true,
    typing: () => true,
  };

  it('forgets the previous page when another one opens', () => {
    const outlet = new PcPageOutlet();
    outlet.activate(ASKS_ALL);
    outlet.activate({ fillsScreen: true });
    expect(read(outlet)).toEqual({ ...NOTHING, fill: true });
  });

  it('forgets everything when the page leaves', () => {
    const outlet = new PcPageOutlet();
    outlet.activate(ASKS_ALL);
    expect(Object.values(read(outlet))).toEqual([true, true, true, true, true]);
    outlet.deactivate();
    expect(read(outlet)).toEqual(NOTHING);
  });
});
