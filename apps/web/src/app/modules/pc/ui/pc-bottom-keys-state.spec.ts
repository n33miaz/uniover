import { TestBed } from '@angular/core/testing';
import { PC_KEYS_OPEN_KEY, PcKeysOpen } from './pc-bottom-keys-state';

describe('PcKeysOpen', () => {
  const create = () => TestBed.inject(PcKeysOpen);

  beforeEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));

  it('starts with the keys open on the mouse and closed on the screen', () => {
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, false]);
  });

  it('remembers the screen on the device, and the mouse only while the app stays open', () => {
    create().set('screen', true);
    create().set('mouse', false);
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([false, true]);
    TestBed.resetTestingModule();
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, true]);
  });

  it('ignores a mouse row closed by an older version, and keeps its choice for the screen', () => {
    localStorage.setItem(PC_KEYS_OPEN_KEY, '{"mouse":false,"screen":true}');
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, true]);
  });

  it.each(['{', '7', '{"screen":1}'])('ignores a damaged value (%s)', (stored) => {
    localStorage.setItem(PC_KEYS_OPEN_KEY, stored);
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, false]);
  });
});
