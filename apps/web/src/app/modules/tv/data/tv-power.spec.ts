import { powerOffNotice } from './tv-power';

describe('powerOffNotice', () => {
  it('says the TV is off only when the agent confirmed it', () => {
    expect(powerOffNotice('off')).toBe('TV desligada. Só o controle original liga a TV.');
  });

  it('says nothing was sent when the TV was already off', () => {
    expect(powerOffNotice('already_off')).toBe('A TV já estava desligada.');
  });

  it('keeps the wording of before for an agent that does not confirm', () => {
    expect(powerOffNotice('sent')).toBe('A TV deve desligar. Só o controle original a liga.');
  });

  it('never carries a name, a code or a number', () => {
    for (const outcome of ['off', 'already_off', 'sent'] as const) {
      expect(powerOffNotice(outcome)).not.toMatch(/\d/);
    }
  });
});
