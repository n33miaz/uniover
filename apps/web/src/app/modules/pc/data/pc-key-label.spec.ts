import type { PcSystem } from '../../../core/modules/pc-availability';
import { modifierLabel, systemKeyLabel } from './pc-key-label';
import { PC_MODIFIERS } from './pc-types';

const SYSTEMS: readonly (PcSystem | undefined)[] = ['windows', 'macos', 'linux', undefined];

describe('systemKeyLabel', () => {
  it.each([
    ['windows', 'Win'],
    ['macos', '⌘'],
    ['linux', 'Super'],
  ] as const)('on %s is %s', (system, label) => {
    expect(systemKeyLabel(system)).toBe(label);
  });

  it('falls back to Win when the system is missing or unknown', () => {
    expect(systemKeyLabel()).toBe('Win');
    expect(systemKeyLabel(undefined)).toBe('Win');
    expect(systemKeyLabel('freebsd' as PcSystem)).toBe('Win');
  });
});

describe('modifierLabel', () => {
  it('names every modifier when the system is missing', () => {
    expect(PC_MODIFIERS.map((modifier) => modifierLabel(modifier))).toEqual([
      'Ctrl',
      'Shift',
      'Alt',
      'Win',
    ]);
  });

  it.each(SYSTEMS)('gives the system key the name it has on %s', (system) => {
    expect(modifierLabel('WIN', system)).toBe(systemKeyLabel(system));
  });

  it.each(SYSTEMS)('keeps Ctrl, Shift and Alt the same on %s', (system) => {
    expect(modifierLabel('CTRL', system)).toBe('Ctrl');
    expect(modifierLabel('SHIFT', system)).toBe('Shift');
    expect(modifierLabel('ALT', system)).toBe('Alt');
  });
});
