import type { TvKind } from './tv-types';
import { powerOffNotice, powerOnAdvice, powerOnFailureCode } from './tv-power';

describe('powerOffNotice', () => {
  it('says the TV is off only when the agent confirmed it', () => {
    expect(powerOffNotice('off')).toBe(
      'TV desligada. Se o app não a ligar, use o controle original.',
    );
  });

  it('says nothing was sent when the TV was already off', () => {
    expect(powerOffNotice('already_off')).toBe('A TV já estava desligada.');
  });

  it('keeps the wording of before for an agent that does not confirm', () => {
    expect(powerOffNotice('sent')).toBe(
      'A TV deve desligar. Se o app não a ligar, use o controle original.',
    );
  });

  it('never carries a name, a code or a number', () => {
    for (const outcome of ['off', 'already_off', 'sent'] as const) {
      expect(powerOffNotice(outcome)).not.toMatch(/\d/);
    }
  });
});

const KINDS: readonly TvKind[] = ['android', 'samsung', 'roku'];
const RESULTS = [
  'still_off',
  'unknown',
  'unreachable',
  'no_address',
  'no_network',
  'failed',
] as const;

describe('powerOnAdvice', () => {
  it('never says that the TV is on, nor names the PC', () => {
    for (const kind of KINDS)
      for (const result of RESULTS)
        for (const again of [false, true]) {
          const text = powerOnAdvice({ kind, result }, again) ?? '';
          expect(text).not.toMatch(/TV ligada|\bPC\b|computador/i);
        }
  });

  it('shows where the setting of each maker is, and only the first time', () => {
    const first = KINDS.map((kind) => powerOnAdvice({ kind, result: 'unreachable' }, false));
    expect(new Set(first).size).toBe(KINDS.length);
    for (const text of first) expect(text).toContain('Configurações > ');
    for (const kind of KINDS) {
      expect(powerOnAdvice({ kind, result: 'unreachable' }, true)).toBe(
        'A TV não respondeu. Ligue pelo controle.',
      );
    }
  });

  it('adds nothing when the TV is on, or when the app is too old to tell', () => {
    expect(powerOnAdvice({ kind: 'samsung', result: 'on' }, false)).toBeNull();
    expect(powerOnAdvice({ kind: 'samsung', result: null }, false)).toBeNull();
  });
});

describe('powerOnFailureCode', () => {
  it('has the family, the step reached and the reason', () => {
    const code = (result: string | null) => powerOnFailureCode({ kind: 'samsung', result });
    expect(code('still_off')).toBe('tv-on:samsung:confirm:still_off');
    expect(code('unknown')).toBe('tv-on:samsung:confirm:unknown');
    expect(code('unreachable')).toBe('tv-on:samsung:wake:unreachable');
    expect(code('no_address')).toBe('tv-on:samsung:start:no_address');
    expect(code('on')).toBeNull();
    expect(code(null)).toBeNull();
  });
});
