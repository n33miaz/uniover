import { TestBed } from '@angular/core/testing';
import { PC_KEYS_OPEN_KEY, PcKeysOpen } from './pc-bottom-keys-state';

describe('PcKeysOpen', () => {
  const create = () => TestBed.inject(PcKeysOpen);

  beforeEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));

  it('starts with the keys open on the mouse and closed on the screen', () => {
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, false]);
  });

  it('remembers each place apart', () => {
    create().set('screen', true);
    create().set('mouse', false);
    TestBed.resetTestingModule();
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([false, true]);
  });

  it.each(['{', '7', '{"mouse":"no","screen":1}'])('ignores a damaged value (%s)', (stored) => {
    localStorage.setItem(PC_KEYS_OPEN_KEY, stored);
    expect([create().isOpen('mouse'), create().isOpen('screen')]).toEqual([true, false]);
  });
});
