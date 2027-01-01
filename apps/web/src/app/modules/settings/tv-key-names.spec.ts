import { tvKeyName } from './tv-key-names';

/** Que toda tecla do contrato tem um nome só dela está em audit-target.spec.ts. */
describe('tvKeyName', () => {
  it('diz o dígito das teclas de número', () => {
    expect(tvKeyName('NUM_0')).toBe('Número 0');
    expect(tvKeyName('NUM_9')).toBe('Número 9');
  });

  it.each(['NUM_', 'NUM_10', 'NUM_A', 'XNUM_1', 'num_1', 'NUM_1\n'])(
    'não lê "%s" como tecla de número',
    (key) => {
      expect(tvKeyName(key)).toBeNull();
    },
  );

  it.each(['', 'power', ' POWER', 'constructor', '__proto__'])(
    'não dá nome a "%s", que o contrato não tem',
    (key) => {
      expect(tvKeyName(key)).toBeNull();
    },
  );
});
